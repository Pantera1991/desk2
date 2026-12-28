//! Persistent green-result cache and external tool caches (`tsbuildinfo`, Jest cache).
//!
//! All data lives strictly inside Desk's data directory (`<support_dir>/check-changed/`),
//! never inside the user's project. Cache entries are shared across all git worktrees of
//! the same repository via `repo_key`, and pruned by age (TTL) and total disk size.

use super::discover::PlannedStep;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const CACHE_VERSION: u32 = 1;
pub const DEFAULT_TTL_SECS: u64 = 7 * 24 * 60 * 60; // 7 days
pub const DEFAULT_MAX_BYTES: u64 = 64 * 1024 * 1024; // 64 MiB
const MAX_HASH_FILE_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedStep {
    pub id: String,
    pub tool: String,
    pub package: String,
    pub command: String,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedPass {
    pub version: u32,
    pub key: String,
    pub passed_at_secs: u64,
    pub base_ref: String,
    pub base_commit: String,
    pub changed_count: usize,
    pub steps: Vec<CachedStep>,
}

#[derive(Debug, Clone)]
pub struct CacheStore {
    root: PathBuf,
    pub ttl_secs: u64,
    pub max_bytes: u64,
}

impl CacheStore {
    pub fn new(support_dir: &Path) -> Self {
        Self {
            root: support_dir.join("check-changed"),
            ttl_secs: DEFAULT_TTL_SECS,
            max_bytes: DEFAULT_MAX_BYTES,
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    fn entries_root(&self) -> PathBuf {
        self.root.join("entries")
    }

    fn entry_path(&self, repo_key: &str, pass_key: &str) -> PathBuf {
        self.entries_root().join(repo_key).join(format!("{pass_key}.json"))
    }

    /// External `.tsbuildinfo` path outside the user's project.
    pub fn tsbuildinfo_path(&self, repo_key: &str, package_rel: &str) -> PathBuf {
        let pkg_hash = short_sha(package_rel);
        self.root
            .join("tsbuildinfo")
            .join(repo_key)
            .join(format!("{pkg_hash}.tsbuildinfo"))
    }

    /// External Jest cache directory outside the user's project.
    pub fn jest_cache_dir(&self, repo_key: &str, package_rel: &str) -> PathBuf {
        let pkg_hash = short_sha(package_rel);
        self.root.join("jest-cache").join(repo_key).join(pkg_hash)
    }

    pub fn read(&self, repo_key: &str, pass_key: &str, now_secs: u64) -> Option<CachedPass> {
        let path = self.entry_path(repo_key, pass_key);
        let text = fs::read_to_string(&path).ok()?;
        let entry: CachedPass = serde_json::from_str(&text).ok()?;
        if entry.version != CACHE_VERSION || entry.key != pass_key {
            return None;
        }
        if now_secs.saturating_sub(entry.passed_at_secs) > self.ttl_secs {
            let _ = fs::remove_file(&path);
            return None;
        }
        Some(entry)
    }

    pub fn write(&self, repo_key: &str, entry: &CachedPass, now_secs: u64) -> Result<(), String> {
        let path = self.entry_path(repo_key, &entry.key);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let text = serde_json::to_string_pretty(entry).map_err(|e| e.to_string())?;
        crate::accounts::write_atomic(&path, text.as_bytes())?;
        self.prune(now_secs);
        Ok(())
    }

    /// Prunes expired entries and enforces `max_bytes` across `<support_dir>/check-changed/`
    /// by removing the oldest files first.
    pub fn prune(&self, now_secs: u64) {
        // 1. Remove expired pass cache files by recorded `passed_at_secs` or mtime.
        let entries_dir = self.entries_root();
        let mut all_files: Vec<(u64, u64, PathBuf)> = Vec::new();
        collect_files(&entries_dir, &mut all_files);
        for (mtime, _, path) in &all_files {
            let expired = fs::read_to_string(path)
                .ok()
                .and_then(|t| serde_json::from_str::<CachedPass>(&t).ok())
                .map(|e| e.version != CACHE_VERSION || now_secs.saturating_sub(e.passed_at_secs) > self.ttl_secs)
                .unwrap_or_else(|| now_secs.saturating_sub(*mtime) > self.ttl_secs);
            if expired {
                let _ = fs::remove_file(path);
            }
        }

        // 2. Enforce total size budget across the entire check-changed cache root.
        let mut files: Vec<(u64, u64, PathBuf)> = Vec::new();
        collect_files(&self.root, &mut files);
        let mut total: u64 = files.iter().map(|(_, sz, _)| *sz).sum();
        if total <= self.max_bytes {
            return;
        }
        // Oldest first, by the full time: two entries written within one second are common.
        files.sort_by_cached_key(|(_, _, path)| (fs::metadata(path).and_then(|m| m.modified()).ok(), path.clone()));
        for (_, sz, path) in files {
            if total <= self.max_bytes {
                break;
            }
            if fs::remove_file(&path).is_ok() {
                total = total.saturating_sub(sz);
            }
        }
    }
}

fn collect_files(dir: &Path, out: &mut Vec<(u64, u64, PathBuf)>) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    for entry in rd.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_symlink() {
            continue;
        }
        if meta.is_dir() {
            collect_files(&path, out);
        } else if meta.is_file() {
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_secs());
            out.push((mtime, meta.len(), path));
        }
    }
}

