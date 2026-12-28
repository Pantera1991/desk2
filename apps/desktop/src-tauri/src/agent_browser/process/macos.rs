//! Lifetime and recovery of Desk's hidden browsers on macOS.

use super::{browser, profiles};
use crate::shells::table;
use std::fs::{File, OpenOptions, TryLockError};
use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

pub(super) const GROUP_FLAG: &str = "--desk-browser-process-group";
static EXITING: Mutex<bool> = Mutex::new(false);

/// Serialize a detached CLI start against GUI startup and shutdown.
pub(in crate::agent_browser) fn with_lifecycle<T>(
    support: &Path,
    f: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    crate::accounts::with_store_lock(support, "agent-browser-lifecycle", f)
}

pub(super) fn allow_spawn() -> Result<MutexGuard<'static, bool>, String> {
    let guard = EXITING.lock().unwrap_or_else(|e| e.into_inner());
    if *guard {
        return Err(exiting_message());
    }
    Ok(guard)
}

pub(in crate::agent_browser) fn begin_exit() {
    *EXITING.lock().unwrap_or_else(|e| e.into_inner()) = true;
}

pub(in crate::agent_browser) fn exiting_message() -> String {
    tr!(
        "Desk kończy pracę. Otwórz go ponownie.",
        "Desk is closing. Open it again."
    )
    .into()
}

fn gui_lock(support: &Path) -> std::io::Result<File> {
    let path = support.join(".agent-browser-gui");
    profiles::reject_link(&path)?;
    OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
}

pub(in crate::agent_browser) fn claim_gui(support: &Path) -> std::io::Result<File> {
    let file = gui_lock(support)?;
    file.lock()?;
    Ok(file)
}

/// Test the GUI's lease. An MCP started while the GUI was open may only open
/// a browser while a GUI is serving this data folder. Explicit CLI starts
/// can still work independently.
pub(in crate::agent_browser) fn gui_is_open(support: &Path) -> bool {
    matches!(
        gui_lock(support).and_then(|file| {
            match file.try_lock() {
                Ok(()) => Ok(false),
                Err(TryLockError::WouldBlock) => Ok(true),
                Err(TryLockError::Error(err)) => Err(err),
            }
        }),
        Ok(true)
    )
}

fn desk_headless_profile<'a>(root: &Path, args: &'a [String]) -> Option<&'a Path> {
    use std::path::Component::Normal;

    let [exe, flags @ ..] = args else { return None };
    let exe = Path::new(exe);
    if !exe.parent()?.ends_with("Contents/MacOS")
        || !flags.iter().any(|arg| arg == "--headless=new")
        || !flags
            .iter()
            .any(|arg| arg == "--disable-features=MacAppCodeSignClone")
        || flags.iter().any(|arg| arg.starts_with("--type="))
    {
        return None;
    }
    let mut profile_args = flags
        .iter()
        .filter_map(|arg| arg.strip_prefix("--user-data-dir="));
    let profile = Path::new(profile_args.next()?);
    if profile_args.next().is_some() {
        return None;
    }
    let relative = profile.strip_prefix(root).ok()?;
    let parts: Vec<_> = relative.components().collect();
    let owned = match parts.as_slice() {
        [Normal(kind)] => kind.to_str().is_some_and(|kind| {
            kind == "bring"
                || kind == "chrome-for-testing"
                || browser::SOURCE_BROWSERS.contains(&kind)
        }),
        [Normal(kind), Normal(id)] if *kind == "profiles" => {
            id.to_str().is_some_and(profiles::is_desk_profile_id)
        }
        [Normal(kind), Normal(id)] if *kind == "bots" => {
            id.to_str().is_some_and(profiles::is_safe_bot_slug)
        }
        [Normal(kind), Normal(_)] => *kind == "login",
        _ => false,
    };
    (owned && profile.canonicalize().ok()? == root.canonicalize().ok()?.join(relative))
        .then_some(profile)
}

/// A browser may survive a crash before its DevTools endpoint is recorded,
/// including short-lived sign-in readers. Verify its actual profile argument.
pub(in crate::agent_browser) fn stop_hidden(support: &Path) {
    let Ok(root) = std::path::absolute(support.join("agent-browser")) else {
        return;
    };
    if profiles::reject_link(support).is_err()
        || profiles::reject_link(&root).is_err()
        || !root.is_dir()
    {
        return;
    }
    let targets: Vec<_> = table::all()
        .into_iter()
        .filter_map(|proc| {
            if !proc.own
                || !table::executable(proc.id.pid)?
                    .parent()?
                    .ends_with("Contents/MacOS")
            {
                return None;
            }
            let args = table::args(proc.id.pid)?;
            desk_headless_profile(&root, &args)?;
            let group = proc.id.pid == proc.group && args.iter().any(|arg| arg == GROUP_FLAG);
            Some((proc.id, group))
        })
        .collect();
    let still_owned =
        |id: &table::Id| table::one(id.pid).is_some_and(|proc| proc.own && proc.id == *id);
    for (id, _) in &targets {
        if still_owned(id) {
            // SAFETY: positive, same-user PID, rechecked against the observed start time.
            unsafe { libc::kill(id.pid as i32, libc::SIGTERM) };
        }
    }
    let deadline = Instant::now() + Duration::from_secs(1);
    while Instant::now() < deadline && targets.iter().any(|(id, _)| still_owned(id)) {
        std::thread::sleep(Duration::from_millis(25));
    }
    for (id, group) in &targets {
        if still_owned(id) {
            let pid = id.pid as i32;
            // SAFETY: the PID still matches. Only launches we created as
            // group leaders get a group signal, to also catch their helpers.
            unsafe { libc::kill(if *group { -pid } else { pid }, libc::SIGKILL) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn p1_gui_lease_is_released_when_desk_exits() {
        let support = tempfile::tempdir().unwrap();
        assert!(!gui_is_open(support.path()));
        let gui = claim_gui(support.path()).unwrap();
        assert!(gui_is_open(support.path()));
        drop(gui);
        assert!(!gui_is_open(support.path()));
    }

    #[test]
    fn p1_recovery_requires_an_exact_desk_profile_argument() {
        use std::os::unix::fs::symlink;

        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("agent-browser");
        let desk = root.join("profiles/chrome-work");
        let personal = dir.path().join("personal");
        fs::create_dir_all(&desk).unwrap();
        fs::create_dir(&personal).unwrap();
        let redirected = root.join("chrome");
        symlink(&personal, &redirected).unwrap();

        let args = |profile: &Path| {
            vec![
                "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome".to_string(),
                "--headless=new".to_string(),
                "--disable-features=MacAppCodeSignClone".to_string(),
                format!("--user-data-dir={}", profile.display()),
            ]
        };
        assert_eq!(
            desk_headless_profile(&root, &args(&desk)),
            Some(desk.as_path())
        );
        assert!(desk_headless_profile(&root, &args(&personal)).is_none());
        assert!(desk_headless_profile(&root, &args(&redirected)).is_none());
        let mut visible = args(&desk);
        visible.remove(1);
        assert!(desk_headless_profile(&root, &visible).is_none());
        let mut ambiguous = args(&desk);
        ambiguous.push(format!("--user-data-dir={}", personal.display()));
        assert!(desk_headless_profile(&root, &ambiguous).is_none());
    }
}
