//! Exact read-only fingerprint of the code in a folder (HEAD commit + dirty & untracked files).
//! A proof result applies only to one fingerprint; any edit afterwards makes it stale.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::Path;
use std::time::{Duration, UNIX_EPOCH};

const GIT_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_HASH_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeState {
    /// Full HEAD commit SHA when inside a git repository.
    pub head: Option<String>,
    /// True when staged, unstaged, or untracked non-ignored changes exist.
    pub dirty: bool,
    /// Deterministic SHA-256 fingerprint of the exact code state.
    pub fingerprint: String,
    /// Human-readable short label, e.g. "6a1c43c" or "6a1c43c + zmiany robocze".
    pub label: String,
}

fn git(dir: &Path, args: &[&str]) -> Option<Vec<u8>> {
    let mut cmd = crate::background::command("git");
    cmd.args(["--no-optional-locks", "-c", "core.fsmonitor=false", "-C"])
        .arg(dir)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0");
    let out = crate::within::output(&mut cmd, GIT_TIMEOUT).ok()?;
    out.status.success().then_some(out.stdout)
}

fn hash_file_entry(hasher: &mut Sha256, root: &Path, rel: &str) {
    hasher.update(rel.as_bytes());
    hasher.update([0]);
    let full = root.join(rel);
    match std::fs::symlink_metadata(&full) {
        Ok(meta) if meta.file_type().is_symlink() => {
            hasher.update(b"L:");
            if let Ok(target) = std::fs::read_link(&full) {
                hasher.update(target.to_string_lossy().as_bytes());
            }
        }
        Ok(meta) if meta.is_file() => {
            hasher.update(b"F:");
            hasher.update(meta.len().to_le_bytes());
            if meta.len() <= MAX_HASH_BYTES {
                if let Ok(file) = std::fs::File::open(&full) {
                    let mut buf = Vec::with_capacity(meta.len() as usize);
                    if file.take(MAX_HASH_BYTES + 1).read_to_end(&mut buf).is_ok() {
                        hasher.update(&buf);
                    }
                }
            } else if let Ok(mtime) = meta.modified().and_then(|t| t.duration_since(UNIX_EPOCH).map_err(std::io::Error::other)) {
                hasher.update(mtime.as_nanos().to_le_bytes());
            }
        }
        Ok(meta) if meta.is_dir() => {
            hasher.update(b"D");
        }
        _ => {
            hasher.update(b"M");
        }
    }
    hasher.update([0]);
}

