//! Discovery cache, owner consent with tamper detection (same principle as `proof/config.rs`),
//! safety brake validation on the start command, and per-project auto-fix settings.
//!
//! Agents have NO tool or write path to grant consent or edit `consent.json`.

use super::storage::{canonical_key, canonical_path, front_root, write_atomic_private};
use super::FrontConsentChange;
use front_check::{FrontProject, discover_fronts};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, UNIX_EPOCH};

const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const GIT_TIMEOUT: Duration = Duration::from_secs(10);

const SERVER_CONFIG_FILES: &[&str] = &[
    "vite.config.ts",
    "vite.config.mts",
    "vite.config.js",
    "vite.config.mjs",
    "vite.config.cjs",
    "next.config.ts",
    "next.config.mjs",
    "next.config.js",
    "next.config.cjs",
    "nuxt.config.ts",
    "nuxt.config.js",
    "astro.config.mjs",
    "astro.config.ts",
    "astro.config.js",
    "svelte.config.js",
    "svelte.config.ts",
    "webpack.config.js",
    "webpack.config.ts",
    "remix.config.js",
    "angular.json",
];

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsentRecord {
    pub start: String,
    pub allowed_at_ms: u64,
    /// Relative paths (from cwd) -> SHA-256 hash of package.json scripts, referenced scripts,
    /// and server config files at the moment the owner clicked "Pozwól i uruchom".
    #[serde(default)]
    pub baseline: BTreeMap<String, String>,
    /// Auto-fix new problems on changed views before "gotowe" (Point 16). Default: true.
    #[serde(default = "default_true")]
    pub auto_fix: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ConsentStore {
    /// Keyed by `<canonical_repo_root>\0<front_dir>`.
    pub grants: BTreeMap<String, ConsentRecord>,
    /// Per-project auto_fix overrides even before consent is granted.
    pub auto_fix_prefs: BTreeMap<String, bool>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ConsentStatus {
    NotAllowed,
    Allowed,
    Changed(FrontConsentChange),
}

impl ConsentStore {
    pub fn path(support_dir: &Path) -> PathBuf {
        front_root(support_dir).join("consent.json")
    }

    pub fn load(support_dir: &Path) -> Self {
        let p = Self::path(support_dir);
        fs::read(&p)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, support_dir: &Path) -> Result<(), String> {
        let bytes = serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?;
        write_atomic_private(&Self::path(support_dir), &bytes)
    }

    pub fn key(repo_root: &Path, front_dir: &str) -> String {
        format!("{}\0{}", canonical_key(repo_root), front_dir.trim_matches('/'))
    }

    pub fn auto_fix_enabled(&self, repo_root: &Path, front_dir: &str) -> bool {
        let k = Self::key(repo_root, front_dir);
        if let Some(&v) = self.auto_fix_prefs.get(&k) {
            return v;
        }
        self.grants.get(&k).map(|g| g.auto_fix).unwrap_or(true)
    }

    pub fn set_auto_fix(&mut self, repo_root: &Path, front_dir: &str, enabled: bool) {
        let k = Self::key(repo_root, front_dir);
        self.auto_fix_prefs.insert(k.clone(), enabled);
        if let Some(rec) = self.grants.get_mut(&k) {
            rec.auto_fix = enabled;
        }
    }

    /// Record explicit human owner consent for `(repo_root, front_dir)` and its current `start`
    /// command, capturing SHA-256 baselines of package.json scripts and server configs.
    pub fn grant(
        &mut self,
        repo_root: &Path,
        cwd: &Path,
        front_dir: &str,
        start: &str,
        now_ms: u64,
    ) {
        let k = Self::key(repo_root, front_dir);
        let auto_fix = self.auto_fix_enabled(repo_root, front_dir);
        let baseline = capture_front_baseline(cwd, front_dir, start);
        self.grants.insert(
            k,
            ConsentRecord {
                start: start.to_string(),
                allowed_at_ms: now_ms,
                baseline,
                auto_fix,
            },
        );
    }

    /// Verify whether owner consent still holds for the current files and start command in `cwd`.
    /// Any edit to the start command, `package.json` scripts, referenced scripts, or server config
    /// expires consent immediately and returns `ConsentStatus::Changed`.
    pub fn check(
        &self,
        repo_root: &Path,
        cwd: &Path,
        front_dir: &str,
        current_start: &str,
    ) -> ConsentStatus {
        let k = Self::key(repo_root, front_dir);
        let Some(rec) = self.grants.get(&k) else {
            return ConsentStatus::NotAllowed;
        };

        let current = capture_front_baseline(cwd, front_dir, current_start);
        let mut changed_files = BTreeSet::<String>::new();

        for (rel, old_hash) in &rec.baseline {
            if old_hash.len() != 64
                || !old_hash.bytes().all(|b| b.is_ascii_hexdigit())
                || current.get(rel) != Some(old_hash)
            {
                changed_files.insert(rel.clone());
            }
        }
        for (rel, new_hash) in &current {
            if rec.baseline.get(rel) != Some(new_hash) {
                changed_files.insert(rel.clone());
            }
        }

        let start_changed = rec.start != current_start;
        if !start_changed && changed_files.is_empty() {
            return ConsentStatus::Allowed;
        }

        let files: Vec<String> = changed_files.into_iter().collect();
        let diff = git_diff_redacted(cwd, &files);
        ConsentStatus::Changed(FrontConsentChange {
            files,
            diff,
            previous_start: rec.start.clone(),
            current_start: current_start.to_string(),
        })
    }
}

/// Capture SHA-256 hashes of all files that can affect how the dev server starts:
/// - `package.json` `"scripts"` section (root + front_dir)
/// - server/bundler config files (`vite.config.*`, `next.config.*`, etc.)
/// - any scripts referenced by `start` (using `proof::config::capture_baseline`).
pub fn capture_front_baseline(cwd: &Path, front_dir: &str, start: &str) -> BTreeMap<String, String> {
    let cwd_canon = canonical_path(cwd);
    let front_path = if front_dir.is_empty() {
        cwd_canon.clone()
    } else {
        cwd_canon.join(front_dir)
    };

    // Reuse `proof::config::capture_baseline` for command-referenced scripts & package.json chains.
    let mut out = crate::proof::config::capture_baseline(&cwd_canon, &front_path, start, "package.json");

    // Add root + front_dir package.json and all server/bundler configs.
    let mut extra = BTreeSet::<PathBuf>::new();
    for dir in [&cwd_canon, &front_path] {
        let pkg = dir.join("package.json");
        if pkg.is_file() {
            extra.insert(canonical_path(&pkg));
        }
        for cfg in SERVER_CONFIG_FILES {
            let p = dir.join(cfg);
            if p.is_file() {
                extra.insert(canonical_path(&p));
            }
        }
    }

    for path in extra {
        let rel = path
            .strip_prefix(&cwd_canon)
            .ok()
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|| path.to_string_lossy().replace('\\', "/"));
        out.insert(rel, hash_file(&path));
    }
    out
}

fn hash_file(path: &Path) -> String {
    let Ok(resolved) = fs::canonicalize(path) else {
        return "missing".into();
    };
    let mut opts = File::options();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
    }
    let Ok(mut file) = opts.open(&resolved) else {
        return "unreadable".into();
    };
    if !file.metadata().is_ok_and(|m| m.is_file()) {
        return "not-file".into();
    }
    // For package.json, hash only the `"scripts"` object (same as `proof/config.rs`) so
    // bumping an unrelated version/description field doesn't falsely expire consent, while any
    // script change expires it immediately.
    if resolved.file_name().and_then(|n| n.to_str()) == Some("package.json") {
        let mut bytes = Vec::new();
        if (&mut file).take(MAX_FILE_BYTES + 1).read_to_end(&mut bytes).is_err() {
            return "unreadable".into();
        }
        if bytes.len() as u64 <= MAX_FILE_BYTES
            && let Ok(val) = serde_json::from_slice::<serde_json::Value>(&bytes)
            && let Ok(scripts) = serde_json::to_vec(&val["scripts"])
        {
            return format!("{:x}", Sha256::digest(&scripts));
        }
        return format!("{:x}", Sha256::digest(&bytes));
    }
    // Git on Windows writes the same file with CRLF in one worktree and with LF in another. That is no change.
    let mut hash = Sha256::new();
    let mut reader = std::io::BufReader::new(file);
    let mut line = Vec::new();
    loop {
        line.clear();
        match std::io::BufRead::read_until(&mut reader, b'\n', &mut line) {
            Ok(0) => break,
            Ok(_) if line.ends_with(b"\r\n") => {
                hash.update(&line[..line.len() - 2]);
                hash.update(b"\n");
            }
            Ok(_) => hash.update(&line),
            Err(_) => return "unreadable".into(),
        }
    }
    format!("{:x}", hash.finalize())
}

