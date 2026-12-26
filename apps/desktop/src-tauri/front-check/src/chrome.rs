//! Headless Chromium/Chrome launcher with a fresh empty profile, software
//! rendering for zero-diff determinism, DNS isolation, and clean process-group teardown.

use crate::launch::free_port;
use crate::resources::{configure_low_priority_group, kill_process_group};
use crate::sandbox::create_temp_dir;
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
use tempfile::TempDir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

#[derive(Debug, Clone)]
pub struct FoundChrome {
    pub name: &'static str,
    pub executable: PathBuf,
}

/// Find any Chromium-based browser on this machine (preferring Google Chrome / Chromium / Brave).
pub fn find_chrome() -> Option<FoundChrome> {
    if let Ok(explicit) = std::env::var("FRONT_CHECK_CHROME") {
        let p = PathBuf::from(explicit);
        if p.exists() {
            return Some(FoundChrome {
                name: "Chrome (env)",
                executable: resolve_executable(&p),
            });
        }
    }

    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
        let candidates: &[(&str, &str)] = &[
            ("Chrome", "Google Chrome.app"),
            ("Chromium", "Chromium.app"),
            ("Brave", "Brave Browser.app"),
            ("Edge", "Microsoft Edge.app"),
        ];
        for (name, app) in candidates {
            for base in [PathBuf::from("/Applications"), home.join("Applications")] {
                let bundle = base.join(app);
                if bundle.exists() {
                    return Some(FoundChrome {
                        name,
                        executable: resolve_executable(&bundle),
                    });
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
    /// Launch an isolated headless Chrome with an empty temporary profile (on `/Volumes/agents`),
    /// software rendering for pixel-identical screenshots, and full network lockdown via
    /// dead proxy + bypass list restricted strictly to `allowed_port` on loopback.
    pub async fn launch(allowed_port: u16) -> Result<(Self, u64), String> {
        let started = Instant::now();
        let chrome = find_chrome().ok_or_else(|| {
            "No Chrome, Chromium, Brave, or Edge browser found on this computer.".to_string()
        })?;
        let profile_dir = create_temp_dir("front-check-chrome-")?;
        let port = free_port()?;

        let mut cmd = Command::new(&chrome.executable);
        let mut user_data = std::ffi::OsString::from("--user-data-dir=");
        user_data.push(profile_dir.path());
        cmd.arg(user_data)
            .args([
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
            ])
            .arg(format!(
                "--proxy-bypass-list=<-loopback>;127.0.0.1:{allowed_port};localhost:{allowed_port}"
            ))
            .args([
                "--window-size=1280,820",
                "--remote-debugging-address=127.0.0.1",
            ])
            .arg(format!("--remote-debugging-port={port}"))
            .arg("about:blank")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());

        #[cfg(target_os = "linux")]
        {
            // Containers (like Google Colab) run as root or without user namespaces.
            cmd.arg("--no-sandbox").arg("--disable-dev-shm-usage");
        }

        configure_low_priority_group(&mut cmd);

        let child = cmd
            .spawn()
            .map_err(|e| format!("Failed to launch {}: {e}", chrome.name))?;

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
