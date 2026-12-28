//! Finds the application that the person has named and opens it.
use super::judge::norm;
use objc2::rc::{Retained, autoreleasepool};
use objc2_app_kit::{NSApplicationActivationOptions, NSApplicationActivationPolicy, NSRunningApplication, NSWorkspace};
use objc2_foundation::{NSBundle, NSFileManager, NSString};
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
};

/// An application in front, or one that is running.
#[derive(Clone, Debug, PartialEq)]
pub struct Running {
    pub pid: i32,
    pub name: String,
    pub id: String,
    pub path: PathBuf,
}

fn running(app: &NSRunningApplication) -> Running {
    Running {
        pid: app.processIdentifier(),
        name: app.localizedName().map(|n| n.to_string()).unwrap_or_default(),
        id: app.bundleIdentifier().map(|n| n.to_string()).unwrap_or_default(),
        path: app.bundleURL().and_then(|url| url.path()).map(|p| real(Path::new(&p.to_string()))).unwrap_or_default(),
    }
}
fn real(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.into())
}

pub fn front() -> Option<Running> {
    autoreleasepool(|_| NSWorkspace::sharedWorkspace().frontmostApplication().map(|app| running(&app)))
}
fn all() -> Vec<Running> {
    autoreleasepool(|_| {
        NSWorkspace::sharedWorkspace()
            .runningApplications()
            .iter()
            .filter(|app| app.activationPolicy() == NSApplicationActivationPolicy::Regular)
            .map(|app| running(&app))
            .collect()
    })
}
pub fn at(path: &Path) -> Option<Running> {
    all().into_iter().find(|app| app.path == path)
}
fn with_pid(pid: i32) -> Option<Retained<NSRunningApplication>> {
    NSRunningApplication::runningApplicationWithProcessIdentifier(pid)
}
pub fn bring_back(pid: i32) -> bool {
    autoreleasepool(|_| with_pid(pid).is_some_and(|app| app.activateWithOptions(NSApplicationActivationOptions::empty())))
}
/// Asks it to end, like ⌘Q: it may still ask about what is not saved.
pub fn quit(pid: i32) -> bool {
    autoreleasepool(|_| with_pid(pid).is_some_and(|app| app.terminate()))
}

fn installed() -> Vec<PathBuf> {
    let mut folders: Vec<PathBuf> = [
        "/Applications",
        "/System/Applications",
        "/System/Applications/Utilities",
        "/System/Cryptexes/App/System/Applications",
    ]
    .map(PathBuf::from)
    .into();
    folders.extend(std::env::var_os("HOME").map(|home| Path::new(&home).join("Applications")));
    let mut found = vec![PathBuf::from("/System/Library/CoreServices/Finder.app")];
    let mut inner = Vec::new();
    let is_app = |path: &Path| path.extension().is_some_and(|e| e == "app");
    let entries = |folder: &Path| std::fs::read_dir(folder).into_iter().flatten().flatten().map(|e| e.path()).collect::<Vec<_>>();
    for folder in &folders {
        for path in entries(folder) {
            if is_app(&path) {
                found.push(path);
            } else if folder == Path::new("/Applications") && path.is_dir() {
                inner.extend(entries(&path).into_iter().filter(|p| is_app(p)));
            }
        }
    }
    found.extend(inner);
    found
}

/// The one application among `known` (path and its names) that is called so.
pub fn pick(known: &[(PathBuf, Vec<String>)], said: &str, alias: Option<&str>) -> Option<PathBuf> {
    let named = |name: &str| -> BTreeSet<&PathBuf> {
        let name = norm(name);
        known.iter().filter(|(_, names)| names.iter().any(|n| norm(n) == name)).map(|(path, _)| path).collect()
    };
    let mut fit = named(said);
    if fit.is_empty() {
        fit = alias.map(named).unwrap_or_default();
    }
    let trimmed = super::judge::strip_asr_tail(said);
    if fit.is_empty()
        && let Some(base) = trimmed
    {
        fit = named(base);
        if fit.is_empty()
            && let Some(alias) = super::super::resolve_app_alias(base)
        {
            fit = named(&alias);
        }
    }
    if fit.is_empty() {
        let said = trimmed.unwrap_or(said).to_lowercase().replace(['\'', '’', 'ʼ'], "");
        for suffix in ["owi", "em", "ie", "a", "u", "y"] {
            if let Some(base) = said.strip_suffix(suffix).filter(|base| base.chars().count() >= 3) {
                fit.extend(named(base));
                if let Some(alias) = super::super::resolve_app_alias(base) {
                    fit.extend(named(&alias));
                }
            }
        }
    }
    (fit.len() == 1).then(|| fit.into_iter().next().cloned()).flatten()
}

pub fn find(said: &str) -> Option<PathBuf> {
    let alias = super::super::resolve_app_alias(said);
    let mut known: Vec<(PathBuf, Vec<String>)> = autoreleasepool(|_| {
        let files = NSFileManager::defaultManager();
        installed()
            .into_iter()
            .map(|path| {
                let shown = files.displayNameAtPath(&NSString::from_str(&path.to_string_lossy())).to_string();
                let file = path.file_stem().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                (real(&path), vec![shown.trim_end_matches(".app").to_string(), file])
            })
            .collect()
    });
    known.extend(all().into_iter().filter(|app| !app.path.as_os_str().is_empty()).map(|app| (app.path, vec![app.name])));
    pick(&known, said, alias.as_deref())
}

