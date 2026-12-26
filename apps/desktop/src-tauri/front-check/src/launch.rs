//! Isolated launch: copies the project from git (never `.env` or secrets),
//! clears sensitive Desk/system environment variables, reserves a free loopback port,
//! starts either the built-in static HTTP server or the project's dev server in a
//! low-priority process group, and tears down cleanly with zero orphan processes.

use crate::resources::{configure_low_priority_group, kill_process_group};
use crate::types::FrontProject;
use std::collections::VecDeque;
use std::fs;
use std::net::{Ipv4Addr, TcpListener};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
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

const SECRET_EXTENSIONS: &[&str] = &["pem", "key", "p12", "pfx", "jks", "keystore", "mobileprovision"];

const SKIP_COPY_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".front-check",
];

/// Returns `true` if `rel` looks like a secret file (`.env`, private keys, credentials).
/// Allows `.env.example` / `.env.*.example`.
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
    // Isolated HOME and TMPDIR prevent reading `~/.aws`, `~/.ssh`, `~/.npmrc`, etc.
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
/// - In a git repo: copies files from `git ls-files --cached --others --exclude-standard`
///   (so gitignored `.env` files are excluded) PLUS explicit secret denylist check.
/// - Outside git: copies project files excluding `.git`, `node_modules`, build artifacts and secrets.
/// - Symlinks `node_modules` (root and front dir) if present so dev servers start offline & fast.
pub fn prepare_isolated_copy(
    project_root: &Path,
    front_dir_rel: &str,
) -> Result<(TempDir, PathBuf), String> {
    let root = project_root
        .canonicalize()
        .map_err(|e| format!("Invalid project root {}: {e}", project_root.display()))?;
    let tmp = tempfile::Builder::new()
        .prefix("front-check-copy-")
        .tempdir()
        .map_err(|e| format!("Cannot create isolated copy directory: {e}"))?;
    let work_root = tmp.path().join("repo");
    fs::create_dir_all(&work_root).map_err(|e| format!("Cannot create work copy: {e}"))?;

    let files = collect_copy_files(&root);
    for rel in files {
        let rel_path = Path::new(&rel);
        if !is_safe_rel(rel_path) || is_secret_path(rel_path) {
            continue;
        }
        // Skip heavy unrelated subtrees in huge monorepos (e.g. Rust target / mobile / binaries).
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
        // Hardlink when on the same filesystem (near-instant, zero disk bloat), fallback to copy.
        if fs::hard_link(&src, &dst).is_err() {
            fs::copy(&src, &dst)
                .map_err(|e| format!("Failed to copy {} into isolated workspace: {e}", rel))?;
        }
    }

    // Symlink `node_modules` directories (read-only dependency tree, never secrets) so dev servers
    // boot in <1s without hitting the network or duplicating gigabytes.
    link_node_modules(&root, &work_root, front_dir_rel);

    Ok((tmp, work_root))
}

fn should_skip_heavy_subpath(rel: &str, front_dir_rel: &str) -> bool {
    if rel.contains("/src-tauri/") || rel.starts_with("src-tauri/") {
        return true;
    }
    if rel.starts_with("apps/mobile/") && front_dir_rel != "apps/mobile" {
        return true;
    }
    false
}

fn is_safe_rel(path: &Path) -> bool {
    !path.as_os_str().is_empty()
        && path
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
}

