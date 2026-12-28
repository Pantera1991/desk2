//! Isolated launch:
//! - Copies the project from git using `fs::copy` (never `hard_link`, so in-place writes
//!   in the copy never touch the user's real files; copy-on-write clone on APFS).
//! - Excludes real `.env*` and secret files, seeding `.env` in the copy from
//!   `.env.agent.example` or `.env.example`.
//! - Materializes real `node_modules/` directories across the entire repo/monorepo with
//!   per-package symlinks (including `@scope/*`, `.bin`, `.pnpm`) while omitting `.vite`/`.cache`
//!   so our server never pollutes the user's dev server caches.
//! - Wraps the dev server in the platform OS sandbox (`sandbox-exec` on macOS, `bwrap` on Linux)
//!   and sanitized env allowlist.
//! - Accepts only our reserved loopback port or a port verified to be owned by our child's
//!   process group (never attaching to a foreign server printed in proxy logs).

use crate::resources::{
    configure_low_priority_group, kill_process_group, notify_process_exited,
    notify_process_spawned,
};
use crate::sandbox::{
    SandboxKind, SandboxSpec, SandboxStatus, create_temp_dir, wrap_command_in_sandbox,
};
use crate::types::FrontProject;
use std::collections::{BTreeSet, VecDeque};
use std::fs;
use std::net::{Ipv4Addr, TcpListener};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tempfile::TempDir;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::task::JoinHandle;

const SECRET_FILE_PATTERNS: &[&str] = &[
    ".env",
    ".env.",
    ".npmrc",
    ".netrc",
    ".pypirc",
    "id_rsa",
    "id_ed25519",
    "auth.json",
    "credentials",
    "service-account",
];

const SECRET_EXTENSIONS: &[&str] = &[
    "pem",
    "key",
    "p12",
    "pfx",
    "jks",
    "keystore",
    "mobileprovision",
];

const SKIP_COPY_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".front-check",
];

const NODE_MODULES_CACHE_DIRS: &[&str] = &[
    ".vite",
    ".vite-temp",
    ".cache",
    ".turbo",
    ".parcel-cache",
    ".eslintcache",
    ".rollup.cache",
    ".next",
];

/// Returns `true` if `rel` looks like a secret file (`.env`, private keys, credentials).
/// Allows `.env.example`, `.env.agent.example`, and other `*.example`/`*.sample`/`*.template`.
pub fn is_secret_path(rel: &Path) -> bool {
    let name = rel
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if name.ends_with(".example") || name.ends_with(".sample") || name.ends_with(".template") {
        return false;
    }
    if SECRET_FILE_PATTERNS
        .iter()
        .any(|pat| name == *pat || name.starts_with(pat))
    {
        return true;
    }
    if let Some(ext) = rel.extension().and_then(|s| s.to_str())
        && SECRET_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str())
    {
        return true;
    }
    false
}

/// Safe environment allowlist for child dev servers (no Desk or system secrets).
pub fn sanitized_env(isolated_home: &Path, isolated_tmp: &Path, port: u16) -> Vec<(String, String)> {
    let mut env = Vec::new();
    for key in ["PATH", "LANG", "LC_ALL", "TERM", "USER", "SYSTEMROOT", "COMSPEC"] {
        if let Ok(val) = std::env::var(key) {
            env.push((key.to_string(), val));
        }
    }
    env.push(("HOME".into(), isolated_home.to_string_lossy().into_owned()));
    env.push(("TMPDIR".into(), isolated_tmp.to_string_lossy().into_owned()));
    env.push(("PORT".into(), port.to_string()));
    env.push(("HOST".into(), "127.0.0.1".into()));
    env.push(("BROWSER".into(), "none".into()));
    env.push(("CI".into(), "1".into()));
    env.push(("NEXT_TELEMETRY_DISABLED".into(), "1".into()));
    env.push(("NO_UPDATE_NOTIFIER".into(), "1".into()));
    env.push(("COREPACK_ENABLE_DOWNLOAD_PROMPT".into(), "0".into()));
    env.push(("pnpm_config_offline".into(), "true".into()));
    env
}

/// Reserve a free IPv4 loopback port.
pub fn free_port() -> Result<u16, String> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .map_err(|e| format!("Cannot reserve a free loopback port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Cannot read reserved port: {e}"))?
        .port();
    Ok(port)
}

/// Create an isolated copy of the project in a temp directory:
/// - Uses `fs::copy` ONLY (never `hard_link`), so in-place writes in the copy never mutate
///   the original project files (on APFS `fs::copy` is a zero-cost copy-on-write clone).
/// - Excludes real `.env*` and secret files, then seeds `.env` from `.env.agent.example`
///   (preferred) or `.env.example`.
/// - Materializes real `node_modules/` directories for every package in the repo/monorepo
///   with per-package symlinks (`@scope/*`, `.bin`, `.pnpm`) and private `.vite`/`.cache`.
pub fn prepare_isolated_copy(
    project_root: &Path,
    front_dir_rel: &str,
) -> Result<(TempDir, PathBuf), String> {
    prepare_copy(project_root, front_dir_rel, false)
}

