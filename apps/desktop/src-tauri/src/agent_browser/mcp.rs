//! Keep MCP discovery cheap. Only tools/call needs CDP, not initialize, tools/list or ping.
use super::*;
use std::io::{BufRead, Write};
use std::process::Stdio;
use std::sync::mpsc::{self, RecvTimeoutError};

#[cfg(unix)]
static STOP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(unix)]
extern "C" fn stop(_: libc::c_int) {
    STOP.store(true, std::sync::atomic::Ordering::Relaxed);
}

const IDLE: Duration = Duration::from_secs(300);

// A shared lock per browser instance across agents. A browser already opened
// by the GUI or --desk-browser-start has no such file and must never be closed.
struct Lease {
    entry: TrackedBrowser,
    path: PathBuf,
    file: fs::File,
}

impl Lease {
    fn join(dir: &Path, entry: TrackedBrowser, created: bool) -> Result<Option<Self>, String> {
        let id = entry.ws.rsplit('/').next().unwrap_or_default();
        if id.is_empty() || !id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-') {
            return Err("Invalid DevTools endpoint".into());
        }
        let path = dir.join(format!("mcp-{}-{id}", entry.port));
        let file = match fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(created)
            .open(&path)
        {
            Err(e) if !created && e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            other => other.map_err(|e| e.to_string())?,
        };
        file.lock_shared().map_err(|e| e.to_string())?;
        Ok(Some(Self { entry, path, file }))
    }

    fn expire(lease: &mut Option<Self>, idle: Duration) {
        if idle >= IDLE {
            *lease = None;
        }
    }

    fn last(&self) -> bool {
        self.file.unlock().is_ok() && self.file.try_lock().is_ok()
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        let Some(dir) = self.path.parent() else {
            return;
        };
        let _ = with_store_lock(dir, &format!("mcp-{}", self.entry.port), || {
            if self.last() {
                process::stop_tracked(&self.entry)?;
                let _ = fs::remove_file(&self.path);
            }
            Ok(())
        });
    }
}

fn tool_request(line: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(line).is_ok_and(|v| v["method"] == "tools/call")
}

pub(super) fn serve(
    support: &Path,
    dir: &Path,
    pref: &str,
    profile: Option<&str>,
) -> Result<i32, String> {
    // Agents can terminate their stdio server with SIGTERM instead of closing stdin.
    #[cfg(unix)]
    unsafe {
        // SAFETY: this CLI process only. The handler only sets a lock-free atomic.
        for sig in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP] {
            libc::signal(sig, stop as *const () as libc::sighandler_t);
        }
    }
    #[cfg(target_os = "macos")]
    let requires_gui = process::macos::gui_is_open(support);
    #[cfg(not(target_os = "macos"))]
    let requires_gui = false;
    let (port, _, _) = cli_profile(support, pref, profile, Some(0), requires_gui)?;
    let locks = ensure_agent_browser_path(support, &["locks"]).map_err(|e| e.to_string())?;
    let mut server = browser_mcp::build_mcp_command(dir, port, agents::which)?
        .stdin(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut input = server.stdin.take().unwrap();
    let (tx, rx) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    let mut lease = None;
    let mut used = Instant::now();
    loop {
        #[cfg(unix)]
        if STOP.load(std::sync::atomic::Ordering::Relaxed) {
            break;
        }
        if let Some(status) = server.try_wait().map_err(|e| e.to_string())? {
            return Ok(status.code().unwrap_or(1));
        }
        Lease::expire(&mut lease, used.elapsed());
        let line = match rx.recv_timeout(Duration::from_secs(1)) {
            Ok(line) => line,
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => break,
        };
        if tool_request(&line) {
            if lease
                .as_ref()
                .is_some_and(|l: &Lease| !process::is_tracked_alive(&l.entry))
            {
                lease = None;
            }
            if lease.is_none() {
                lease = with_store_lock(&locks, &format!("mcp-{port}"), || {
                    let (_, entry, created) = cli_profile(support, pref, profile, Some(port), requires_gui)?;
                    let Some(entry) = entry else { return Ok(None) };
                    Lease::join(&locks, entry.clone(), created).inspect_err(|_| {
                        if created {
                            let _ = process::stop_tracked(&entry);
                        }
                    })
                })?;
            }
            used = Instant::now();
        }
        writeln!(input, "{line}").map_err(|e| e.to_string())?;
    }
    drop(lease);
    drop(input);
    server
        .wait()
        .map(|s| s.code().unwrap_or(1))
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovery_and_keepalives_do_not_open_or_keep_a_browser() {
        for method in [
            "initialize",
            "notifications/initialized",
            "tools/list",
            "ping",
            "tools/call",
        ] {
            assert_eq!(
                tool_request(&serde_json::json!({"method": method}).to_string()),
                method == "tools/call"
            );
        }
    }

    #[test]
    fn only_last_mcp_user_can_close_an_mcp_owned_process() {
        use std::io::BufReader;

        let dir = tempfile::tempdir().unwrap();
        let listener = reserve(0).unwrap();
        let port = listener.local_addr().unwrap().port();
        let ws = format!("ws://127.0.0.1:{port}/devtools/browser/abc");
        let body = serde_json::json!({ "webSocketDebuggerUrl": ws }).to_string();
        let (requests, observed) = mpsc::channel();
        // A fake DevTools endpoint observes the close connection without
        // accepting a WebSocket or starting any browser.
        let server = std::thread::spawn(move || {
            for path in ["/json/version", "/devtools/browser/abc"] {
                let (mut socket, _) = listener.accept().unwrap();
                socket.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
                let mut lines = BufReader::new(&socket).lines();
                let line = lines.next().unwrap().unwrap();
                requests.send(line).unwrap();
                while !lines.next().unwrap().unwrap().is_empty() {}
                if path == "/json/version" {
                    write!(socket, "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}", body.len()).unwrap();
                } else {
                    write!(socket, "HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n").unwrap();
                }
            }
        });
        let entry = TrackedBrowser {
            profile_id: None,
            user_data_dir: dir.path().into(),
            port,
            pid: 0,
            ws,
        };
        let join = |created| Lease::join(dir.path(), entry.clone(), created).unwrap();
        assert!(join(false).is_none());
        let mut first = join(true);
        let second = join(false).unwrap();
        Lease::expire(&mut first, IDLE - Duration::from_secs(1));
        assert!(first.is_some());
        Lease::expire(&mut first, IDLE);
        assert!(first.is_none());
        assert!(second.path.exists());
        assert!(observed.try_recv().is_err());
        drop(second);
        assert!(join(false).is_none());
        for path in ["/json/version", "/devtools/browser/abc"] {
            let request = observed.recv_timeout(Duration::from_secs(2)).unwrap();
            assert!(request.starts_with(&format!("GET {path} ")));
        }
        server.join().unwrap();
    }
}
