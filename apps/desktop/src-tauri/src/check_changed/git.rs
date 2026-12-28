//! Git change discovery for `check_changed`.
//!
//! Resolves the repository root, shared common git dir (for cross-worktree caching),
//! base commit (requested ref, default base branch, `HEAD`, or `HEAD~1`), and all
//! changed files (committed since base, staged, unstaged, and untracked non-ignored).

use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

const GIT_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitChangeSet {
    pub root: PathBuf,
    /// Shared across all git worktrees of the same repository.
    pub repo_key: String,
    /// Human-readable base ref label, e.g. `"origin/main"`, `"HEAD"`, `"HEAD~1"`, `"(unborn)"`.
    pub base_ref: String,
    /// Full 40-char base commit hash, or `""` for an unborn repository with no commits yet.
    pub base_commit: String,
    /// Sorted, deduplicated, POSIX-separated paths relative to `root`.
    pub files: Vec<String>,
}

/// Validates a caller-supplied git ref string so it cannot act as a CLI option or range.
pub fn validate_base_ref(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("base ref cannot be empty".into());
    }
    if trimmed.len() > 200 {
        return Err("base ref is too long".into());
    }
    if trimmed.starts_with('-') {
        return Err("base ref cannot start with '-'".into());
    }
    if trimmed.contains("..")
        || trimmed.contains("@{")
        || trimmed.bytes().any(|b| b <= 0x20 || b == 0x7f)
    {
        return Err(format!("invalid base ref: '{trimmed}'"));
    }
    Ok(trimmed.to_string())
}

fn git_bytes(cwd: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let mut cmd = crate::background::command("git");
    cmd.args([
        "--no-optional-locks",
        "-c",
        "core.quotePath=false",
        "-c",
        "core.fsmonitor=false",
    ])
    .arg("-C")
    .arg(cwd)
    .args(args)
    .env("GIT_TERMINAL_PROMPT", "0");
    let out = crate::within::output(&mut cmd, GIT_TIMEOUT)?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("git {} failed", args.first().copied().unwrap_or_default())
        } else {
            stderr
        });
    }
    Ok(out.stdout)
}

fn git_text(cwd: &Path, args: &[&str]) -> Result<String, String> {
    let bytes = git_bytes(cwd, args)?;
    Ok(String::from_utf8_lossy(&bytes).trim().to_string())
}

fn verify_commit(root: &Path, git_ref: &str) -> Option<String> {
    let spec = format!("{git_ref}^{{commit}}");
    git_text(root, &["rev-parse", "--verify", "--quiet", &spec])
        .ok()
        .filter(|s| !s.is_empty())
}

fn merge_base(root: &Path, git_ref: &str) -> Option<String> {
    git_text(root, &["merge-base", "HEAD", git_ref])
        .ok()
        .filter(|s| !s.is_empty())
}

fn short_sha_str(text: &str) -> String {
    let digest = Sha256::digest(text.as_bytes());
    digest.iter().take(8).map(|b| format!("{b:02x}")).collect()
}

/// Computes a stable repository key shared across all git worktrees of the same repo.
pub fn repo_cache_key(root: &Path) -> String {
    if let Ok(common) = git_text(root, &["rev-parse", "--git-common-dir"])
        && !common.is_empty()
    {
        let joined = root.join(&common);
        let canon = joined.canonicalize().unwrap_or(joined);
        return short_sha_str(&canon.to_string_lossy());
    }
    let canon = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    short_sha_str(&canon.to_string_lossy())
}