fn git_diff_redacted(cwd: &Path, files: &[String]) -> String {
    if files.is_empty() {
        return String::new();
    }
    let mut cmd = Command::new("git");
    cmd.args(["--no-optional-locks", "-c", "core.fsmonitor=false", "-C"])
        .arg(cwd)
        .args(["diff", "--no-ext-diff", "--no-textconv", "HEAD", "--"])
        .args(files)
        .env("GIT_TERMINAL_PROMPT", "0");
    let raw = crate::within::output(&mut cmd, GIT_TIMEOUT)
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();
    let redacted = crate::automations::redact(&raw);
    if redacted.chars().count() > 4000 {
        let cut: String = redacted.chars().take(4000).collect();
        format!("{cut}\n…")
    } else {
        redacted
    }
}

/// Check the front start command against Desk's safety brake (Point 6), using the exact same
/// rules and `Place` as `proof/runner.rs`. Returns `Some(reason)` if blocked.
pub fn check_start_brake(
    repo_root: &Path,
    cwd: &Path,
    front_dir: &str,
    support_dir: &Path,
    start_cmd: &str,
) -> Option<String> {
    if start_cmd.trim().is_empty() || start_cmd.trim() == "(static)" {
        return None;
    }
    let run_dir = if front_dir.is_empty() {
        cwd.to_path_buf()
    } else {
        cwd.join(front_dir)
    };
    let place = crate::proof::runner::brake_place(repo_root, &run_dir, support_dir);
    crate::proof::runner::check_brake(start_cmd, &place)
}

