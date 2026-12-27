//! Private storage, APFS/same-volume copy placement, screenshot validation,
//! disk-space budgets (2 GB LRU cache, 5 GB minimum free for map), worktree map
//! inheritance, and cleanup for `src/front/`.
//!
//! Every directory is created with mode `0700` and every file with mode `0600` on Unix.
//! Desk never writes any front-check files inside the user's project directory.

use base64::{Engine as _, engine::general_purpose::STANDARD};
use front_check::{FrontMap, FrontProblemStatus, FrontShot, FrontText};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Component, Path, PathBuf};

/// Default total screenshot + map disk budget across all projects (2 GiB).
pub const DEFAULT_DISK_BUDGET_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// Minimum free space required on the target disk before starting a new map (5 GiB).
pub const MIN_FREE_BYTES_FOR_MAP: u64 = 5 * 1024 * 1024 * 1024;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WorkspaceMeta {
    pub cwd: String,
    pub repo_root: String,
    pub dir: String,
    pub last_viewed_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_auto_fix: Option<super::FrontAutoFixSummary>,
    /// Problem IDs that were already open before the latest `changed` run.
    #[serde(default)]
    pub preexisting_open_ids: Vec<String>,
}

/// Ensure a directory exists with owner-only `0700` permissions on Unix.
pub fn ensure_private_dir(path: &Path) -> Result<(), String> {
    fs::create_dir_all(path)
        .map_err(|e| format!("Cannot create {}: {e}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

/// Write `bytes` atomically to `path` with owner-only `0600` permissions on Unix.
pub fn write_atomic_private(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        ensure_private_dir(parent)?;
    }
    crate::accounts::write_atomic(path, bytes)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

pub fn front_root(support_dir: &Path) -> PathBuf {
    support_dir.join("front")
}

pub fn workspaces_dir(support_dir: &Path) -> PathBuf {
    front_root(support_dir).join("workspaces")
}

pub fn mocks_dir(support_dir: &Path) -> PathBuf {
    front_root(support_dir).join("mocks")
}

pub fn default_copies_dir(support_dir: &Path) -> PathBuf {
    front_root(support_dir).join("copies")
}

pub fn canonical_path(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

pub fn canonical_key(path: &Path) -> String {
    canonical_path(path).to_string_lossy().into_owned()
}

/// Stable directory key for one `(cwd, front_dir)` pair.
pub fn workspace_key(cwd: &Path, front_dir: &str) -> String {
    let mut h = Sha256::new();
    h.update(canonical_key(cwd).as_bytes());
    h.update(b"\0");
    h.update(front_dir.trim_matches('/').as_bytes());
    let hex = format!("{:x}", h.finalize());
    hex[..24].to_string()
}

/// Stable filename key for one `(repo_root, front_dir)` pair (shared across worktrees for mocks).
pub fn repo_front_key(repo_root: &Path, front_dir: &str) -> String {
    let mut h = Sha256::new();
    h.update(canonical_key(repo_root).as_bytes());
    h.update(b"\0");
    h.update(front_dir.trim_matches('/').as_bytes());
    let hex = format!("{:x}", h.finalize());
    hex[..24].to_string()
}

pub fn workspace_dir(support_dir: &Path, cwd: &Path, front_dir: &str) -> PathBuf {
    workspaces_dir(support_dir).join(workspace_key(cwd, front_dir))
}

pub fn map_path(support_dir: &Path, cwd: &Path, front_dir: &str) -> PathBuf {
    workspace_dir(support_dir, cwd, front_dir).join("map.json")
}

pub fn meta_path(support_dir: &Path, cwd: &Path, front_dir: &str) -> PathBuf {
    workspace_dir(support_dir, cwd, front_dir).join("meta.json")
}

pub fn shots_dir(support_dir: &Path, cwd: &Path, front_dir: &str) -> PathBuf {
    workspace_dir(support_dir, cwd, front_dir).join("shots")
}

pub fn mock_config_path(support_dir: &Path, repo_root: &Path, front_dir: &str) -> PathBuf {
    mocks_dir(support_dir).join(format!("{}.json", repo_front_key(repo_root, front_dir)))
}

/// Load a validated mock config from Desk's private mocks folder, returning `None` if absent or invalid.
pub fn load_validated_mock_path(
    support_dir: &Path,
    repo_root: &Path,
    front_dir: &str,
) -> Option<PathBuf> {
    let p = mock_config_path(support_dir, repo_root, front_dir);
    if !p.is_file() {
        return None;
    }
    front_check::FrontConfig::load(repo_root, Some(&p)).ok().map(|_| p)
}

/// Choose where to place isolated project copies so they live on the SAME volume as `cwd`
/// (zero-cost APFS copy-on-write clones on macOS), using `worktree_disk`, and NEVER inside
/// the user's project directory.
pub fn copy_base_dir_for(support_dir: &Path, cwd: &Path) -> PathBuf {
    let cwd_canon = canonical_path(cwd);
    // 1. If `cwd` sits on an external disk managed by `worktree_disk`, keep copies in a
    //    private top-level Desk folder on that same disk mount.
    if let Some(disks) = crate::worktree_disk::current() {
        if let Some(known) = disks.holding(&cwd_canon) {
            let candidate = known.mount.join(".desk-front-copies");
            if ensure_private_dir(&candidate).is_ok() {
                return candidate;
            }
        }
        if let Some(Ok(mount)) = crate::worktree_disk::chosen_mount()
            && cwd_canon.starts_with(&mount)
        {
            let candidate = mount.join(".desk-front-copies");
            if ensure_private_dir(&candidate).is_ok() {
                return candidate;
            }
        }
    }

    // 2. If `cwd` is on the same volume as `support_dir`, use `<support_dir>/front/copies`.
    let default = default_copies_dir(support_dir);
    let _ = ensure_private_dir(&default);
    if same_volume(&cwd_canon, &default) {
        return default;
    }

    // 3. Otherwise, if `cwd` is on the same volume as `std::env::temp_dir()`, use a private
    //    Desk folder there so APFS cloning still stays zero-cost.
    let sys_tmp = std::env::temp_dir();
    if same_volume(&cwd_canon, &sys_tmp) {
        let candidate = sys_tmp.join("desk-front-copies");
        if ensure_private_dir(&candidate).is_ok() {
            return candidate;
        }
    }

    // 4. Fallback: `<support_dir>/front/copies`.
    default
}

#[cfg(unix)]
fn same_volume(a: &Path, b: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    let Ok(ma) = fs::metadata(a) else {
        return false;
    };
    let Ok(mb) = fs::metadata(b) else {
        return false;
    };
    ma.dev() == mb.dev()
}

#[cfg(windows)]
fn same_volume(a: &Path, b: &Path) -> bool {
    let pa = a.components().next();
    let pb = b.components().next();
    pa.is_some() && pa == pb
}

#[cfg(not(any(unix, windows)))]
fn same_volume(_a: &Path, _b: &Path) -> bool {
    true
}

/// Strictly validate a screenshot filename to prevent directory traversal (`../`, slashes, null bytes).
pub fn validate_shot_name(name: &str) -> Result<&str, String> {
    if name.is_empty() || name.len() > 200 {
        return Err("Invalid screenshot name".into());
    }
    if name.contains('\0')
        || name.contains('/')
        || name.contains('\\')
        || name.contains("..")
        || name.starts_with('.')
    {
        return Err("Invalid screenshot name".into());
    }
    let mut comps = Path::new(name).components();
    match (comps.next(), comps.next()) {
        (Some(Component::Normal(_)), None) => {}
        _ => return Err("Invalid screenshot name".into()),
    }
    if !name
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return Err("Invalid screenshot name".into());
    }
    let lower = name.to_ascii_lowercase();
    if !(lower.ends_with(".webp")
        || lower.ends_with(".png")
        || lower.ends_with(".jpg")
        || lower.ends_with(".jpeg"))
    {
        return Err("Unsupported screenshot extension".into());
    }
    Ok(name)
}

/// Resolve a validated screenshot path strictly inside `shots_root` (blocking symlink escapes).
pub fn resolve_shot_path(shots_root: &Path, name: &str, thumb: bool) -> Result<PathBuf, String> {
    let valid = validate_shot_name(name)?;
    let root_canon = fs::canonicalize(shots_root).map_err(|_| "Screenshot not found".to_string())?;
    let mut candidates = Vec::with_capacity(2);
    if thumb {
        let t = front_check::snapshot::thumb_name_for(valid);
        if validate_shot_name(&t).is_ok() {
            candidates.push(t);
        }
    }
    candidates.push(valid.to_string());

    for cand in candidates {
        let p = shots_root.join(&cand);
        let Ok(canon) = fs::canonicalize(&p) else {
            continue;
        };
        if !canon.starts_with(&root_canon) {
            return Err("Invalid screenshot path".into());
        }
        if canon.is_file() {
            return Ok(canon);
        }
    }
    Err("Screenshot not found".into())
}

/// Read a validated screenshot as a `data:<mime>;base64,...` data URL.
pub fn read_shot_data_url(shots_root: &Path, name: &str, thumb: bool) -> Result<String, String> {
    let path = resolve_shot_path(shots_root, name, thumb)?;
    let bytes = fs::read(&path).map_err(|_| "Cannot read screenshot".to_string())?;
    let mime = detect_image_mime(&bytes).ok_or("Unsupported image format")?;
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(&bytes)))
}

fn detect_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else {
        None
    }
}

