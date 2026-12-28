//! Creating a new project folder from the palette.

use std::path::{Path, PathBuf};

/// Folder names allowed for a new project: letters, digits, `.`, `_`, `-`, space.
pub fn validate_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() || name == "." || name == ".." || name.starts_with('.') {
        return Err(tr!("podaj nazwę projektu", "give the project a name").into());
    }
    if let Some(c) = name
        .chars()
        .find(|c| !(c.is_alphanumeric() || matches!(c, '.' | '_' | '-' | ' ')))
    {
        return Err(tr!(
            format!("niedozwolony znak w nazwie: {c:?}"),
            format!("character not allowed in the name: {c:?}")
        ));
    }
    Ok(name)
}

/// Where new projects go until one is created: the first existing folder from
/// a list of usual places (spelled as on disk), else the home folder.
pub fn default_parent(home: &Path) -> PathBuf {
    const USUAL: [&str; 9] = [
        "Projects",
        "Developer",
        "Code",
        "dev",
        "src",
        "repos",
        "workspace",
        "Documents/Projects",
        "Documents/GitHub",
    ];
    USUAL
        .iter()
        .find_map(|rel| on_disk(home, rel))
        .unwrap_or_else(|| home.to_path_buf())
}

/// `base/rel` matched case-insensitively one component at a time, so
/// "Projects" finds `~/projects` and returns it as spelled on disk.
fn on_disk(base: &Path, rel: &str) -> Option<PathBuf> {
    rel.split('/').try_fold(base.to_path_buf(), |dir, part| {
        std::fs::read_dir(&dir)
            .ok()?
            .flatten()
            .find(|e| {
                e.file_name().to_string_lossy().eq_ignore_ascii_case(part)
                    && e.path().is_dir()
            })
            .map(|e| dir.join(e.file_name()))
    })
}

/// User-facing error when `git` is missing or macOS only has the Apple CLT shim.
fn missing_git_message() -> String {
    if cfg!(target_os = "macos") {
        tr!(
            "Brak programu git. Zainstaluj narzędzia programisty Apple (xcode-select --install) albo odznacz „git init”.",
            "Git is not installed. Install Apple Command Line Tools (xcode-select --install) or uncheck “git init”."
        )
        .into()
    } else if cfg!(windows) {
        tr!(
            "Brak programu git. Zainstaluj Git dla Windows (git-scm.com) albo odznacz „git init”.",
            "Git is not installed. Install Git for Windows (git-scm.com) or uncheck “git init”."
        )
        .into()
    } else {
        tr!(
            "Brak programu git. Zainstaluj pakiet git albo odznacz „git init”.",
            "Git is not installed. Install the git package or uncheck “git init”."
        )
        .into()
    }
}

fn is_missing_git_stderr(stderr: &str) -> bool {
    let lower = stderr.to_ascii_lowercase();
    lower.contains("xcode-select")
        || lower.contains("no developer tools were found")
        || lower.contains("invalid active developer path")
}

#[cfg(target_os = "macos")]
fn macos_clt_installed() -> bool {
    crate::background::command("xcode-select")
        .arg("-p")
        .output()
        .is_ok_and(|o| o.status.success())
}

fn resolve_git_binary() -> Result<PathBuf, String> {
    let bin = crate::agents::which("git").ok_or_else(missing_git_message)?;
    #[cfg(target_os = "macos")]
    if bin == Path::new("/usr/bin/git") && !macos_clt_installed() {
        // Check common real-git locations in case a portable/Homebrew git is installed
        // without Apple Command Line Tools.
        for alt in ["/opt/homebrew/bin/git", "/usr/local/bin/git"] {
            let p = Path::new(alt);
            if p.is_file() {
                return Ok(p.to_path_buf());
            }
        }
        return Err(missing_git_message());
    }
    Ok(bin)
}

fn run_git_init(git_bin: &Path, dir: &Path) -> Result<(), String> {
    let out = crate::background::command(git_bin)
        .args(["init", "-q", "-b", "main"])
        .current_dir(dir)
        .output()
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                missing_git_message()
            } else {
                format!("git: {e}")
            }
        })?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        if is_missing_git_stderr(&stderr) {
            return Err(missing_git_message());
        }
        return Err(if stderr.is_empty() {
            tr!("Nie udało się uruchomić git init.", "Failed to run git init.").into()
        } else {
            stderr
        });
    }
    Ok(())
}

/// `parent/name`, created empty, optionally as a git repo on `main`.
pub fn create(parent: &Path, name: &str, git: bool) -> Result<PathBuf, String> {
    create_with(parent, name, git, || {
        let bin = resolve_git_binary()?;
        Ok(move |dir: &Path| run_git_init(&bin, dir))
    })
}

