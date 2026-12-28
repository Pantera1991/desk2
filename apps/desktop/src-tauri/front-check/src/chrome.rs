//! Headless Chromium/Chrome launcher with a fresh empty profile, software
//! rendering for zero-diff determinism, DNS isolation, and clean process-group teardown.

use crate::launch::free_port;
use crate::resources::{
    configure_low_priority_group, kill_process_group, notify_process_exited,
    notify_process_spawned,
};
use crate::sandbox::create_temp_dir;
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::time::{Duration, Instant};
use tempfile::TempDir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

#[derive(Debug, Clone)]
pub struct FoundChrome {
    pub name: &'static str,
    pub executable: PathBuf,
}

#[cfg(target_os = "macos")]
fn bundle_id(contents: &Path) -> Option<String> {
    let plist = std::fs::read_to_string(contents.join("Info.plist")).ok()?;
    let (_, id) = plist.split_once("<key>CFBundleIdentifier</key>")?;
    let (id, _) = id.trim_start().strip_prefix("<string>")?.split_once("</string>")?;
    Some(id.to_owned())
}

/// Ordinary Chrome shares its Launch Services identity with the person's
/// browser even in headless mode. Check resolved paths, including symlinks.
#[cfg(target_os = "macos")]
pub fn is_regular_chrome(executable: &Path) -> bool {
    let path = executable.canonicalize().unwrap_or_else(|_| executable.to_owned());
    path.file_name().is_some_and(|name| name == "Google Chrome")
        || path.ancestors().nth(2)
            .and_then(bundle_id)
            .is_some_and(|id| id == "com.google.Chrome")
}

/// Chrome for Testing has a different Launch Services identity.
#[cfg(target_os = "macos")]
pub fn testing_chrome() -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    [Some(PathBuf::from("/Applications")), home.map(|h| h.join("Applications"))]
        .into_iter()
        .flatten()
        .filter_map(|dir| dir.join("Google Chrome for Testing.app").canonicalize().ok())
        .find_map(|app| {
            let contents = app.join("Contents");
            let exe = contents.join("MacOS/Google Chrome for Testing");
            (bundle_id(&contents).as_deref() == Some("com.google.chrome.for.testing")
                && exe.is_file()
                && exe.canonicalize().ok()? == exe)
                .then_some(exe)
        })
}

/// Find an installed Chromium-based engine for the headless screen map.
pub fn find_chrome() -> Option<FoundChrome> {
    if let Ok(explicit) = std::env::var("FRONT_CHECK_CHROME") {
        let p = PathBuf::from(explicit);
        if p.exists() {
            let executable = resolve_executable(&p);
            #[cfg(target_os = "macos")]
            if !is_regular_chrome(&executable) {
                return Some(FoundChrome { name: "Chrome (env)", executable });
            }
            #[cfg(not(target_os = "macos"))]
            return Some(FoundChrome { name: "Chrome (env)", executable });
        }
    }

    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
        if let Some(executable) = testing_chrome() {
            return Some(FoundChrome { name: "Chrome for Testing", executable });
        }
        let candidates: &[(&str, &str)] = &[
            ("Chromium", "Chromium.app"),
            ("Brave", "Brave Browser.app"),
            ("Edge", "Microsoft Edge.app"),
        ];
        for (name, app) in candidates {
            for base in [PathBuf::from("/Applications"), home.join("Applications")] {
                let bundle = base.join(app);
                let executable = resolve_executable(&bundle);
                if executable.is_file() && !is_regular_chrome(&executable) {
                    return Some(FoundChrome { name, executable });
                }
            }
        }
    }

    #[cfg(target_os = "linux")]
    {
        let path_dirs: Vec<PathBuf> = std::env::var_os("PATH")
            .map(|p| std::env::split_paths(&p).collect())
            .unwrap_or_default();
        let bins: &[(&str, &str)] = &[
            ("Chrome", "google-chrome"),
            ("Chrome", "google-chrome-stable"),
            ("Chromium", "chromium"),
            ("Chromium", "chromium-browser"),
            ("Brave", "brave-browser"),
        ];
        for (name, bin) in bins {
            for dir in &path_dirs {
                let p = dir.join(bin);
                if p.is_file() {
                    return Some(FoundChrome {
                        name,
                        executable: p,
                    });
                }
            }
        }
    }

    #[cfg(windows)]
    {
        let mut bases = Vec::new();
        for key in ["PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"] {
            if let Ok(v) = std::env::var(key) {
                bases.push(PathBuf::from(v));
            }
        }
        let rels: &[(&str, &str)] = &[
            ("Chrome", r"Google\Chrome\Application\chrome.exe"),
            ("Chromium", r"Chromium\Application\chrome.exe"),
            ("Brave", r"BraveSoftware\Brave-Browser\Application\brave.exe"),
            ("Edge", r"Microsoft\Edge\Application\msedge.exe"),
        ];
        for (name, rel) in rels {
            for base in &bases {
                let p = base.join(rel);
                if p.is_file() {
                    return Some(FoundChrome {
                        name,
                        executable: p,
                    });
                }
            }
        }
    }

    None
}