pub fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn short_sha(text: &str) -> String {
    let digest = Sha256::digest(text.as_bytes());
    digest.iter().take(8).map(|b| format!("{b:02x}")).collect()
}

fn hash_field(hasher: &mut Sha256, label: &str, bytes: &[u8]) {
    hasher.update(label.as_bytes());
    hasher.update(b"\0");
    hasher.update((bytes.len() as u64).to_le_bytes());
    hasher.update(b"\0");
    hasher.update(bytes);
}

fn read_file_for_hash(path: &Path) -> Option<Vec<u8>> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let mut file = File::open(path).ok()?;
    if meta.len() <= MAX_HASH_FILE_BYTES {
        let mut buf = Vec::with_capacity(meta.len() as usize);
        if (&mut file).take(MAX_HASH_FILE_BYTES + 1).read_to_end(&mut buf).is_ok() {
            return Some(buf);
        }
        return None;
    }
    // Large file: hash its length + streaming SHA-256 digest.
    let mut h = Sha256::new();
    let _ = std::io::copy(&mut file, &mut h);
    let mut out = Vec::with_capacity(40);
    out.extend_from_slice(&meta.len().to_le_bytes());
    out.extend_from_slice(&h.finalize());
    Some(out)
}

/// Computes the deterministic SHA-256 cache key for a green run:
/// base commit + contents of all changed files + contents of project config files + planned commands.
pub fn compute_pass_key(
    root: &Path,
    base_commit: &str,
    changed_files: &[String],
    config_files: &[String],
    steps: &[PlannedStep],
) -> String {
    let mut h = Sha256::new();
    hash_field(&mut h, "version", &CACHE_VERSION.to_le_bytes());
    hash_field(&mut h, "os", std::env::consts::OS.as_bytes());
    hash_field(&mut h, "arch", std::env::consts::ARCH.as_bytes());
    hash_field(&mut h, "base", base_commit.as_bytes());

    for rel in changed_files {
        hash_field(&mut h, "changed", rel.as_bytes());
        match read_file_for_hash(&root.join(rel)) {
            Some(bytes) => hash_field(&mut h, "bytes", &bytes),
            None => hash_field(&mut h, "deleted", b"1"),
        }
    }

    for rel in config_files {
        hash_field(&mut h, "config", rel.as_bytes());
        match read_file_for_hash(&root.join(rel)) {
            Some(bytes) => hash_field(&mut h, "bytes", &bytes),
            None => hash_field(&mut h, "missing", b"1"),
        }
    }

    for step in steps {
        hash_field(&mut h, "step_id", step.id.as_bytes());
        hash_field(&mut h, "step_tool", step.tool.as_bytes());
        hash_field(&mut h, "step_pkg", step.package.as_bytes());
        let prog_name = step
            .program
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default();
        hash_field(&mut h, "step_prog", prog_name.as_bytes());
        for arg in &step.args {
            // Normalize external cache paths so worktrees with identical repos share the exact key.
            hash_field(&mut h, "step_arg", arg.as_bytes());
        }
    }

    format!("{:x}", h.finalize())
}
