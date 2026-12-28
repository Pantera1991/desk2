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

/// Keep the selected engine for existing profiles and explicit preferences.
/// For other sessions, prefer a separate app identity and an idle alternative.
pub fn select_macos_engine<T>(
    preferred: Option<T>,
    testing: Option<T>,
    alternatives: impl IntoIterator<Item = (T, bool)>,
    chrome: Option<T>,
) -> Option<T> {
    // Ordinary Chrome still shares its Launch Services identity in headless mode.
    // Keep it last so Chrome-only installs can still run the screen map.
    preferred.or(testing).or_else(|| {
        alternatives.into_iter().min_by_key(|(_, running)| *running).map(|(engine, _)| engine)
    }).or(chrome)
}

#[cfg(target_os = "macos")]
pub fn running_executables() -> std::collections::HashSet<PathBuf> {
    use std::ffi::{CStr, OsStr};
    use std::os::unix::ffi::OsStrExt;

    // SAFETY: null asks for the number of PIDs, then the second call writes into our buffer.
    let room = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) }.max(0) as usize + 256;
    let mut pids = vec![0_i32; room];
    let count = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(), size_of_val(pids.as_slice()) as i32) };
    pids.truncate(count.max(0) as usize);
    let mut path = [0_u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    pids.into_iter().filter(|pid| *pid > 0).filter_map(|pid| {
        // SAFETY: proc_pidpath writes at most the given size and NUL-terminates the path.
        let len = unsafe { libc::proc_pidpath(pid, path.as_mut_ptr().cast(), path.len() as u32) };
        if len <= 0 {
            return None;
        }
        let bytes = CStr::from_bytes_until_nul(&path).ok()?.to_bytes();
        Some(PathBuf::from(OsStr::from_bytes(bytes)))
    }).collect()
}

/// Find an installed Chromium-based engine for the headless screen map.
pub fn find_chrome() -> Option<FoundChrome> {
    let explicit = std::env::var_os("FRONT_CHECK_CHROME").map(PathBuf::from)
        .map(|path| resolve_executable(&path))
        .filter(|executable| executable.is_file())
        .map(|executable| FoundChrome { name: "Chrome (env)", executable });

    #[cfg(target_os = "macos")]
    return find_macos_chrome(explicit);

    #[cfg(not(target_os = "macos"))]
    if explicit.is_some() {
        return explicit;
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

    #[cfg(not(target_os = "macos"))]
    None
}

#[cfg(target_os = "macos")]
fn find_macos_chrome(explicit: Option<FoundChrome>) -> Option<FoundChrome> {
    let (chrome_override, preferred) = match explicit {
        Some(engine) if is_regular_chrome(&engine.executable) => (Some(engine), None),
        preferred => (None, preferred),
    };
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
    let installed = |name, app| {
        [PathBuf::from("/Applications"), home.join("Applications")]
            .into_iter()
            .map(|base| resolve_executable(&base.join(app)))
            .find(|exe| exe.is_file())
            .map(|executable| FoundChrome { name, executable })
    };
    let testing = testing_chrome()
        .map(|executable| FoundChrome { name: "Chrome for Testing", executable });
    let candidates = [
        ("Brave", "Brave Browser.app"),
        ("Chromium", "Chromium.app"),
        ("Edge", "Microsoft Edge.app"),
        ("Vivaldi", "Vivaldi.app"),
        ("Arc", "Arc.app"),
        ("Opera", "Opera.app"),
        ("Dia", "Dia.app"),
        ("Comet", "Comet.app"),
        ("BrowserOS", "BrowserOS.app"),
        ("BrowserOS", "BrowserOS neo.app"),
    ];
    let running = running_executables();
    let alternatives = candidates.into_iter().filter_map(|(name, app)| {
        let engine = installed(name, app)?;
        let executable = engine.executable.canonicalize().ok()?;
        (!is_regular_chrome(&executable)).then(|| (engine, running.contains(&executable)))
    });
    let chrome = chrome_override.or_else(|| installed("Chrome", "Google Chrome.app"));
    select_macos_engine(preferred, testing, alternatives, chrome)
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
    fn p1_selects_engine_without_installed_apps() {
        let auto = |testing, alternatives| select_macos_engine(None, testing, alternatives, Some("Chrome"));
        assert_eq!(auto(None, vec![]), Some("Chrome"));
        assert_eq!(auto(None, vec![("Brave", false)]), Some("Brave"));
        assert_eq!(auto(None, vec![("Brave", true)]), Some("Brave"));
        assert_eq!(auto(None, vec![("Brave", true), ("Edge", false)]), Some("Edge"));
        assert_eq!(auto(Some("CfT"), vec![]), Some("CfT"));
        assert_eq!(auto(Some("CfT"), vec![("Brave", false)]), Some("CfT"));
        assert_eq!(
            select_macos_engine(Some("Chrome"), Some("CfT"), [("Brave", false)], Some("Chrome")),
            Some("Chrome"),
        );
        assert_eq!(
            select_macos_engine(Some("Brave"), Some("CfT"), [("Edge", false)], Some("Chrome")),
            Some("Brave"),
        );
    }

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