fn collect_copy_files(root: &Path) -> Vec<String> {
    let git_out = Command::new("git")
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

#[cfg(unix)]
fn symlink_dir(src: &Path, dst: &Path) {
    if src.is_dir() && !dst.exists() {
        if let Some(parent) = dst.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let _ = std::os::unix::fs::symlink(src, dst);
    }
}

#[cfg(not(unix))]
fn symlink_dir(_src: &Path, _dst: &Path) {}

fn link_node_modules(src_root: &Path, dst_root: &Path, front_dir_rel: &str) {
    symlink_dir(&src_root.join("node_modules"), &dst_root.join("node_modules"));
    if !front_dir_rel.is_empty() {
        symlink_dir(
            &src_root.join(front_dir_rel).join("node_modules"),
            &dst_root.join(front_dir_rel).join("node_modules"),
        );
    }
    // Also link `packages/*/node_modules` in monorepos if present.
    if let Ok(entries) = fs::read_dir(src_root.join("packages")) {
        for entry in entries.flatten() {
            let nm = entry.path().join("node_modules");
            if nm.is_dir()
                && let Ok(rel) = nm.strip_prefix(src_root)
            {
                symlink_dir(&nm, &dst_root.join(rel));
            }
        }
    }
}

/// Live isolated server (either external dev server child or built-in static server).
pub struct RunningServer {
    pub base_url: String,
    pub port: u16,
    pub copy_root: PathBuf,
    pub front_root: PathBuf,
    _copy_guard: TempDir,
    _env_guard: TempDir,
    child: Option<Child>,
    static_task: Option<JoinHandle<()>>,
    logs: Arc<Mutex<VecDeque<String>>>,
}

impl RunningServer {
    /// Start the discovered `project` in an isolated git copy on a free loopback port.
    pub async fn start(
        project: &FrontProject,
        timeout: Duration,
    ) -> Result<(Self, u64, u64), String> {
        let copy_start = Instant::now();
        let (copy_guard, copy_root) =
            prepare_isolated_copy(Path::new(&project.root), &project.dir)?;
        let copy_ms = copy_start.elapsed().as_millis() as u64;

        let front_root = if project.dir.is_empty() {
            copy_root.clone()
        } else {
            copy_root.join(&project.dir)
        };

        let env_guard = tempfile::Builder::new()
            .prefix("front-check-env-")
            .tempdir()
            .map_err(|e| format!("Cannot create isolated env dir: {e}"))?;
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
        let mut cmd = build_dev_command(project, &front_root, port)?;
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

        let logs = Arc::new(Mutex::new(VecDeque::<String>::with_capacity(64)));
        let detected_port = Arc::new(Mutex::new(None::<u16>));

        if let Some(stdout) = child.stdout.take() {
            spawn_log_reader(stdout, logs.clone(), detected_port.clone());
        }
        if let Some(stderr) = child.stderr.take() {
            spawn_log_reader(stderr, logs.clone(), detected_port.clone());
        }

        let mut running = Self {
            base_url: format!("http://127.0.0.1:{port}"),
            port,
            copy_root,
            front_root,
            _copy_guard: copy_guard,
            _env_guard: env_guard,
            child: Some(child),
            static_task: None,
            logs: logs.clone(),
        };

        let deadline = Instant::now() + timeout;
        loop {
            // Check if child exited early.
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

            let detected = detected_port.lock().ok().and_then(|g| *g);
            let probe_port = detected.unwrap_or(running.port);
            let ready = if detected.is_some() {
                // Once the dev server prints its localhost URL (e.g. Vite/Next Ready),
                // a successful TCP connect confirms it is listening without triggering
                // repeated cold SSR route compiles during startup polling.
                tcp_ready(probe_port).await
            } else {
                http_ready(probe_port).await
            };
            if ready {
                running.port = probe_port;
                running.base_url = format!("http://127.0.0.1:{probe_port}");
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

    /// Synchronize a changed file from the real workspace into the warm isolated copy
    /// (for incremental fast checks without restarting the dev server).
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
            // Remove existing hardlink before copying so edits never alias, and Vite's watcher
            // sees a fresh write/mtime.
            let _ = fs::remove_file(&dst);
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
        }
    }
}

impl Drop for RunningServer {
    fn drop(&mut self) {
        self.stop();
    }
}

fn build_dev_command(
    project: &FrontProject,
    front_root: &Path,
    port: u16,
) -> Result<Command, String> {
    let words = shell_words::split(&project.start)
        .map_err(|e| format!("Invalid start command `{}`: {e}", project.start))?;
    if words.is_empty() {
        return Err("Empty start command".into());
    }
    // pnpm v11 auto-runs `pnpm install` when `node_modules` is symlinked into an isolated temp copy,
    // which wastes ~60s and attempts network access. Use `npm run <script>` when `node_modules` is
    // already linked so the script runs immediately and offline.
    let (program, script_args, needs_double_dash) =
        if words[0] == "pnpm" && words.len() == 2 && front_root.join("node_modules").exists() {
            ("npm".to_string(), vec!["run".to_string(), words[1].clone()], true)
        } else {
            let is_npm = words[0] == "npm";
            (words[0].clone(), words[1..].to_vec(), is_npm)
        };

    let mut cmd = Command::new(&program);
    cmd.current_dir(front_root);
    cmd.args(&script_args);

    // Pass explicit port & loopback host for common bundlers so we never clash with user servers.
    let lower_label = project.label.to_ascii_lowercase();
    if lower_label.contains("vite") {
        if needs_double_dash {
            cmd.arg("--");
        }
        cmd.args(["--port", &port.to_string(), "--host", "127.0.0.1", "--strictPort"]);
    } else if lower_label.contains("next") {
        if needs_double_dash {
            cmd.arg("--");
        }
        cmd.args(["-p", &port.to_string(), "-H", "127.0.0.1"]);
    }
    Ok(cmd)
}

fn spawn_log_reader<R: std::io::Read + Send + 'static>(
    reader: R,
    logs: Arc<Mutex<VecDeque<String>>>,
    detected_port: Arc<Mutex<Option<u16>>>,
) {
    std::thread::spawn(move || {
        use std::io::BufRead;
        let br = std::io::BufReader::new(reader);
        for line in br.lines().map_while(Result::ok) {
            if let Some(p) = extract_local_port(&line)
                && let Ok(mut g) = detected_port.lock()
                && g.is_none()
            {
                *g = Some(p);
            }
            if let Ok(mut q) = logs.lock() {
                if q.len() >= 50 {
                    q.pop_front();
                }
                q.push_back(line);
            }
        }
    });
}

fn extract_local_port(line: &str) -> Option<u16> {
    // Strip ANSI escape codes first.
    let clean = strip_ansi(line);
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
    let lower = tail.to_ascii_lowercase();
    let hint = if lower.contains("cannot find module") || lower.contains("err_module_not_found") {
        "Brakuje zainstalowanych zależności (node_modules)."
    } else if lower.contains("eaddrinuse") || lower.contains("already in use") {
        "Port serwera jest zajęty."
    } else if lower.contains("command not found") || lower.contains("enoent") {
        "Brakuje polecenia uruchomieniowego w PATH."
    } else if lower.contains("syntaxerror") || lower.contains("failed to parse") {
        "Błąd składni w kodzie lub konfiguracji projektu."
    } else {
        "Serwer deweloperski nie wystartował poprawnie."
    };
    if tail.trim().is_empty() {
        format!("{hint} (`{cmd}`: {headline})")
    } else {
        let short_tail: Vec<&str> = tail.lines().rev().take(12).collect();
        let tail_joined: Vec<&str> = short_tail.into_iter().rev().collect();
        format!(
            "{hint} (`{cmd}`: {headline})\n--- ostatnie linie logu ---\n{}",
            tail_joined.join("\n")
        )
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
    // Drain headers.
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
        let resp = "HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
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

    #[test]
    fn secret_path_filter_blocks_env_and_keys_but_allows_example() {
        assert!(is_secret_path(Path::new(".env")));
        assert!(is_secret_path(Path::new(".env.local")));
        assert!(is_secret_path(Path::new("apps/web/.env.production")));
        assert!(is_secret_path(Path::new("certs/server.pem")));
        assert!(is_secret_path(Path::new("private.key")));
        assert!(is_secret_path(Path::new("service-account.json")));
        assert!(!is_secret_path(Path::new(".env.example")));
        assert!(!is_secret_path(Path::new("src/App.tsx")));
    }

    #[test]
    fn isolated_copy_never_includes_env_files() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("index.html"), "<h1>Safe</h1>").unwrap();
        fs::write(dir.path().join(".env"), "API_KEY=super-secret").unwrap();
        fs::write(dir.path().join(".env.local"), "TOKEN=123").unwrap();
        fs::write(dir.path().join(".env.example"), "API_KEY=").unwrap();

        let (_guard, copy_root) = prepare_isolated_copy(dir.path(), "").unwrap();
        assert!(copy_root.join("index.html").is_file());
        assert!(copy_root.join(".env.example").is_file());
        assert!(!copy_root.join(".env").exists());
        assert!(!copy_root.join(".env.local").exists());
    }

    #[test]
    fn sanitized_env_strips_desk_and_secret_vars() {
        let t = tempfile::tempdir().unwrap();
        let env = sanitized_env(t.path(), t.path(), 45678);
        assert!(env.iter().any(|(k, v)| k == "PORT" && v == "45678"));
        assert!(!env.iter().any(|(k, _)| k.contains("SECRET") || k.contains("TOKEN") || k.contains("DESK")));
    }
}