/// `clone_packages`: Turbopack of Next.js refuses packages linked from outside the project, so on
/// macOS its copy gets a copy-on-write clone of `node_modules`. Elsewhere, and when cloning
/// fails, the packages are linked.
fn prepare_copy(
    project_root: &Path,
    front_dir_rel: &str,
    clone_packages: bool,
) -> Result<(TempDir, PathBuf), String> {
    let root = project_root
        .canonicalize()
        .map_err(|e| format!("Invalid project root {}: {e}", project_root.display()))?;
    let tmp = create_temp_dir("front-check-copy-")?;
    let work_root = tmp.path().join("repo");
    fs::create_dir_all(&work_root).map_err(|e| format!("Cannot create work copy: {e}"))?;

    let files = collect_project_files(&root);
    for rel in files {
        let rel_path = Path::new(&rel);
        if !is_safe_rel(rel_path) || is_secret_path(rel_path) {
            continue;
        }
        if should_skip_heavy_subpath(&rel, front_dir_rel) {
            continue;
        }
        let src = root.join(rel_path);
        let Ok(meta) = fs::symlink_metadata(&src) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let dst = work_root.join(rel_path);
        if let Some(parent) = dst.parent() {
            let _ = fs::create_dir_all(parent);
        }
        // Always `fs::copy` (never `hard_link`) so in-place modifications never touch the original.
        fs::copy(&src, &dst)
            .map_err(|e| format!("Failed to copy {rel} into isolated workspace: {e}"))?;
    }

    // Seed `.env` from `.env.agent.example` (preferred) or `.env.example` (root and front dir).
    seed_example_env(&work_root);
    if !front_dir_rel.is_empty() {
        seed_example_env(&work_root.join(front_dir_rel));
    }

    // Materialize isolated `node_modules/` directories across root + every monorepo package.
    materialize_all_node_modules(&root, &work_root, front_dir_rel, clone_packages);

    Ok((tmp, work_root))
}

fn seed_example_env(dir: &Path) {
    if !dir.is_dir() {
        return;
    }
    let target = dir.join(".env");
    if target.exists() {
        return;
    }
    let agent_ex = dir.join(".env.agent.example");
    let plain_ex = dir.join(".env.example");
    if agent_ex.is_file() {
        let _ = fs::copy(&agent_ex, &target);
    } else if plain_ex.is_file() {
        let _ = fs::copy(&plain_ex, &target);
    }
}

pub fn should_skip_heavy_subpath(rel: &str, front_dir_rel: &str) -> bool {
    if rel.contains("/src-tauri/") || rel.starts_with("src-tauri/") {
        return true;
    }
    if rel.starts_with("apps/mobile/") && front_dir_rel != "apps/mobile" {
        return true;
    }
    false
}

pub fn is_safe_rel(path: &Path) -> bool {
    !path.as_os_str().is_empty()
        && path
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
}

/// Enumerate all non-ignored project files (git tracked + untracked non-ignored, or walk fallback).
pub fn collect_project_files(root: &Path) -> Vec<String> {
    let git_out = crate::background::command("git")
        .arg("-C")
        .arg(root)
        .args([
            "--no-optional-locks",
            "-c",
            "core.fsmonitor=false",
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
        ])
        .output();

    if let Ok(out) = git_out
        && out.status.success()
    {
        return out
            .stdout
            .split(|b| *b == 0)
            .filter_map(|s| std::str::from_utf8(s).ok())
            .filter(|s| !s.is_empty())
            .map(String::from)
            .collect();
    }

    let mut out = Vec::new();
    walk_non_git(root, root, 0, &mut out);
    out
}

fn walk_non_git(root: &Path, dir: &Path, depth: usize, out: &mut Vec<String>) {
    if depth > 8 || out.len() > 25_000 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let path = entry.path();
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_dir() {
            if !SKIP_COPY_DIRS.contains(&name.as_str()) {
                walk_non_git(root, &path, depth + 1, out);
            }
        } else if ft.is_file()
            && let Ok(rel) = path.strip_prefix(root)
        {
            out.push(rel.to_string_lossy().replace('\\', "/"));
        }
    }
}

/// Find every `node_modules` directory across the repo/monorepo (root, front_dir, and every
/// workspace package up to depth 3 outside `node_modules`) and materialize each one as a
/// real directory in `dst_root` containing symlinks to individual packages (`@scope/*`, `.bin`,
/// `.pnpm`), omitting `.vite`/`.cache`/etc. so caches stay private to the isolated copy.
fn materialize_all_node_modules(
    src_root: &Path,
    dst_root: &Path,
    front_dir_rel: &str,
    clone_packages: bool,
) {
    let mut nm_rel_dirs = BTreeSet::<PathBuf>::new();
    discover_node_modules_dirs(src_root, src_root, 0, front_dir_rel, &mut nm_rel_dirs);

    for rel_nm in nm_rel_dirs {
        let src_nm = src_root.join(&rel_nm);
        let dst_nm = dst_root.join(&rel_nm);
        if clone_packages && clone_node_modules(&src_nm, &dst_nm) {
            continue;
        }
        materialize_one_node_modules(&src_nm, &dst_nm, src_root, dst_root);
    }
}