fn resolve_base(root: &Path, requested_base: Option<&str>) -> Result<(String, String), String> {
    let head_oid = verify_commit(root, "HEAD");

    if let Some(req) = requested_base {
        let valid = validate_base_ref(req)?;
        if head_oid.is_none() {
            return Err(format!(
                "Cannot compare against '{valid}': repository has no commits yet."
            ));
        }
        let target = verify_commit(root, &valid)
            .ok_or_else(|| format!("Base ref '{valid}' was not found in this git repository."))?;
        let base = merge_base(root, &target).unwrap_or(target);
        return Ok((valid, base));
    }

    let Some(head) = head_oid else {
        return Ok(("(unborn)".into(), String::new()));
    };

    // Build candidate base refs in priority order: upstream, origin/HEAD, common main/master refs.
    let mut candidates: Vec<String> = Vec::new();
    if let Ok(upstream) = git_text(root, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"])
        && !upstream.is_empty()
    {
        candidates.push(upstream);
    }
    if let Ok(origin_head) = git_text(root, &["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"])
        && !origin_head.is_empty()
        && !candidates.contains(&origin_head)
    {
        candidates.push(origin_head);
    }
    for name in ["public/main", "origin/main", "origin/master", "main", "master"] {
        if !candidates.iter().any(|c| c == name) {
            candidates.push(name.to_string());
        }
    }

    // Prefer a base ref whose merge-base differs from HEAD (feature branch / worktree with commits).
    let mut matching_head: Option<String> = None;
    for candidate in &candidates {
        if verify_commit(root, candidate).is_none() {
            continue;
        }
        if let Some(mb) = merge_base(root, candidate) {
            if mb != head {
                return Ok((candidate.clone(), mb));
            }
            if matching_head.is_none() {
                matching_head = Some(candidate.clone());
            }
        }
    }

    // If working tree has uncommitted or untracked changes, compare directly against HEAD.
    if has_working_tree_changes(root, &head) {
        return Ok((matching_head.unwrap_or_else(|| "HEAD".into()), head));
    }

    // Working tree is clean: if a remote base ref exists and equals HEAD, there are no changes.
    if let Some(ref_name) = matching_head
        && ref_name.contains('/')
    {
        return Ok((ref_name, head));
    }

    // Local-only repo (or clean branch without remote) with a commit: compare against HEAD~1
    // so checking right after making a commit checks that commit.
    if let Some(parent) = verify_commit(root, "HEAD~1") {
        return Ok(("HEAD~1".into(), parent));
    }

    Ok(("HEAD".into(), head))
}

fn has_working_tree_changes(root: &Path, head: &str) -> bool {
    let tracked = git_bytes(root, &["diff", "--name-only", "--no-renames", "-z", head, "--"])
        .is_ok_and(|b| !b.is_empty());
    if tracked {
        return true;
    }
    git_bytes(root, &["ls-files", "--others", "--exclude-standard", "-z"])
        .is_ok_and(|b| !b.is_empty())
}

fn parse_nul_paths(bytes: &[u8]) -> impl Iterator<Item = String> + '_ {
    bytes.split(|&b| b == 0).filter(|s| !s.is_empty()).map(|s| {
        String::from_utf8_lossy(s)
            .replace('\\', "/")
            .trim_start_matches("./")
            .to_string()
    })
}

/// Collects changed files in `project_path` relative to `requested_base` (or default base / last commit),
/// including committed branch edits, staged edits, unstaged edits, and untracked non-ignored files.
pub fn collect_changes(project_path: &Path, requested_base: Option<&str>) -> Result<GitChangeSet, String> {
    if !project_path.is_dir() {
        return Err(format!("Project folder does not exist: {}", project_path.display()));
    }
    let root = match git_text(project_path, &["rev-parse", "--show-toplevel"]) {
        Ok(top) if !top.is_empty() => PathBuf::from(top),
        _ => {
            return Err(
                "This folder is not a git repository; check_changed needs git to detect changed files."
                    .into(),
            );
        }
    };
    let root = root.canonicalize().unwrap_or(root);
    let repo_key = repo_cache_key(&root);
    let (base_ref, base_commit) = resolve_base(&root, requested_base)?;

    let mut set = BTreeSet::new();
    if base_commit.is_empty() {
        if let Ok(staged) = git_bytes(&root, &["diff", "--cached", "--name-only", "--no-renames", "-z", "--"]) {
            set.extend(parse_nul_paths(&staged));
        }
    } else {
        let tracked = git_bytes(
            &root,
            &["diff", "--name-only", "--no-renames", "-z", &base_commit, "--"],
        )?;
        set.extend(parse_nul_paths(&tracked));
    }
    let untracked = git_bytes(&root, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    set.extend(parse_nul_paths(&untracked));

    Ok(GitChangeSet {
        root,
        repo_key,
        base_ref,
        base_commit,
        files: set.into_iter().collect(),
    })
}