/// Save a `FrontMap` atomically with `0600` permissions.
pub fn save_map_atomic(path: &Path, map: &FrontMap) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(map)
        .map_err(|e| format!("Cannot serialize FrontMap: {e}"))?;
    write_atomic_private(path, &bytes)
}

/// Load a `FrontMap` if present.
pub fn load_map(path: &Path) -> Option<FrontMap> {
    let bytes = fs::read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub fn load_meta(path: &Path) -> Option<WorkspaceMeta> {
    let bytes = fs::read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub fn save_meta_atomic(path: &Path, meta: &WorkspaceMeta) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(meta)
        .map_err(|e| format!("Cannot serialize WorkspaceMeta: {e}"))?;
    write_atomic_private(path, &bytes)
}

/// Record that `cwd` was just viewed so LRU disk eviction keeps recently viewed projects.
pub fn touch_viewed(
    support_dir: &Path,
    cwd: &Path,
    repo_root: &Path,
    front_dir: &str,
    now_ms: u64,
) {
    let p = meta_path(support_dir, cwd, front_dir);
    let mut meta = load_meta(&p).unwrap_or_else(|| WorkspaceMeta {
        cwd: canonical_key(cwd),
        repo_root: canonical_key(repo_root),
        dir: front_dir.to_string(),
        last_viewed_at: now_ms,
        last_auto_fix: None,
        preexisting_open_ids: Vec::new(),
    });
    meta.cwd = canonical_key(cwd);
    meta.repo_root = canonical_key(repo_root);
    meta.dir = front_dir.to_string();
    meta.last_viewed_at = now_ms;
    let _ = save_meta_atomic(&p, &meta);
}

/// Compute a plain-language low-disk warning if `free_bytes < MIN_FREE_BYTES_FOR_MAP`.
pub fn low_disk_warning(free_bytes: u64) -> Option<FrontText> {
    if free_bytes >= MIN_FREE_BYTES_FOR_MAP {
        return None;
    }
    let free_gb = (free_bytes as f64) / (1024.0 * 1024.0 * 1024.0);
    Some(FrontText {
        pl: format!(
            "Na dysku zostało mało wolnego miejsca ({free_gb:.1} GB, wymagane co najmniej 5 GB). Zwolnij miejsce przed pierwszym mapowaniem projektu."
        ),
        en: format!(
            "Low free disk space ({free_gb:.1} GB free, at least 5 GB required). Free up disk space before mapping this project."
        ),
    })
}

/// Calculate total bytes used recursively under `dir`.
pub fn dir_size_bytes(dir: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    let mut total = 0u64;
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_dir() {
            total = total.saturating_add(dir_size_bytes(&entry.path()));
        } else if ft.is_file()
            && let Ok(m) = entry.metadata()
        {
            total = total.saturating_add(m.len());
        }
    }
    total
}