fn discover_node_modules_dirs(
    src_root: &Path,
    dir: &Path,
    depth: usize,
    front_dir_rel: &str,
    out: &mut BTreeSet<PathBuf>,
) {
    if depth > 3 {
        return;
    }
    let nm = dir.join("node_modules");
    if nm.is_dir()
        && let Ok(rel) = nm.strip_prefix(src_root)
    {
        out.insert(rel.to_path_buf());
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || SKIP_COPY_DIRS.contains(&name.as_str()) || name == "src-tauri" {
            continue;
        }
        let p = entry.path();
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if !ft.is_dir() {
            continue;
        }
        if let Ok(rel) = p.strip_prefix(src_root) {
            let rel_s = rel.to_string_lossy().replace('\\', "/");
            if should_skip_heavy_subpath(&rel_s, front_dir_rel) {
                continue;
            }
        }
        discover_node_modules_dirs(src_root, &p, depth + 1, front_dir_rel, out);
    }
}

/// Clone a whole `node_modules` with one APFS call, without the caches of the person's own server.
#[cfg(target_os = "macos")]
fn clone_node_modules(src_nm: &Path, dst_nm: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    if dst_nm.exists() {
        return false;
    }
    if let Some(parent) = dst_nm.parent()
        && fs::create_dir_all(parent).is_err()
    {
        return false;
    }
    let (Ok(src), Ok(dst)) = (
        std::ffi::CString::new(src_nm.as_os_str().as_bytes()),
        std::ffi::CString::new(dst_nm.as_os_str().as_bytes()),
    ) else {
        return false;
    };
    // SAFETY: both are valid NUL-terminated paths that live through the call.
    if unsafe { libc::clonefile(src.as_ptr(), dst.as_ptr(), 0) } != 0 {
        // Part of a clone must not pass for a full one.
        let _ = fs::remove_dir_all(dst_nm);
        return false;
    }
    for cache in NODE_MODULES_CACHE_DIRS {
        let _ = fs::remove_dir_all(dst_nm.join(cache));
    }
    true
}

#[cfg(not(target_os = "macos"))]
fn clone_node_modules(_src_nm: &Path, _dst_nm: &Path) -> bool {
    false
}

fn materialize_one_node_modules(src_nm: &Path, dst_nm: &Path, src_root: &Path, dst_root: &Path) {
    if !src_nm.is_dir() {
        return;
    }
    if fs::create_dir_all(dst_nm).is_err() {
        return;
    }
    let Ok(entries) = fs::read_dir(src_nm) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if NODE_MODULES_CACHE_DIRS.contains(&name.as_str()) {
            // Keep bundler/tool caches private to the isolated copy!
            continue;
        }
        let src_entry = entry.path();
        let dst_entry = dst_nm.join(&name);
        let Ok(meta) = fs::symlink_metadata(&src_entry) else {
            continue;
        };
        if name.starts_with('@') && meta.is_dir() && !meta.file_type().is_symlink() {
            // Scoped package directory (`@vitejs`, `@tanstack`, `@desk2`): materialize real dir
            // and symlink every package inside it individually.
            if fs::create_dir_all(&dst_entry).is_ok()
                && let Ok(sub_entries) = fs::read_dir(&src_entry)
            {
                for sub in sub_entries.flatten() {
                    let sub_name = sub.file_name();
                    let sub_src = sub.path();
                    let sub_dst = dst_entry.join(sub_name);
                    link_package_entry(&sub_src, &sub_dst, src_root, dst_root);
                }
            }
        } else {
            link_package_entry(&src_entry, &dst_entry, src_root, dst_root);
        }
    }
}

#[cfg(unix)]
fn link_package_entry(src_entry: &Path, dst_entry: &Path, src_root: &Path, dst_root: &Path) {
    if dst_entry.exists() || fs::symlink_metadata(dst_entry).is_ok() {
        return;
    }
    // If `src_entry` is a workspace symlink pointing to a package inside `src_root` (outside
    // `node_modules`), redirect it to the corresponding copied package inside `dst_root`!
    if let Ok(meta) = fs::symlink_metadata(src_entry)
        && meta.file_type().is_symlink()
        && let Ok(canon) = src_entry.canonicalize()
        && let Ok(rel) = canon.strip_prefix(src_root)
    {
        let rel_s = rel.to_string_lossy().replace('\\', "/");
        if !rel_s.starts_with("node_modules/") && !rel_s.contains("/node_modules/") {
            let copied_target = dst_root.join(rel);
            if copied_target.exists() {
                let _ = std::os::unix::fs::symlink(&copied_target, dst_entry);
                return;
            }
        }
    }
    let _ = std::os::unix::fs::symlink(src_entry, dst_entry);
}

#[cfg(not(unix))]
fn link_package_entry(_src_entry: &Path, _dst_entry: &Path, _src_root: &Path, _dst_root: &Path) {}

/// Live isolated server (either sandboxed external dev server child or built-in static server).
pub struct RunningServer {
    pub base_url: String,
    pub port: u16,
    pub copy_root: PathBuf,
    pub front_root: PathBuf,
    pub sandbox: SandboxStatus,
    _copy_guard: TempDir,
    _env_guard: TempDir,
    child: Option<Child>,
    static_task: Option<JoinHandle<()>>,
    logs: Arc<Mutex<VecDeque<String>>>,
}