fn create_with<F, G>(parent: &Path, name: &str, git: bool, prepare_git: F) -> Result<PathBuf, String>
where
    F: FnOnce() -> Result<G, String>,
    G: FnOnce(&Path) -> Result<(), String>,
{
    let name = validate_name(name)?;
    if !parent.is_dir() {
        return Err(tr!(
            format!("folder nadrzędny nie istnieje: {}", parent.display()),
            format!("the parent folder does not exist: {}", parent.display())
        ));
    }
    let dir = parent.join(name);
    if dir.exists() {
        return Err(tr!(
            format!("{} już istnieje", dir.display()),
            format!("{} already exists", dir.display())
        ));
    }
    let init_git = if git { Some(prepare_git()?) } else { None };
    std::fs::create_dir(&dir).map_err(|e| e.to_string())?;
    if let Some(run) = init_git
        && let Err(err) = run(&dir)
    {
        // Only clean up the folder we just created, and only when it is still empty.
        let _ = std::fs::remove_dir(&dir);
        return Err(err);
    }
    match dir.canonicalize().map(crate::discovery::strip_verbatim_on_windows) {
        Ok(canon) => Ok(canon),
        Err(e) => {
            let _ = std::fs::remove_dir(&dir);
            Err(e.to_string())
        }
    }
}

/// `parent/name` when that folder is already there.
pub fn existing(parent: &Path, name: &str) -> Option<PathBuf> {
    let dir = parent.join(validate_name(name).ok()?);
    dir.is_dir()
        .then(|| dir.canonicalize().ok().map(crate::discovery::strip_verbatim_on_windows))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_names() {
        assert_eq!(validate_name("  my-app_2.0 "), Ok("my-app_2.0"));
        assert!(validate_name("").is_err());
        assert!(validate_name("..").is_err());
        assert!(validate_name(".hidden").is_err());
        assert!(validate_name("a/b").is_err());
        assert!(validate_name("a;rm").is_err());
        assert_eq!(validate_name("Nowy projekt"), Ok("Nowy projekt"));
    }

    #[test]
    fn a_folder_that_is_already_there_is_found_by_its_name() {
        let home = tempfile::tempdir().unwrap();
        let dir = crate::discovery::strip_verbatim_on_windows(home.path().canonicalize().unwrap());
        std::fs::create_dir(dir.join("shop")).unwrap();
        std::fs::write(dir.join("file"), "").unwrap();
        assert_eq!(existing(&dir, " shop "), Some(dir.join("shop")));
        for name in ["other", "file", "", "..", "../shop"] {
            assert_eq!(existing(&dir, name), None, "{name}");
        }
    }

    #[test]
    fn default_parent_finds_a_usual_folder_as_spelled_on_disk() {
        let home = tempfile::tempdir().unwrap();
        assert_eq!(default_parent(home.path()), home.path());
        std::fs::create_dir_all(home.path().join("Documents/github")).unwrap();
        assert_eq!(default_parent(home.path()), home.path().join("Documents/github"));
        std::fs::create_dir(home.path().join("projects")).unwrap();
        assert_eq!(default_parent(home.path()), home.path().join("projects"));
        // A file with the name does not count.
        let other = tempfile::tempdir().unwrap();
        std::fs::write(other.path().join("Projects"), "").unwrap();
        assert_eq!(default_parent(other.path()), other.path());
    }

    #[test]
    fn creates_git_repo_and_refuses_existing() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = create(tmp.path(), "app", true).unwrap();
        assert!(dir.join(".git").is_dir());
        assert_eq!(crate::git::branch(&dir).as_deref(), Some("main"));
        assert!(create(tmp.path(), "app", true).is_err());
        let plain = create(tmp.path(), "plain", false).unwrap();
        assert!(!plain.join(".git").exists());
        assert!(create(&tmp.path().join("missing"), "x", false).is_err());
    }

    #[test]
    fn missing_git_leaves_no_empty_folder_and_explains_what_to_install() {
        let tmp = tempfile::tempdir().unwrap();
        let err = create_with(tmp.path(), "no-git-app", true, || -> Result<fn(&Path) -> Result<(), String>, String> {
            Err(missing_git_message())
        })
        .unwrap_err();
        assert!(!tmp.path().join("no-git-app").exists());
        assert!(err.to_lowercase().contains("git"), "expected git hint, got: {err}");
    }

    #[test]
    fn failed_git_init_removes_empty_created_folder_only() {
        let tmp = tempfile::tempdir().unwrap();
        // Empty folder created by us is cleaned up on error.
        let err = create_with(tmp.path(), "broken", true, || {
            Ok(|_dir: &Path| Err("git init failed".to_string()))
        })
        .unwrap_err();
        assert_eq!(err, "git init failed");
        assert!(!tmp.path().join("broken").exists());

        // Non-empty folder is never deleted even on error.
        let err2 = create_with(tmp.path(), "nonempty", true, || {
            Ok(|dir: &Path| {
                std::fs::write(dir.join("keep.txt"), "data").unwrap();
                Err("git init failed".to_string())
            })
        })
        .unwrap_err();
        assert_eq!(err2, "git init failed");
        assert!(tmp.path().join("nonempty").join("keep.txt").is_file());

        // Pre-existing empty folder is never removed.
        std::fs::create_dir(tmp.path().join("already")).unwrap();
        assert!(create_with(tmp.path(), "already", true, || {
            Ok(|_dir: &Path| Ok(()))
        })
        .is_err());
        assert!(tmp.path().join("already").is_dir());
    }

    #[test]
    fn detects_xcode_select_shim_stderr() {
        assert!(is_missing_git_stderr("xcode-select: note: No developer tools were found, requesting install."));
        assert!(is_missing_git_stderr("xcrun: error: invalid active developer path (/Library/Developer/CommandLineTools)"));
        assert!(!is_missing_git_stderr("fatal: permission denied"));
    }
}