/// Prune unreferenced screenshots inside a workspace's `shots/` folder, keeping ONLY the
/// current `shot` and previous `before` (and their `.thumb.webp` pairs) referenced by `map`.
pub fn prune_workspace_shots(shots_root: &Path, map: &FrontMap) -> usize {
    let mut keep = BTreeSet::<String>::new();
    let mut keep_shot = |s: &FrontShot| {
        keep.insert(s.name.clone());
        keep.insert(front_check::snapshot::thumb_name_for(&s.name));
    };
    for view in map.views.values() {
        if let Some(ref s) = view.shot {
            keep_shot(s);
        }
        if let Some(ref b) = view.before {
            keep_shot(b);
        }
    }
    let Ok(entries) = fs::read_dir(shots_root) else {
        return 0;
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        let fname = entry.file_name().to_string_lossy().to_string();
        if !keep.contains(&fname) && fs::remove_file(entry.path()).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// Enforce the global disk budget (default 2 GiB) across all front workspaces by evicting
/// shots from the least-recently-viewed projects first (never touching `protected_key`).
/// Returns the list of evicted workspace keys.
pub fn enforce_disk_budget(
    support_dir: &Path,
    budget_bytes: u64,
    protected_key: Option<&str>,
) -> Vec<String> {
    let ws_root = workspaces_dir(support_dir);
    let Ok(entries) = fs::read_dir(&ws_root) else {
        return Vec::new();
    };

    struct WsEntry {
        key: String,
        path: PathBuf,
        last_viewed: u64,
    }

    let mut list = Vec::<WsEntry>::new();
    let mut total = 0u64;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let key = entry.file_name().to_string_lossy().to_string();
        let bytes = dir_size_bytes(&path);
        total = total.saturating_add(bytes);
        let last_viewed = load_meta(&path.join("meta.json"))
            .map(|m| m.last_viewed_at)
            .unwrap_or(0);
        list.push(WsEntry {
            key,
            path,
            last_viewed,
        });
    }

    if total <= budget_bytes {
        return Vec::new();
    }

    // Oldest viewed first.
    list.sort_by_key(|e| (e.last_viewed, e.key.clone()));

    let mut evicted = Vec::new();
    for item in list {
        if total <= budget_bytes {
            break;
        }
        if protected_key.is_some_and(|p| p == item.key) {
            continue;
        }
        let shots = item.path.join("shots");
        let shots_bytes = dir_size_bytes(&shots);
        if shots.exists() && fs::remove_dir_all(&shots).is_ok() {
            total = total.saturating_sub(shots_bytes);
        }
        // If still over budget, remove the whole cold workspace directory.
        if total > budget_bytes {
            let rem = dir_size_bytes(&item.path);
            if fs::remove_dir_all(&item.path).is_ok() {
                total = total.saturating_sub(rem);
            }
        }
        evicted.push(item.key);
    }
    evicted
}

/// Find the newest known `FrontMap` from another worktree of the same repository (`repo_root`)
/// and `front_dir`, so a newly created worktree inherits the known state graph and checks only
/// what differs from it (Point 12).
pub fn inherit_repo_map(
    support_dir: &Path,
    repo_root: &Path,
    target_cwd: &Path,
    front_dir: &str,
) -> Option<FrontMap> {
    let repo_key = canonical_key(repo_root);
    let target_key = canonical_key(target_cwd);
    let ws_root = workspaces_dir(support_dir);
    let entries = fs::read_dir(&ws_root).ok()?;

    let mut best: Option<(u64, FrontMap)> = None;
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let Some(meta) = load_meta(&dir.join("meta.json")) else {
            continue;
        };
        if meta.repo_root != repo_key || meta.dir != front_dir || meta.cwd == target_key {
            continue;
        }
        let Some(map) = load_map(&dir.join("map.json")) else {
            continue;
        };
        if map.states.is_empty() {
            continue;
        }
        if best.as_ref().is_none_or(|(ts, _)| map.mapped_at > *ts) {
            best = Some((map.mapped_at, map));
        }
    }

    let (_, mut inherited) = best?;
    // Retarget to the new worktree while keeping stable state IDs, relative files, and API shapes.
    // Results (shots, views, problems, last_run) stay independent per worktree folder.
    inherited.project.root = target_key;
    inherited.last_run = None;
    inherited.views.clear();
    inherited.problems.clear();
    inherited.review.clear();
    inherited.baselines.clear();
    inherited.pending_frontier.clear();
    Some(inherited)
}