impl RunningServer {
    /// Start the discovered `project` in an isolated copy on a free loopback port,
    /// wrapped in the OS sandbox (`sandbox-exec` / `bwrap`) when available.
    pub async fn start(
        project: &FrontProject,
        timeout: Duration,
    ) -> Result<(Self, u64, u64), String> {
        let copy_start = Instant::now();
        let (copy_guard, copy_root) =
            prepare_copy(
                Path::new(&project.root),
                &project.dir,
                project.label.to_ascii_lowercase().contains("next"),
            )?;
        let copy_ms = copy_start.elapsed().as_millis() as u64;

        let front_root = if project.dir.is_empty() {
            copy_root.clone()
        } else {
            copy_root.join(&project.dir)
        };

        let env_guard = create_temp_dir("front-check-env-")?;
        let iso_home = env_guard.path().join("home");
        let iso_tmp = env_guard.path().join("tmp");
        let _ = fs::create_dir_all(&iso_home);
        let _ = fs::create_dir_all(&iso_tmp);

        let srv_start = Instant::now();
        if project.start == "builtin:static" {
            let (port, task) = start_static_server(front_root.clone()).await?;
            let server_ms = srv_start.elapsed().as_millis() as u64;
            return Ok((
                Self {
                    base_url: format!("http://127.0.0.1:{port}"),
                    port,
                    copy_root,
                    front_root,
                    sandbox: SandboxStatus {
                        kind: SandboxKind::MacosSandboxExec,
                        detail: "in-process read-only static HTTP server bound to loopback".into(),
                    },
                    _copy_guard: copy_guard,
                    _env_guard: env_guard,
                    child: None,
                    static_task: Some(task),
                    logs: Arc::new(Mutex::new(VecDeque::new())),
                },
                copy_ms,
                server_ms,
            ));
        }

        let port = free_port()?;
        let (program, args) = build_dev_program_and_args(project, &front_root, port)?;
        let is_next = project.label.to_ascii_lowercase().contains("next");
        let sb_spec = SandboxSpec {
            project_root: Path::new(&project.root),
            copy_root: &copy_root,
            env_dir: env_guard.path(),
            port,
            // Vite & other servers stay strictly locked to `localhost:<port>` only.
            // Next.js 15 `next dev` spawns a render worker over an ephemeral loopback port,
            // so it needs localhost IPC while external outbound network remains fully denied.
            allow_loopback_ipc: is_next,
        };
        let (mut cmd, sandbox) =
            wrap_command_in_sandbox(&program, &args, &front_root, &sb_spec)?;
        cmd.env_clear();
        for (k, v) in sanitized_env(&iso_home, &iso_tmp, port) {
            cmd.env(k, v);
        }
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        configure_low_priority_group(&mut cmd);

        let mut child = cmd.spawn().map_err(|e| {
            format!(
                "Cannot start frontend server `{}` in {}: {e}",
                project.start,
                front_root.display()
            )
        })?;
        let child_pid = child.id();
        notify_process_spawned(child_pid, "front-server", &copy_root);

        let logs = Arc::new(Mutex::new(VecDeque::<String>::with_capacity(64)));
        let detected_port = Arc::new(Mutex::new(None::<u16>));
        let ready_hint = Arc::new(Mutex::new(false));

        if let Some(stdout) = child.stdout.take() {
            spawn_log_reader(
                stdout,
                logs.clone(),
                detected_port.clone(),
                ready_hint.clone(),
            );
        }
        if let Some(stderr) = child.stderr.take() {
            spawn_log_reader(
                stderr,
                logs.clone(),
                detected_port.clone(),
                ready_hint.clone(),
            );
        }

        let mut running = Self {
            base_url: format!("http://127.0.0.1:{port}"),
            port,
            copy_root,
            front_root,
            sandbox,
            _copy_guard: copy_guard,
            _env_guard: env_guard,
            child: Some(child),
            static_task: None,
            logs: logs.clone(),
        };

        let deadline = Instant::now() + timeout;
        loop {
            if let Some(ref mut ch) = running.child
                && let Ok(Some(status)) = ch.try_wait()
            {
                let tail = running.log_tail();
                return Err(explain_startup_failure(
                    &project.start,
                    &format!("process exited early with status {status}"),
                    &tail,
                ));
            }

            // 1. Always prefer our own reserved port first.
            let hint = ready_hint.lock().map(|g| *g).unwrap_or(false);
            let reserved_ready = if hint {
                tcp_ready(running.port).await
            } else {
                http_ready(running.port).await
            };
            if reserved_ready {
                let server_ms = srv_start.elapsed().as_millis() as u64;
                return Ok((running, copy_ms, server_ms));
            }

            // 2. Only accept an alternative port from logs if OS socket inspection confirms
            //    it is owned by our child's process group (NEVER attach to a foreign server!).
            if let Some(cand) = detected_port.lock().ok().and_then(|g| *g)
                && cand != running.port
                && port_owned_by_group(cand, child_pid)
                && tcp_ready(cand).await
            {
                running.port = cand;
                running.base_url = format!("http://127.0.0.1:{cand}");
                let server_ms = srv_start.elapsed().as_millis() as u64;
                return Ok((running, copy_ms, server_ms));
            }

            if Instant::now() >= deadline {
                let tail = running.log_tail();
                running.stop();
                return Err(explain_startup_failure(
                    &project.start,
                    &format!("server did not respond within {} s", timeout.as_secs()),
                    &tail,
                ));
            }
            tokio::time::sleep(Duration::from_millis(120)).await;
        }
    }