/// Browser bundle identifiers, used to distinguish browser commands from other app actions.
pub fn is_browser(id: &str) -> bool {
    matches!(id, "com.apple.Safari" | "com.google.Chrome" | "com.brave.Browser" |
        "org.mozilla.firefox" | "com.microsoft.edgemac" | "company.thebrowser.Browser" |
        "com.operasoftware.Opera" | "com.vivaldi.Vivaldi" | "org.chromium.Chromium")
}

pub fn browser(said: &str) -> Option<PathBuf> {
    let path = find(said)?;
    let id = autoreleasepool(|_| {
        let path = NSString::from_str(path.to_str()?);
        NSBundle::bundleWithPath(&path)?.bundleIdentifier().map(|id| id.to_string())
    })?;
    is_browser(&id).then_some(path)
}

pub fn web_url(raw: &str) -> Option<url::Url> {
    let url = url::Url::parse(raw).ok()?;
    (url.scheme() == "https" && url.has_host() && url.username().is_empty() && url.password().is_none())
        .then_some(url)
}

/// True when `actual` is the same https destination as `expected` (allowing an optional "www." redirect
/// and, when `expected` is a domain root, any landing path on that same host).
pub fn same_web_page(expected: &url::Url, actual: &url::Url) -> bool {
    fn host(url: &url::Url) -> Option<&str> {
        url.host_str().map(|h| h.strip_prefix("www.").unwrap_or(h))
    }
    if host(expected).is_none()
        || host(expected) != host(actual)
        || expected.port_or_known_default() != actual.port_or_known_default()
    {
        return false;
    }
    let exp_path = expected.path().trim_end_matches('/');
    if exp_path.is_empty() {
        return true;
    }
    let act_path = actual.path().trim_end_matches('/');
    act_path == exp_path || act_path.starts_with(&format!("{exp_path}/"))
}

pub fn open_web(url: &url::Url, browser: Option<&Path>) -> bool {
    let mut open = crate::background::command("/usr/bin/open");
    if let Some(path) = browser {
        open.arg("-a").arg(path);
    }
    open.arg("--").arg(url.as_str())
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

pub fn open(path: &Path) -> bool {
    crate::background::command("/usr/bin/open")
        .arg(path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_application_with_that_name_is_opened_and_two_are_a_question() {
        let app = |path: &str, names: &[&str]| (PathBuf::from(path), names.iter().map(ToString::to_string).collect::<Vec<_>>());
        let known = [
            app("/A/Notes.app", &["Notatki", "Notes"]),
            app("/A/Spotify.app", &["Spotify"]),
            app("/A/Music.app", &["Muzyka", "Music"]),
            app("/A/Editor.app", &["Editor"]),
            app("/B/Editor.app", &["Editor"]),
            app("/A/Notes.app", &["Notatki"]),
        ];
        let find = |said, alias| pick(&known, said, alias).map(|p| p.to_string_lossy().into_owned());
        assert_eq!(find("notatki", Some("Notes")).as_deref(), Some("/A/Notes.app"));
        assert_eq!(find("muzyka", Some("Spotify")).as_deref(), Some("/A/Music.app"), "its own name comes first");
        assert_eq!(find("piosenki", Some("Spotify")).as_deref(), Some("/A/Spotify.app"));
        assert_eq!(find("editor", None), None);
        assert_eq!(find("raport", Some("raport")), None);
        assert_eq!(find("Music’a", None).as_deref(), Some("/A/Music.app"));
        assert_eq!(find("Notatki.pl", None).as_deref(), Some("/A/Notes.app"));
        assert_eq!(find("Notatki Per", None).as_deref(), Some("/A/Notes.app"));
        assert_eq!(find("Notatki?", None).as_deref(), Some("/A/Notes.app"));
        assert_eq!(find("Nieznany Per", None), None);
        assert_eq!(find("Editora", None), None);
        assert_eq!(find("Chrome’a", None), None);
    }

    #[test]
    fn confirms_matching_https_destinations_without_accepting_other_hosts() {
        let ok = |a, b| same_web_page(&web_url(a).unwrap(), &web_url(b).unwrap());
        assert!(ok("https://allegro.pl/", "https://allegro.pl/"));
        assert!(ok("https://allegro.pl/", "https://www.allegro.pl/"));
        assert!(ok("https://allegro.pl/", "https://allegro.pl/strona-glowna?x=1"));
        assert!(ok("https://github.com/org/repo", "https://github.com/org/repo/issues"));
        assert!(!ok("https://allegro.pl/", "https://allegro.pl.evil.com/"));
        assert!(!ok("https://allegro.pl/", "https://onet.pl/"));
        assert!(!ok("https://github.com/org/repo", "https://github.com/org/repo2"));
    }

    #[test]
    fn finds_an_application_of_this_mac_without_opening_it() {
        assert!(find("Kalkulator").is_some());
        assert!(find("Safari").is_some());
        assert_eq!(find("nie ma takiej aplikacji"), None);
    }
}
