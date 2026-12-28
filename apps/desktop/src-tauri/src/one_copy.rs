//! One Desk for one data folder (W-19). The second one asks the first to show its window and ends before it touches
//! the data and the sessions. The lock is in the folder, so Desk Dev and a Desk with its own `DESK_SUPPORT_DIR` do not
//! meet, and the system gives it back when the process ends in any way.

use std::fs::{File, TryLockError};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

/// A Desk that starts answers after its window is ready, and one that closes ends its agents first.
const PATIENCE: Duration = Duration::from_secs(30);
const STEP: Duration = Duration::from_millis(50);

/// Kept for as long as the process lives.
static LOCK: OnceLock<File> = OnceLock::new();
/// This Desk is closing or starts anew: the next one waits for its end instead of being sent away.
static LEAVING: AtomicBool = AtomicBool::new(false);

#[derive(Debug)]
enum Claim {
    /// Go on. Without a file when this disk has no locks: better a second Desk than none.
    First(Option<File>),
    /// The other one has shown its window.
    Shown,
    /// The other one neither answers nor ends.
    Stuck,
}

fn dir(support: &Path) -> PathBuf {
    support.join("one-copy")
}

fn request(support: &Path) -> PathBuf {
    dir(support).join("show")
}

/// Linux: the right to come forward that the click on the icon gave to this process. A bare terminal gives none.
fn ticket() -> Option<String> {
    if !cfg!(target_os = "linux") {
        return None;
    }
    ["XDG_ACTIVATION_TOKEN", "DESKTOP_STARTUP_ID"].iter().find_map(|name| clean(&std::env::var(name).ok()?))
}

const TICKET_MAX: usize = 256;

/// The text comes from a file or from the environment, so only what looks like a token passes.
fn clean(ticket: &str) -> Option<String> {
    let fits = |c: char| c.is_ascii_alphanumeric() || "-_./|:+=@%~,".contains(c);
    ((1..=TICKET_MAX).contains(&ticket.len()) && ticket.chars().all(fits)).then(|| ticket.to_string())
}

/// The request appears whole: the first Desk looks at it as soon as it is there.
fn ask(support: &Path, ticket: Option<&str>) -> std::io::Result<()> {
    let draft = dir(support).join(format!("show-{}", std::process::id()));
    std::fs::write(&draft, ticket.unwrap_or_default())?;
    std::fs::rename(&draft, request(support)).inspect_err(|_| {
        let _ = std::fs::remove_file(&draft);
    })
}

/// Whether this process may go on. It has to be asked before anything reads or writes the data.
pub fn first(support: &Path) -> bool {
    match claim(support, ticket().as_deref(), PATIENCE) {
        Claim::First(lock) => {
            if let Some(lock) = lock {
                let _ = LOCK.set(lock);
            }
            true
        }
        Claim::Shown => false,
        Claim::Stuck => {
            stuck();
            false
        }
    }
}

fn claim(support: &Path, ticket: Option<&str>, patience: Duration) -> Claim {
    let file = std::fs::create_dir_all(dir(support))
        .and_then(|()| File::options().read(true).write(true).create(true).truncate(false).open(dir(support).join("lock")));
    let file = match file {
        Ok(file) => file,
        Err(e) => {
            eprintln!("one copy: no lock in {}: {e}", support.display());
            return Claim::First(None);
        }
    };
    let show = request(support);
    let since = Instant::now();
    let mut asked = false;
    loop {
        match file.try_lock() {
            Ok(()) => {
                let _ = std::fs::remove_file(&show);
                return Claim::First(Some(file));
            }
            Err(TryLockError::WouldBlock) => {}
            Err(TryLockError::Error(e)) => {
                eprintln!("one copy: this disk has no locks: {e}");
                return Claim::First(None);
            }
        }
        if !asked {
            let_it_come_forward();
            asked = ask(support, ticket).is_ok();
        } else if !show.exists() {
            return Claim::Shown;
        }
        if since.elapsed() >= patience {
            let _ = std::fs::remove_file(&show);
            return Claim::Stuck;
        }
        std::thread::sleep(STEP);
    }
}

/// A request of another Desk to show the window.
#[derive(Debug, PartialEq)]
struct Asked {
    ticket: Option<String>,
}

/// Takes a request, once.
fn take(support: &Path) -> Option<Asked> {
    if LEAVING.load(Ordering::SeqCst) {
        return None;
    }
    let show = request(support);
    let mut text = String::new();
    if std::fs::symlink_metadata(&show).ok()?.is_file()
        && let Ok(file) = File::open(&show)
        && file.take(TICKET_MAX as u64 + 1).read_to_string(&mut text).is_err()
    {
        text.clear();
    }
    std::fs::remove_file(&show).ok()?;
    Some(Asked { ticket: clean(&text) })
}