    /// Returns `true` if the server is still alive (or is the in-process static server).
    pub fn alive(&mut self) -> bool {
        if let Some(ref mut ch) = self.child {
            matches!(ch.try_wait(), Ok(None))
        } else {
            self.static_task
                .as_ref()
                .is_some_and(|t| !t.is_finished())
        }
    }

    /// Synchronize a changed/deleted file from the real workspace into the warm isolated copy.
    pub fn sync_changed_file(&self, project_root: &Path, rel: &str) -> Result<(), String> {
        let rel_path = Path::new(rel);
        if !is_safe_rel(rel_path) || is_secret_path(rel_path) {
            return Ok(());
        }
        let src = project_root.join(rel_path);
        let dst = self.copy_root.join(rel_path);
        if src.is_file() {
            if let Some(parent) = dst.parent() {
                let _ = fs::create_dir_all(parent);
            }
            fs::copy(&src, &dst)
                .map_err(|e| format!("Failed to sync changed file {rel}: {e}"))?;
        } else if dst.exists() {
            let _ = fs::remove_file(&dst);
        }
        Ok(())
    }

    pub fn log_tail(&self) -> String {
        self.logs
            .lock()
            .map(|q| q.iter().cloned().collect::<Vec<_>>().join("\n"))
            .unwrap_or_default()
    }

    pub fn stop(&mut self) {
        if let Some(task) = self.static_task.take() {
            task.abort();
        }
        if let Some(mut ch) = self.child.take() {
            let pid = ch.id();
            kill_process_group(pid);
            let _ = ch.kill();
            let _ = ch.wait();
            notify_process_exited(pid);
        }
    }
}

impl Drop for RunningServer {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Build the `(program, args)` tuple for launching a dev server with explicit loopback
/// host and port flags for Vite, Next.js, SvelteKit, Astro, Nuxt, and Angular.
pub fn build_dev_program_and_args(
    project: &FrontProject,
    front_root: &Path,
    port: u16,
) -> Result<(String, Vec<String>), String> {
    let words = shell_words::split(&project.start)
        .map_err(|e| format!("Invalid start command `{}`: {e}", project.start))?;
    if words.is_empty() {
        return Err("Empty start command".into());
    }
    // pnpm v11 auto-runs `pnpm install` when `node_modules` lives in a fresh copy directory,
    // which wastes ~60s and tries network access. Use `npm run <script>` when `node_modules`
    // is already materialized so the script starts immediately and offline.
    let (program, mut args, needs_double_dash) =
        if words[0] == "pnpm" && words.len() == 2 && front_root.join("node_modules").exists() {
            (
                "npm".to_string(),
                vec!["run".to_string(), words[1].clone()],
                true,
            )
        } else {
            let is_npm = words[0] == "npm";
            (words[0].clone(), words[1..].to_vec(), is_npm)
        };

    let lower_label = project.label.to_ascii_lowercase();
    let port_s = port.to_string();
    let push_flags = |args: &mut Vec<String>, extra: &[&str]| {
        if needs_double_dash {
            args.push("--".into());
        }
        for flag in extra {
            args.push((*flag).to_string());
        }
    };

    if lower_label.contains("vite") || lower_label.contains("sveltekit") {
        push_flags(&mut args, &["--port", &port_s, "--host", "127.0.0.1", "--strictPort"]);
    } else if lower_label.contains("next") {
        push_flags(&mut args, &["-p", &port_s, "-H", "127.0.0.1"]);
    } else if lower_label.contains("astro")
        || lower_label.contains("nuxt")
        || lower_label.contains("angular")
    {
        push_flags(&mut args, &["--port", &port_s, "--host", "127.0.0.1"]);
    }

    Ok((program, args))
}

fn spawn_log_reader<R: std::io::Read + Send + 'static>(
    reader: R,
    logs: Arc<Mutex<VecDeque<String>>>,
    detected_port: Arc<Mutex<Option<u16>>>,
    ready_hint: Arc<Mutex<bool>>,
) {
    std::thread::spawn(move || {
        use std::io::BufRead;
        let br = std::io::BufReader::new(reader);
        for line in br.lines().map_while(Result::ok) {
            let clean = strip_ansi(&line);
            let lower = clean.to_ascii_lowercase();
            if lower.contains("ready in") || lower.contains("local:") || lower.contains("listening") {
                if let Ok(mut r) = ready_hint.lock() {
                    *r = true;
                }
            }
            if let Some(p) = extract_listening_port(&clean)
                && let Ok(mut g) = detected_port.lock()
                && g.is_none()
            {
                *g = Some(p);
            }
            if let Ok(mut q) = logs.lock() {
                if q.len() >= 60 {
                    q.pop_front();
                }
                q.push_back(clean);
            }
        }
    });
}