fn resolve_executable(path: &Path) -> PathBuf {
    #[cfg(target_os = "macos")]
    {
        if path.extension().and_then(|s| s.to_str()) == Some("app") {
            let plist = path.join("Contents/Info.plist");
            let exe_name = std::fs::read_to_string(&plist)
                .ok()
                .and_then(|xml| {
                    let rest = xml.split_once("<key>CFBundleExecutable</key>")?.1;
                    let after = rest.split_once("<string>")?.1;
                    let val = after.split_once("</string>")?.0.trim();
                    (!val.is_empty() && !val.contains('/')).then(|| val.to_string())
                })
                .unwrap_or_else(|| {
                    path.file_stem()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned()
                });
            return path.join("Contents/MacOS").join(exe_name);
        }
    }
    path.to_path_buf()
}

pub struct HeadlessChrome {
    pub browser_name: &'static str,
    pub debug_port: u16,
    pub browser_ws_url: String,
    _profile_dir: TempDir,
    child: Option<Child>,
}

impl HeadlessChrome {
    /// Launch an isolated headless Chrome with an empty temporary profile,
    /// software rendering for pixel-identical screenshots, and full network lockdown via
    /// dead proxy + bypass list restricted strictly to `allowed_port` on loopback.
    pub async fn launch(allowed_port: u16) -> Result<(Self, u64), String> {
        let started = Instant::now();
        let chrome = find_chrome().ok_or_else(|| {
            "No Chrome, Chromium, Brave, or Edge browser found on this computer.".to_string()
        })?;
        let profile_dir = create_temp_dir("front-check-chrome-")?;
        let port = free_port()?;

        let mut cmd = crate::background::command(&chrome.executable);
        cmd.args(build_chrome_args(profile_dir.path(), allowed_port, port))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());

        configure_low_priority_group(&mut cmd);

        let child = cmd
            .spawn()
            .map_err(|e| format!("Failed to launch {}: {e}", chrome.name))?;
        notify_process_spawned(child.id(), "front-chrome", profile_dir.path());

        let mut instance = Self {
            browser_name: chrome.name,
            debug_port: port,
            browser_ws_url: String::new(),
            _profile_dir: profile_dir,
            child: Some(child),
        };

        let deadline = Instant::now() + Duration::from_secs(30);
        while Instant::now() < deadline {
            if let Some(ref mut ch) = instance.child
                && let Ok(Some(status)) = ch.try_wait()
            {
                return Err(format!(
                    "Headless {} exited before DevTools became ready (status: {status}).",
                    chrome.name
                ));
            }
            if let Some(ws) = query_browser_ws(port).await {
                instance.browser_ws_url = ws;
                let ms = started.elapsed().as_millis() as u64;
                return Ok((instance, ms));
            }
            tokio::time::sleep(Duration::from_millis(60)).await;
        }

        instance.stop();
        Err(format!(
            "Headless {} did not open DevTools on 127.0.0.1:{port} within 15 s.",
            chrome.name
        ))
    }

    pub fn stop(&mut self) {
        if let Some(mut ch) = self.child.take() {
            let pid = ch.id();
            kill_process_group(pid);
            let _ = ch.kill();
            let _ = ch.wait();
            notify_process_exited(pid);
        }
    }
}

impl Drop for HeadlessChrome {
    fn drop(&mut self) {
        self.stop();
    }
}

async fn query_browser_ws(port: u16) -> Option<String> {
    let mut stream = tokio::time::timeout(
        Duration::from_millis(400),
        TcpStream::connect((Ipv4Addr::LOCALHOST, port)),
    )
    .await
    .ok()?
    .ok()?;
    let req = format!(
        "GET /json/version HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(req.as_bytes()).await.ok()?;
    let mut raw = Vec::with_capacity(1024);
    let mut buf = [0u8; 2048];
    let deadline = Instant::now() + Duration::from_millis(800);
    while Instant::now() < deadline {
        match tokio::time::timeout(Duration::from_millis(250), stream.read(&mut buf)).await {
            Ok(Ok(0)) => break,
            Ok(Ok(n)) => {
                raw.extend_from_slice(&buf[..n]);
                if let Some(split) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                    let body = &raw[split + 4..];
                    if let Ok(json) = serde_json::from_slice::<serde_json::Value>(body)
                        && let Some(ws) = json.get("webSocketDebuggerUrl").and_then(|v| v.as_str())
                    {
                        let prefix = format!("ws://127.0.0.1:{port}/devtools/browser/");
                        return ws.starts_with(&prefix).then(|| ws.to_string());
                    }
                }
            }
            _ => break,
        }
    }
    let text = String::from_utf8_lossy(&raw);
    let body = text.split_once("\r\n\r\n")?.1;
    let json: serde_json::Value = serde_json::from_str(body).ok()?;
    let ws = json.get("webSocketDebuggerUrl")?.as_str()?;
    let prefix = format!("ws://127.0.0.1:{port}/devtools/browser/");
    ws.starts_with(&prefix).then(|| ws.to_string())
}