/// Remove all cached front data (map, meta, shots) and any lingering copies for a deleted worktree.
pub fn cleanup_worktree(support_dir: &Path, worktree_cwd: &Path) -> usize {
    let target_canon = canonical_key(worktree_cwd);
    let target_raw = worktree_cwd.to_string_lossy().into_owned();
    let ws_root = workspaces_dir(support_dir);
    let mut removed = 0;

    if let Ok(entries) = fs::read_dir(&ws_root) {
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.is_dir() {
                continue;
            }
            let matches = load_meta(&dir.join("meta.json")).is_some_and(|m| {
                m.cwd == target_canon || m.cwd == target_raw
            });
            if matches && fs::remove_dir_all(&dir).is_ok() {
                removed += 1;
            }
        }
    }

    // Also remove any lingering copies recorded for this worktree in pids.json.
    super::process::cleanup_copies_for_cwd(support_dir, &target_canon);
    removed
}

/// Collect open problem IDs (excluding `Fixed` and `Kept`) from a `FrontMap`.
pub fn open_problem_ids(map: &FrontMap) -> Vec<String> {
    map.problems
        .values()
        .filter(|p| !matches!(p.status, FrontProblemStatus::Fixed | FrontProblemStatus::Kept))
        .map(|p| p.id.clone())
        .collect()
}