/// Extract a candidate listening port from a dev server log line, strictly rejecting
/// proxy/forwarding target lines (e.g. `proxy → http://localhost:8080`, `api -> http://127.0.0.1:4000`).
pub fn extract_listening_port(line: &str) -> Option<u16> {
    let clean = strip_ansi(line);
    let lower = clean.to_ascii_lowercase();
    if lower.contains("proxy")
        || lower.contains("->")
        || lower.contains('→')
        || lower.contains("forward")
        || lower.contains("upstream")
        || lower.contains("backend")
    {
        return None;
    }
    for prefix in ["http://127.0.0.1:", "http://localhost:"] {
        if let Some(pos) = clean.find(prefix) {
            let rest = &clean[pos + prefix.len()..];
            let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            if let Ok(p) = digits.parse::<u16>()
                && p > 0
            {
                return Some(p);
            }
        }
    }
    None
}

/// Verify via OS socket inspection (`lsof`) that `port` is bound by a process in `pgid`'s
/// process group, ensuring we never attach to a foreign server running on the machine.
#[cfg(unix)]
pub fn port_owned_by_group(port: u16, pgid: u32) -> bool {
    let Ok(out) = crate::background::command("lsof")
        .args([
            "-nP",
            &format!("-iTCP:{port}"),
            "-sTCP:LISTEN",
            "-F",
            "pg",
        ])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
    else {
        return false;
    };
    if !out.status.success() {
        return false;
    }
    let want_g = format!("g{pgid}");
    let want_p = format!("p{pgid}");
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .any(|line| line == want_g || line == want_p)
}

#[cfg(not(unix))]
pub fn port_owned_by_group(_port: u16, _pgid: u32) -> bool {
    false
}

fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' && chars.peek() == Some(&'[') {
            chars.next();
            for nc in chars.by_ref() {
                if nc.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

async fn tcp_ready(port: u16) -> bool {
    matches!(
        tokio::time::timeout(
            Duration::from_millis(300),
            TcpStream::connect((Ipv4Addr::LOCALHOST, port)),
        )
        .await,
        Ok(Ok(_))
    )
}

async fn http_ready(port: u16) -> bool {
    let Ok(Ok(mut stream)) = tokio::time::timeout(
        Duration::from_millis(400),
        TcpStream::connect((Ipv4Addr::LOCALHOST, port)),
    )
    .await
    else {
        return false;
    };
    let req = format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    if stream.write_all(req.as_bytes()).await.is_err() {
        return false;
    }
    let mut buf = [0u8; 64];
    match tokio::time::timeout(Duration::from_millis(800), stream.read(&mut buf)).await {
        Ok(Ok(n)) if n >= 12 => buf.starts_with(b"HTTP/1."),
        _ => false,
    }
}

fn explain_startup_failure(cmd: &str, headline: &str, tail: &str) -> String {
    if tail.trim().is_empty() {
        format!("{cmd}: {headline}")
    } else {
        let short_tail: Vec<&str> = tail.lines().rev().take(16).collect();
        let tail_joined: Vec<&str> = short_tail.into_iter().rev().collect();
        format!("{cmd}: {headline}\n{}", tail_joined.join("\n"))
    }
}

/// Classify a startup error string into structured failure reason hints (packages/command/code/timeout).
pub fn classify_startup_error(err: &str) -> &'static str {
    let lower = err.to_ascii_lowercase();
    // A refusal by the sandbox: the stack of npm names node_modules, but no package is missing.
    if lower.contains("eperm") || lower.contains("operation not permitted") {
        "lost"
    } else if lower.contains("cannot find module")
        || lower.contains("cannot find package")
        || lower.contains("err_module_not_found")
        || lower.contains("node_modules missing")
    {
        "packages"
    } else if lower.contains("syntaxerror")
        || lower.contains("failed to parse")
        || lower.contains("failed to compile")
        || lower.contains("build failed")
    {
        "code"
    } else if lower.contains("command not found")
        || lower.contains("missing script:")
        || ((lower.starts_with("cannot start frontend server") || lower.contains("sandbox-exec: execvp"))
            && (lower.contains("no such file or directory") || lower.contains("enoent")))
    {
        "command"
    } else if lower.contains("did not respond within") || lower.contains("timed out") {
        "timeout"
    } else {
        "lost"
    }
}

/// Minimal async static HTTP server for plain HTML frontends (zero external crates).
async fn start_static_server(root: PathBuf) -> Result<(u16, JoinHandle<()>), String> {
    let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .map_err(|e| format!("Cannot start static server: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Cannot read static server port: {e}"))?
        .port();

    let handle = tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                break;
            };
            let root = root.clone();
            tokio::spawn(async move {
                let _ = handle_static_conn(stream, &root).await;
            });
        }
    });
    Ok((port, handle))
}