/// Build the full CLI argument list for headless Chrome, ensuring a single `--disable-features=...`
/// flag containing `MacAppCodeSignClone` (prevents Chrome on macOS from leaving orphaned app clones).
pub fn build_chrome_args(
    profile_dir: &Path,
    allowed_port: u16,
    debug_port: u16,
) -> Vec<std::ffi::OsString> {
    use std::ffi::OsString;

    let mut args: Vec<OsString> = Vec::with_capacity(32);
    let mut user_data = OsString::from("--user-data-dir=");
    user_data.push(profile_dir);
    args.push(user_data);

    for flag in [
        "--profile-directory=Default",
        "--headless=new",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-mode",
        "--disable-extensions",
        "--disable-sync",
        "--disable-background-networking",
        "--disable-default-apps",
        "--disable-component-update",
        "--disable-popup-blocking",
        "--mute-audio",
        // Software rendering: deterministic pixels across runs (zero GPU antialiasing drift).
        "--disable-gpu",
        "--disable-partial-raster",
        "--force-color-profile=srgb",
        "--disable-lcd-text",
        "--font-render-hinting=none",
        // Network lock at DNS + proxy level: blocks fetch, WebSocket, and Service Worker
        // to EVERY host and EVERY other localhost port except `allowed_port`!
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost",
        "--proxy-server=http://127.0.0.1:9",
    ] {
        args.push(OsString::from(flag));
    }

    // Merge into a single `--disable-features=` flag (Chrome honors only the last one).
    append_disable_feature(&mut args, "MacAppCodeSignClone");

    args.push(OsString::from(format!(
        "--proxy-bypass-list=<-loopback>;127.0.0.1:{allowed_port};localhost:{allowed_port}"
    )));
    args.push(OsString::from("--window-size=1280,820"));
    args.push(OsString::from("--remote-debugging-address=127.0.0.1"));
    args.push(OsString::from(format!("--remote-debugging-port={debug_port}")));

    #[cfg(target_os = "linux")]
    {
        // Containers (like Google Colab) run as root or without user namespaces.
        args.push(OsString::from("--no-sandbox"));
        args.push(OsString::from("--disable-dev-shm-usage"));
    }

    args.push(OsString::from("about:blank"));
    args
}

fn append_disable_feature(args: &mut Vec<std::ffi::OsString>, feature: &str) {
    const PREFIX: &str = "--disable-features=";
    if let Some(existing) = args
        .iter_mut()
        .find(|a| a.to_str().is_some_and(|s| s.starts_with(PREFIX)))
        && let Some(s) = existing.to_str()
    {
        let current = &s[PREFIX.len()..];
        if !current.split(',').any(|f| f == feature) {
            let merged = if current.is_empty() {
                format!("{PREFIX}{feature}")
            } else {
                format!("{PREFIX}{current},{feature}")
            };
            *existing = std::ffi::OsString::from(merged);
        }
        return;
    }
    args.push(std::ffi::OsString::from(format!("{PREFIX}{feature}")));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chrome_args_has_single_disable_features_with_mac_code_sign_clone() {
        let args = build_chrome_args(Path::new("/tmp/profile"), 4123, 9222);
        let disable_flags: Vec<String> = args
            .iter()
            .filter_map(|a| a.to_str())
            .filter(|s| s.starts_with("--disable-features="))
            .map(str::to_string)
            .collect();
        assert_eq!(
            disable_flags.len(),
            1,
            "Chrome honors only the last --disable-features flag; expected exactly 1, got {disable_flags:?}"
        );
        let features: Vec<&str> = disable_flags[0]
            .trim_start_matches("--disable-features=")
            .split(',')
            .collect();
        assert!(
            features.contains(&"MacAppCodeSignClone"),
            "expected MacAppCodeSignClone in {features:?}"
        );
    }

    #[test]
    fn append_disable_feature_merges_comma_separated_into_single_flag() {
        let mut args = vec![std::ffi::OsString::from("--disable-features=TranslateUI")];
        append_disable_feature(&mut args, "MacAppCodeSignClone");
        append_disable_feature(&mut args, "MacAppCodeSignClone");
        assert_eq!(args.len(), 1);
        assert_eq!(
            args[0].to_str().unwrap(),
            "--disable-features=TranslateUI,MacAppCodeSignClone"
        );
    }
}