/// Fast discovery cache (Point 4): caches `discover_fronts(cwd)` per canonical folder until
/// any `package.json` or server config file changes (mtime + size + existence stamp).
#[derive(Default)]
pub struct DetectCache {
    entries: HashMap<String, (String, Vec<FrontProject>)>,
}

impl DetectCache {
    pub fn detect(&mut self, cwd: &Path) -> Vec<FrontProject> {
        if !cwd.is_dir() {
            return Vec::new();
        }
        let key = canonical_key(cwd);
        let stamp = detect_stamp(cwd);
        if let Some((cached_stamp, cached_projects)) = self.entries.get(&key)
            && *cached_stamp == stamp
        {
            return cached_projects.clone();
        }
        let found = discover_fronts(cwd).unwrap_or_default();
        self.entries.insert(key, (stamp, found.clone()));
        found
    }

    pub fn invalidate(&mut self, cwd: &Path) {
        self.entries.remove(&canonical_key(cwd));
    }
}

/// Fast, non-spawning metadata stamp over root + 1-level workspace `package.json` and configs.
fn detect_stamp(cwd: &Path) -> String {
    let mut parts = Vec::<String>::new();
    let mut dirs = vec![cwd.to_path_buf()];
    for sub in ["apps", "packages", "web", "frontend", "client", "site"] {
        let base = cwd.join(sub);
        if base.is_dir() {
            dirs.push(base.clone());
            if let Ok(rd) = fs::read_dir(&base) {
                for entry in rd.flatten().take(32) {
                    if entry.file_type().is_ok_and(|ft| ft.is_dir()) {
                        dirs.push(entry.path());
                    }
                }
            }
        }
    }
    dirs.sort();
    dirs.dedup();

    for dir in dirs {
        let rel_dir = dir
            .strip_prefix(cwd)
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();
        for name in ["package.json", "index.html"]
            .into_iter()
            .chain(SERVER_CONFIG_FILES.iter().copied())
        {
            let p = dir.join(name);
            if let Ok(meta) = fs::metadata(&p) {
                let mtime = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_nanos())
                    .unwrap_or(0);
                parts.push(format!("{rel_dir}/{name}:{}:{mtime}", meta.len()));
            }
        }
    }
    let mut h = Sha256::new();
    for part in parts {
        h.update(part.as_bytes());
        h.update(b"\n");
    }
    format!("{:x}", h.finalize())
}