async fn handle_static_conn(mut stream: TcpStream, root: &Path) -> std::io::Result<()> {
    let mut reader = BufReader::new(&mut stream);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line).await? == 0 {
        return Ok(());
    }
    let mut line = String::new();
    loop {
        line.clear();
        let n = reader.read_line(&mut line).await?;
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
    }
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("GET");
    let raw_path = parts.next().unwrap_or("/");
    if method != "GET" && method != "HEAD" {
        let resp =
            "HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        stream.write_all(resp.as_bytes()).await?;
        return Ok(());
    }
    let path_only = raw_path.split('?').next().unwrap_or("/");
    let rel = path_only.trim_start_matches('/');
    let rel = if rel.is_empty() { "index.html" } else { rel };
    let candidate = Path::new(rel);

    let file_path = if is_safe_rel(candidate) {
        let p = root.join(candidate);
        if p.is_file() {
            Some(p)
        } else if p.is_dir() && p.join("index.html").is_file() {
            Some(p.join("index.html"))
        } else {
            None
        }
    } else {
        None
    };

    if let Some(path) = file_path {
        let body = fs::read(&path).unwrap_or_default();
        let mime = guess_mime(&path);
        let header = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
            body.len()
        );
        stream.write_all(header.as_bytes()).await?;
        if method == "GET" {
            stream.write_all(&body).await?;
        }
    } else {
        let body = b"Not Found";
        let header = format!(
            "HTTP/1.1 404 Not Found\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        );
        stream.write_all(header.as_bytes()).await?;
        if method == "GET" {
            stream.write_all(body).await?;
        }
    }
    Ok(())
}

