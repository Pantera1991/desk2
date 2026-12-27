//! Real workspace-vs-copy diff & synchronization (Item 8).
//!
//! Instead of relying on `git status` (which goes empty after an agent commits or switches
//! branches, leaving the isolated copy stale), compares the real project directory directly
//! against `copy_root` by size + mtime + SHA-256 hash, including deletions, and flags
//! `needs_restart` whenever `package.json` or any lockfile changes.

use crate::launch::{
    collect_project_files, is_safe_rel, is_secret_path, should_skip_heavy_subpath,
};
use crate::snapshot::sha256_hex;
use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

const RESTART_TRIGGER_FILES: &[&str] = &[
    "package.json",
    "pnpm-lock.yaml",
    "package-lock.json",
    "yarn.lock",
    "bun.lock",
    "bun.lockb",
];

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SyncDiff {
    /// All added, modified, and deleted relative paths (relative to `project_root`).
    pub changed_files: Vec<String>,
    pub deleted_files: Vec<String>,
    /// True when `package.json` or a lockfile changed (requires restarting the dev server).
    pub needs_restart: bool,
}

/// Compare `project_root` against `copy_root`, sync every added/modified/deleted non-secret
/// file into `copy_root`, and return the exact `SyncDiff`.
pub fn sync_and_diff_copy(
    project_root: &Path,
    copy_root: &Path,
    front_dir_rel: &str,
) -> Result<SyncDiff, String> {
    let proj_files: BTreeSet<String> = collect_project_files(project_root)
        .into_iter()
        .filter(|rel| {
            let p = Path::new(rel);
            is_safe_rel(p)
                && !is_secret_path(p)
                && !should_skip_heavy_subpath(rel, front_dir_rel)
                && !rel.starts_with(".front-check/")
        })
        .collect();

    let copy_files = collect_copy_tracked_files(copy_root);

    let mut changed = BTreeSet::<String>::new();
    let mut deleted = BTreeSet::<String>::new();

    // 1. Added or modified files in project_root -> copy into copy_root.
    for rel in &proj_files {
        let src = project_root.join(rel);
        let Ok(src_meta) = fs::symlink_metadata(&src) else {
            continue;
        };
        if !src_meta.is_file() {
            continue;
        }
        let dst = copy_root.join(rel);
        let differs = match fs::symlink_metadata(&dst) {
            Err(_) => true,
            Ok(dst_meta) => {
                if !dst_meta.is_file() || dst_meta.len() != src_meta.len() {
                    true
                } else if dst_meta.modified().ok() == src_meta.modified().ok() {
                    false
                } else {
                    // Size matches, mtime differs -> verify exact content with SHA-256!
                    file_hash(&src) != file_hash(&dst)
                }
            }
        };
        if differs {
            if let Some(parent) = dst.parent() {
                let _ = fs::create_dir_all(parent);
            }
            fs::copy(&src, &dst)
                .map_err(|e| format!("Failed to sync {rel} into isolated copy: {e}"))?;
            changed.insert(rel.clone());
        }
    }

    // 2. Deleted files present in copy_root but gone from project_root -> remove from copy_root.
    for rel in &copy_files {
        if rel == ".env" || rel.ends_with("/.env") {
            // Seeded example `.env` inside copy is never treated as deleted from project.
            continue;
        }
        if !proj_files.contains(rel) {
            let dst = copy_root.join(rel);
            let _ = fs::remove_file(&dst);
            deleted.insert(rel.clone());
            changed.insert(rel.clone());
        }
    }

    let needs_restart = changed.iter().any(|rel| {
        let name = Path::new(rel)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("");
        RESTART_TRIGGER_FILES.contains(&name)
    });

    Ok(SyncDiff {
        changed_files: changed.into_iter().collect(),
        deleted_files: deleted.into_iter().collect(),
        needs_restart,
    })
}

fn file_hash(path: &Path) -> Option<String> {
    fs::read(path).ok().map(|b| sha256_hex(&b))
}

fn collect_copy_tracked_files(copy_root: &Path) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    walk_copy(copy_root, copy_root, 0, &mut out);
    out
}

fn walk_copy(root: &Path, dir: &Path, depth: usize, out: &mut BTreeSet<String>) {
    if depth > 8 || out.len() > 25_000 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if matches!(
            name.as_str(),
            "node_modules" | ".git" | ".next" | ".nuxt" | ".svelte-kit" | "target" | ".front-check"
        ) {
            continue;
        }
        let path = entry.path();
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_dir() {
            walk_copy(root, &path, depth + 1, out);
        } else if ft.is_file()
            && let Ok(rel) = path.strip_prefix(root)
        {
            out.insert(rel.to_string_lossy().replace('\\', "/"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::launch::prepare_isolated_copy;
    use crate::sandbox::create_temp_dir;
    use std::process::Command;

    #[test]
    fn detects_committed_edits_deletions_and_package_json_restart_even_when_git_status_clean() {
        let dir = create_temp_dir("test-sync-git-").unwrap();
        let root = dir.path();

        // Initialize a real git repo and commit initial files.
        let git = |args: &[&str]| {
            let st = Command::new("git")
                .arg("-C")
                .arg(root)
                .args(args)
                .status()
                .unwrap();
            assert!(st.success(), "git {args:?} failed");
        };
        git(&["init", "-q"]);
        git(&["config", "user.email", "test@localhost"]);
        git(&["config", "user.name", "test"]);

        fs::write(root.join("index.html"), "<h1>v1</h1>").unwrap();
        fs::write(root.join("extra.html"), "<h1>remove me</h1>").unwrap();
        fs::write(root.join("package.json"), r#"{"name":"demo","version":"1.0.0"}"#).unwrap();
        git(&["add", "-A"]);
        git(&["commit", "-qm", "initial"]);

        // Create isolated copy at commit 1.
        let (_guard, copy_root) = prepare_isolated_copy(root, "").unwrap();
        let initial = sync_and_diff_copy(root, &copy_root, "").unwrap();
        assert!(initial.changed_files.is_empty());
        assert!(!initial.needs_restart);

        // Agent edits index.html, deletes extra.html, and COMMITS (so `git status` is clean!).
        fs::write(root.join("index.html"), "<h1>v2 committed!</h1>").unwrap();
        fs::remove_file(root.join("extra.html")).unwrap();
        git(&["add", "-A"]);
        git(&["commit", "-qm", "agent edit"]);

        let diff = sync_and_diff_copy(root, &copy_root, "").unwrap();
        assert!(diff.changed_files.contains(&"index.html".to_string()));
        assert!(diff.deleted_files.contains(&"extra.html".to_string()));
        assert!(!diff.needs_restart);
        assert_eq!(
            fs::read_to_string(copy_root.join("index.html")).unwrap(),
            "<h1>v2 committed!</h1>"
        );
        assert!(!copy_root.join("extra.html").exists());

        // Modifying package.json triggers `needs_restart = true`.
        fs::write(root.join("package.json"), r#"{"name":"demo","version":"1.0.1"}"#).unwrap();
        let diff2 = sync_and_diff_copy(root, &copy_root, "").unwrap();
        assert!(diff2.needs_restart);
        assert!(diff2.changed_files.contains(&"package.json".to_string()));
    }
}