/// Captures the current exact code state of `dir`. Never writes to the repository.
pub fn snapshot(dir: &Path) -> CodeState {
    let head = git(dir, &["rev-parse", "--verify", "-q", "HEAD"])
        .and_then(|b| String::from_utf8(b).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    // Porcelain v1 always names paths relative to the worktree root.
    if let Some(root) = git(dir, &["rev-parse", "--show-toplevel"])
        .and_then(|b| String::from_utf8(b).ok())
        .map(|s| std::path::PathBuf::from(s.trim_end_matches(['\r', '\n'])))
        && let Some(status_bytes) = git(&root, &["status", "--porcelain=v1", "-z", "-uall"])
    {
        let mut hasher = Sha256::new();
        hasher.update(b"git-v1\0");
        if let Some(h) = &head {
            hasher.update(h.as_bytes());
        }
        hasher.update([0]);

        let mut dirty_paths: Vec<String> = Vec::new();
        let mut parts = status_bytes.split(|&b| b == 0).peekable();
        while let Some(entry) = parts.next() {
            if entry.len() < 4 {
                continue;
            }
            let status = &entry[..2];
            let path = String::from_utf8_lossy(&entry[3..]).into_owned();
            hasher.update(status);
            hasher.update(b":");
            dirty_paths.push(path);
            // Renames/copies emit an extra NUL-terminated original path.
            if matches!(status[0], b'R' | b'C') || matches!(status[1], b'R' | b'C') {
                if let Some(orig) = parts.next() {
                    hasher.update(orig);
                    hasher.update([0]);
                }
            }
        }
        dirty_paths.sort();
        dirty_paths.dedup();
        let dirty = !dirty_paths.is_empty();
        // Also hash staged diff so staged vs unstaged transitions change the fingerprint.
        if dirty && let Some(staged) = git(&root, &["diff", "--cached", "--raw", "-z"]) {
            hasher.update(b"S\0");
            hasher.update(&staged);
            hasher.update([0]);
        }
        for rel in &dirty_paths {
            hash_file_entry(&mut hasher, &root, rel);
        }
        let fingerprint = format!("{:x}", hasher.finalize());
        let short = head.as_deref().map(|h| &h[..h.len().min(7)]);
        let label = match (short, dirty) {
            (Some(s), false) => s.to_string(),
            (Some(s), true) => format!("{s} + zmiany robocze"),
            (None, true) => "zmiany robocze".to_string(),
            (None, false) => "pusty katalog".to_string(),
        };
        return CodeState { head, dirty, fingerprint, label };
    }

    // Non-git fallback: hash discovered project files.
    let mut hasher = Sha256::new();
    hasher.update(b"plain-v1\0");
    let files = crate::project::files(dir);
    for rel in files.iter().filter(|f| !f.ends_with('/')).take(2000) {
        hash_file_entry(&mut hasher, dir, rel);
    }
    let fingerprint = format!("{:x}", hasher.finalize());
    CodeState {
        head: None,
        dirty: false,
        fingerprint,
        label: "stan plików".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn init_git(dir: &Path) {
        let run = |args: &[&str]| {
            let st = crate::background::command("git").arg("-C").arg(dir).args(args).status().unwrap();
            assert!(st.success(), "git {args:?} failed");
        };
        run(&["init", "-q", "-b", "main"]);
        run(&["config", "user.email", "test@example.com"]);
        run(&["config", "user.name", "Test"]);
        run(&["config", "commit.gpgsign", "false"]);
        std::fs::write(dir.join("a.txt"), "v1\n").unwrap();
        run(&["add", "a.txt"]);
        run(&["commit", "-q", "-m", "initial"]);
    }

    #[test]
    fn regression_nested_project() {
        let repo = tempfile::tempdir().unwrap();
        init_git(repo.path());
        let sub = repo.path().join("app");
        std::fs::create_dir(&sub).unwrap();
        std::fs::write(sub.join("code.js"), "one").unwrap();
        let first = snapshot(&sub);
        std::fs::write(sub.join("code.js"), "two").unwrap();
        assert_ne!(first, snapshot(&sub));
        assert_eq!(snapshot(repo.path()), snapshot(&sub));
    }

    #[test]
    fn fingerprint_changes_on_any_edit_or_commit_and_reverts_when_restored() {
        let dir = tempfile::tempdir().unwrap();
        init_git(dir.path());

        let clean = snapshot(dir.path());
        assert!(clean.head.is_some() && !clean.dirty);
        assert_eq!(clean, snapshot(dir.path()));

        // Unstaged edit changes fingerprint.
        std::fs::write(dir.path().join("a.txt"), "v2\n").unwrap();
        let edited = snapshot(dir.path());
        assert!(edited.dirty);
        assert_ne!(clean.fingerprint, edited.fingerprint);

        // Untracked file changes fingerprint.
        std::fs::write(dir.path().join("new.txt"), "hello\n").unwrap();
        let untracked = snapshot(dir.path());
        assert_ne!(edited.fingerprint, untracked.fingerprint);

        // Reverting restores exact fingerprint.
        std::fs::remove_file(dir.path().join("new.txt")).unwrap();
        std::fs::write(dir.path().join("a.txt"), "v1\n").unwrap();
        assert_eq!(snapshot(dir.path()).fingerprint, clean.fingerprint);
    }
}