fn answer(app: &AppHandle, support: &Path) {
    if let Some(asked) = take(support) {
        crate::dropdown::show(app, asked.ticket);
    }
}

struct Watching {
    _watcher: Option<notify::RecommendedWatcher>,
}

/// From now on another Desk that starts on the same data makes this one show its window.
pub fn listen(app: &AppHandle, support: &Path) {
    use notify::{RecursiveMode, Watcher};
    let (handle, folder) = (app.clone(), support.to_path_buf());
    let watcher = notify::recommended_watcher(move |_| answer(&handle, &folder))
        .and_then(|mut w| w.watch(&dir(support), RecursiveMode::NonRecursive).map(|()| w));
    if let Err(e) = &watcher {
        eprintln!("one copy: asking the disk every second instead: {e}");
        let (handle, folder) = (app.clone(), support.to_path_buf());
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_secs(1));
            answer(&handle, &folder);
        });
    }
    app.manage(Watching { _watcher: watcher.ok() });
    // Somebody may have asked while this one was starting.
    answer(app, support);
}

pub fn leaving() {
    LEAVING.store(true, Ordering::SeqCst);
}

/// The end was called off.
pub fn stays() {
    LEAVING.store(false, Ordering::SeqCst);
}

/// Windows lets only the program the person has just opened put a window in front, and that is this one.
#[cfg(windows)]
fn let_it_come_forward() {
    use windows_sys::Win32::UI::WindowsAndMessaging::{ASFW_ANY, AllowSetForegroundWindow};
    // SAFETY: a call without pointers.
    unsafe { AllowSetForegroundWindow(ASFW_ANY) };
}

#[cfg(not(windows))]
fn let_it_come_forward() {}

fn stuck() {
    let text = tr!(
        "Desk już działa, ale nie odpowiada. Zakończ go i otwórz ponownie.",
        "Desk is already running but does not answer. End it and open it again."
    );
    eprintln!("{text}");
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{MB_ICONWARNING, MB_OK, MessageBoxW};
        let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
        let (text, title) = (wide(text), wide("Desk"));
        // SAFETY: both texts end with a zero and live until the call returns.
        unsafe { MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), MB_OK | MB_ICONWARNING) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHORT: Duration = Duration::from_millis(200);
    const LONG: Duration = Duration::from_secs(20);

    fn first(support: &Path) -> File {
        match claim(support, None, SHORT) {
            Claim::First(Some(lock)) => lock,
            other => panic!("{other:?}"),
        }
    }

    // One test: `LEAVING` is one for the process.
    #[test]
    fn the_second_desk_on_the_same_data_shows_the_first_and_ends() {
        let root = tempfile::tempdir().unwrap();
        let (desk, dev) = (root.path().join("desk"), root.path().join("desk-dev"));
        let lock = first(&desk);
        // Another data folder is another Desk.
        let _dev = first(&dev);

        let folder = desk.clone();
        let second = std::thread::spawn(move || claim(&folder, Some("gnome-shell/Desk/42-0-host_TIME7"), LONG));
        let asked = loop {
            if let Some(asked) = take(&desk) {
                break asked;
            }
            std::thread::sleep(STEP);
        };
        assert_eq!(asked.ticket.as_deref(), Some("gnome-shell/Desk/42-0-host_TIME7"), "the right to come forward goes along (L-24)");
        assert!(matches!(second.join().unwrap(), Claim::Shown));
        assert_eq!(take(&desk), None, "one request shows the window once");

        // Without a token, or with something else in its place, the window is still asked for.
        for text in ["", "two words", "a\nb", "a\0b", "żeton", &"x".repeat(TICKET_MAX + 1), &"x".repeat(5_000_000)] {
            std::fs::write(request(&desk), text).unwrap();
            assert_eq!(take(&desk), Some(Asked { ticket: None }));
        }
        std::fs::write(request(&desk), [0xff, 0xfe]).unwrap();
        assert_eq!(take(&desk), Some(Asked { ticket: None }));
        assert_eq!(std::fs::read_dir(dir(&desk)).unwrap().count(), 1, "only the lock stays");

        // The first one hangs: the second does not start on its data.
        assert!(matches!(claim(&desk, None, SHORT), Claim::Stuck));
        assert!(!request(&desk).exists());

        // A restart: the old one does not answer any more, and the new one takes over when it has ended.
        leaving();
        let folder = desk.clone();
        let next = std::thread::spawn(move || claim(&folder, None, LONG));
        while !request(&desk).exists() {
            std::thread::sleep(STEP);
        }
        assert_eq!(take(&desk), None);
        drop(lock);
        assert!(matches!(next.join().unwrap(), Claim::First(Some(_))));
        assert!(!request(&desk).exists(), "nobody is left to answer it");
        stays();
    }
}