fn guess_mime(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "map" => "application/json; charset=utf-8",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{FrontDataMode, FrontSize};

    #[test]
    fn secret_path_filter_blocks_env_and_keys_but_allows_example() {
        assert!(is_secret_path(Path::new(".env")));
        assert!(is_secret_path(Path::new(".env.local")));
        assert!(is_secret_path(Path::new("apps/web/.env.production")));
        assert!(is_secret_path(Path::new("certs/server.pem")));
        assert!(is_secret_path(Path::new("private.key")));
        assert!(is_secret_path(Path::new("service-account.json")));
        assert!(!is_secret_path(Path::new(".env.example")));
        assert!(!is_secret_path(Path::new(".env.agent.example")));
        assert!(!is_secret_path(Path::new("src/App.tsx")));
    }

    #[test]
    fn in_place_overwrite_in_copy_never_modifies_original() {
        let dir = create_temp_dir("test-copy-cow-").unwrap();
        let orig_tsconfig = dir.path().join("tsconfig.json");
        fs::write(&orig_tsconfig, r#"{"compilerOptions":{"strict":true}}"#).unwrap();

        let (_guard, copy_root) = prepare_isolated_copy(dir.path(), "").unwrap();
        let copy_tsconfig = copy_root.join("tsconfig.json");
        assert!(copy_tsconfig.is_file());

        // Simulate `next dev` overwriting tsconfig.json in-place inside the isolated copy.
        let mut f = fs::OpenOptions::new()
            .write(true)
            .truncate(true)
            .open(&copy_tsconfig)
            .unwrap();
        use std::io::Write;
        f.write_all(b"{\"mutated\":true}").unwrap();
        drop(f);

        assert_eq!(
            fs::read_to_string(&orig_tsconfig).unwrap(),
            r#"{"compilerOptions":{"strict":true}}"#,
            "in-place overwrite in isolated copy MUST NOT mutate original file"
        );
    }

    #[test]
    fn node_modules_materializes_isolated_dir_without_sharing_caches() {
        let dir = create_temp_dir("test-nm-iso-").unwrap();
        // Root node_modules with regular package, @scope package, .bin, .pnpm, and .vite cache.
        fs::create_dir_all(dir.path().join("node_modules/react")).unwrap();
        fs::create_dir_all(dir.path().join("node_modules/@vitejs/plugin-react")).unwrap();
        fs::create_dir_all(dir.path().join("node_modules/.bin")).unwrap();
        fs::create_dir_all(dir.path().join("node_modules/.pnpm")).unwrap();
        fs::create_dir_all(dir.path().join("node_modules/.vite")).unwrap();
        fs::write(dir.path().join("node_modules/.vite/orig.json"), "human-cache").unwrap();
        fs::write(dir.path().join("node_modules/react/index.js"), "export {}").unwrap();

        // Monorepo app node_modules under apps/web/node_modules with .cache.
        fs::create_dir_all(dir.path().join("apps/web/node_modules/vue")).unwrap();
        fs::create_dir_all(dir.path().join("apps/web/node_modules/.cache")).unwrap();
        fs::write(dir.path().join("apps/web/node_modules/.cache/keep.txt"), "orig").unwrap();
        fs::write(dir.path().join("apps/web/index.html"), "<h1>App</h1>").unwrap();

        let (_guard, copy_root) = prepare_isolated_copy(dir.path(), "apps/web").unwrap();

        // Both node_modules dirs must be real directories, NOT symlinks to original node_modules!
        let copy_root_nm = copy_root.join("node_modules");
        let copy_app_nm = copy_root.join("apps/web/node_modules");
        assert!(!fs::symlink_metadata(&copy_root_nm).unwrap().file_type().is_symlink());
        assert!(!fs::symlink_metadata(&copy_app_nm).unwrap().file_type().is_symlink());

        // Individual packages, @scope packages, .bin, .pnpm are linked; .vite & .cache are NOT!
        assert!(copy_root_nm.join("react/index.js").is_file());
        assert!(copy_root_nm.join("@vitejs/plugin-react").is_dir());
        assert!(copy_root_nm.join(".bin").is_dir());
        assert!(copy_root_nm.join(".pnpm").is_dir());
        assert!(!copy_root_nm.join(".vite").exists());
        assert!(copy_app_nm.join("vue").is_dir());
        assert!(!copy_app_nm.join(".cache").exists());

        // Writing new cache files in copy does not alter original .vite/.cache!
        fs::create_dir_all(copy_root_nm.join(".vite")).unwrap();
        fs::write(copy_root_nm.join(".vite/orig.json"), "engine-cache").unwrap();
        assert_eq!(
            fs::read_to_string(dir.path().join("node_modules/.vite/orig.json")).unwrap(),
            "human-cache"
        );
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn packages_of_next_stand_inside_the_copy_and_the_originals_stay() {
        let dir = create_temp_dir("test-copy-clone-").unwrap();
        let store = dir.path().join("node_modules/.pnpm/next@1/node_modules/next");
        fs::create_dir_all(&store).unwrap();
        fs::write(store.join("package.json"), "original").unwrap();
        fs::create_dir_all(dir.path().join("node_modules/.cache")).unwrap();
        std::os::unix::fs::symlink(
            ".pnpm/next@1/node_modules/next",
            dir.path().join("node_modules/next"),
        )
        .unwrap();
        fs::write(dir.path().join("package.json"), "{}").unwrap();

        let (_guard, copy) = prepare_copy(dir.path(), "", true).unwrap();
        let package = copy.join("node_modules/next/package.json");
        assert!(package.canonicalize().unwrap().starts_with(copy.canonicalize().unwrap()));
        assert!(!copy.join("node_modules/.cache").exists());
        fs::write(&package, "changed").unwrap();
        assert_eq!(fs::read_to_string(store.join("package.json")).unwrap(), "original");
    }

    #[test]
    fn isolated_copy_seeds_env_from_agent_example_then_example_never_real_env() {
        let dir = create_temp_dir("test-env-seed-").unwrap();
        fs::write(dir.path().join("index.html"), "<h1>Safe</h1>").unwrap();
        fs::write(dir.path().join(".env"), "API_KEY=real-secret").unwrap();
        fs::write(dir.path().join(".env.local"), "TOKEN=real-token").unwrap();
        fs::write(dir.path().join(".env.example"), "API_KEY=example-val\n").unwrap();
        fs::write(dir.path().join(".env.agent.example"), "API_KEY=agent-val\n").unwrap();

        let (_guard, copy_root) = prepare_isolated_copy(dir.path(), "").unwrap();
        assert!(!copy_root.join(".env.local").exists());
        assert_eq!(
            fs::read_to_string(copy_root.join(".env")).unwrap(),
            "API_KEY=agent-val\n"
        );

        // When .env.agent.example is absent, falls back to .env.example.
        fs::remove_file(dir.path().join(".env.agent.example")).unwrap();
        let (_guard2, copy_root2) = prepare_isolated_copy(dir.path(), "").unwrap();
        assert_eq!(
            fs::read_to_string(copy_root2.join(".env")).unwrap(),
            "API_KEY=example-val\n"
        );
    }

    #[test]
    fn sanitized_env_strips_desk_and_secret_vars() {
        let t = create_temp_dir("test-san-env-").unwrap();
        let env = sanitized_env(t.path(), t.path(), 45678);
        assert!(env.iter().any(|(k, v)| k == "PORT" && v == "45678"));
        assert!(!env
            .iter()
            .any(|(k, _)| k.contains("SECRET") || k.contains("TOKEN") || k.contains("DESK")));
    }

    #[test]
    fn extract_listening_port_ignores_proxy_targets() {
        assert_eq!(
            extract_listening_port("proxy → http://localhost:8080"),
            None
        );
        assert_eq!(
            extract_listening_port("API proxy -> http://127.0.0.1:4000/api"),
            None
        );
        assert_eq!(
            extract_listening_port("Forwarding /api to http://localhost:3001"),
            None
        );
        assert_eq!(
            extract_listening_port("  ➜  Local:   http://127.0.0.1:5173/"),
            Some(5173)
        );
    }

    #[test]
    fn build_dev_program_sets_port_flags_for_all_supported_frameworks() {
        let t = create_temp_dir("test-flags-").unwrap();
        let mk = |label: &str, start: &str| FrontProject {
            root: t.path().to_string_lossy().into(),
            dir: "".into(),
            label: label.into(),
            start: start.into(),
            screens: 1,
            sizes: vec![FrontSize::Desktop],
            themes: vec!["light".into()],
            languages: vec!["en".into()],
            data_modes: FrontDataMode::all(),
            allowed: true,
        };
        for (label, expected_flag) in [
            ("React + Vite", "--strictPort"),
            ("Next.js", "-p"),
            ("SvelteKit", "--strictPort"),
            ("Astro", "--port"),
            ("Nuxt", "--port"),
            ("Angular", "--port"),
        ] {
            let (_prog, args) = build_dev_program_and_args(&mk(label, "npm run dev"), t.path(), 43210).unwrap();
            assert!(
                args.iter().any(|a| a == expected_flag),
                "{label} missing {expected_flag}: {args:?}"
            );
            assert!(args.iter().any(|a| a == "43210"));
            assert!(args.iter().any(|a| a == "127.0.0.1"));
        }
    }
}
