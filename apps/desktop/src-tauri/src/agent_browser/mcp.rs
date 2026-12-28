//! Keep MCP discovery cheap. Only tools/call needs CDP, not initialize, tools/list or ping.
//! Those are answered from a file (`answers`), so a session that opens no page starts no program either.
use super::*;
use answers::{Answers, Step};
use std::io::{BufRead, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::MutexGuard;
use std::sync::mpsc::{self, RecvTimeoutError};

mod answers;

#[cfg(unix)]
static STOP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(unix)]
extern "C" fn stop(_: libc::c_int) {
    STOP.store(true, std::sync::atomic::Ordering::Relaxed);
}

#[cfg(unix)]
fn stopped() -> bool {
    STOP.load(std::sync::atomic::Ordering::Relaxed)
}

#[cfg(not(unix))]
fn stopped() -> bool {
    false
}

const IDLE: Duration = Duration::from_secs(300);
/// How long a program that only told what it can do waits for something more.
const QUIET: Duration = Duration::from_secs(10);
const GREETING_LIMIT: Duration = Duration::from_secs(30);
/// The program ends by itself within five seconds after its input closes.
const END_LIMIT: Duration = Duration::from_secs(7);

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

fn lock(answers: &Mutex<Answers>) -> MutexGuard<'_, Answers> {
    answers.lock().unwrap_or_else(|e| e.into_inner())
}

/// One whole line to the agent. Desk and the program take turns.
fn say(line: &[u8]) {
    let mut out = std::io::stdout().lock();
    if out.write_all(line).is_ok() {
        let _ = out.flush();
    }
}

/// The program behind the server: `chrome-devtools-mcp` in node.
struct Program {
    child: Child,
    input: ChildStdin,
    /// Closed when everything the program said has been passed on.
    said: mpsc::Receiver<()>,
}

impl Program {
    fn start(
        mut command: Command,
        answers: &Arc<Mutex<Answers>>,
        say: impl Fn(&[u8]) + Send + 'static,
    ) -> Result<Self, String> {
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        let input = child.stdin.take().unwrap();
        let mut output = std::io::BufReader::new(child.stdout.take().unwrap());
        let answers = answers.clone();
        let (open, said) = mpsc::channel::<()>();
        std::thread::spawn(move || {
            let _open = open;
            let mut line = Vec::new();
            while output.read_until(b'\n', &mut line).is_ok_and(|read| read > 0) {
                if std::str::from_utf8(&line).map_or(true, |text| lock(&answers).program_says(text)) {
                    say(&line);
                }
                line.clear();
            }
        });
        Ok(Self { child, input, said })
    }

    fn send(&mut self, line: &str) -> Result<(), String> {
        self.input.write_all(format!("{line}\n").as_bytes()).map_err(|e| e.to_string())
    }

    /// The code of a program that ended by itself, after its last words.
    fn ended(&mut self) -> Result<Option<i32>, String> {
        let Some(status) = self.child.try_wait().map_err(|e| e.to_string())? else { return Ok(None) };
        let _ = self.said.recv_timeout(Duration::from_secs(1));
        Ok(Some(status.code().unwrap_or(1)))
    }

    /// The agent was greeted by Desk, so a program that starts late hears the same greeting.
    fn greet(&mut self, answers: &Mutex<Answers>) -> Result<(), String> {
        let (hello, answered, confirmed) = lock(answers).greeting();
        self.send(&hello)?;
        let start = Instant::now();
        while answered.recv_timeout(Duration::from_millis(100)).is_err() {
            if stopped() || start.elapsed() > GREETING_LIMIT || self.ended()?.is_some() {
                return Err(tr!(
                    "Serwer MCP przeglądarki nie odpowiedział po uruchomieniu.",
                    "The browser MCP server did not answer after it started."
                )
                .into());
            }
        }
        if confirmed {
            self.send(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#)?;
        }
        Ok(())
    }

    fn stop(self) -> i32 {
        let Self { mut child, input, said } = self;
        drop(input);
        let start = Instant::now();
        while start.elapsed() < END_LIMIT {
            if let Ok(Some(status)) = child.try_wait() {
                let _ = said.recv_timeout(Duration::from_secs(1));
                return status.code().unwrap_or(1);
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        // Our own child, never left behind without an agent.
        let _ = child.kill();
        let _ = child.wait();
        1
    }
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
    let (_, args, uses_npx) = browser_mcp::mcp_command_args(dir, port, agents::which);
    let url = format!("http://127.0.0.1:{port}");
    let flags: Vec<&str> = args.iter().skip(1).map(String::as_str).filter(|arg| *arg != url).collect();
    let identity = format!("{} {}", browser_mcp::PACKAGE, flags.join(" "));
    // A program that cannot be started as usual shows its error at once, not at the first page.
    let off = uses_npx || answers::set_up_by_person(&env::home());
    let folder = ensure_agent_browser_path(support, &[]).map_err(|e| e.to_string())?;
    let answers = Arc::new(Mutex::new(Answers::new(&folder, identity, off)));
    let start = || Program::start(browser_mcp::build_mcp_command(dir, port, agents::which)?, &answers, say);
    let mut program = if off { Some(start()?) } else { None };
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
    let mut heard = Instant::now();
    loop {
        if stopped() {
            break;
        }
        if let Some(running) = &mut program
            && let Some(code) = running.ended()?
        {
            return Ok(code);
        }
        Lease::expire(&mut lease, used.elapsed());
        let rest = program.is_some() && heard.elapsed() >= QUIET && lock(&answers).may_rest();
        if rest && let Some(unused) = program.take() {
            unused.stop();
        }
        let line = match rx.recv_timeout(Duration::from_secs(1)) {
            Ok(line) => line,
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => break,
        };
        heard = Instant::now();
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
        let step = lock(&answers).agent_says(&line, program.is_some());
        let greet = match step {
            Step::Answer(answer) => {
                say(format!("{answer}\n").as_bytes());
                continue;
            }
            Step::Nothing => continue,
            Step::Pass { greet } => greet,
        };
        if program.is_none() {
            let mut started = start()?;
            if greet {
                started.greet(&answers)?;
            }
            program = Some(started);
        }
        if let Some(running) = &mut program {
            running.send(&line)?;
        }
    }
    drop(lease);
    Ok(program.map_or(0, Program::stop))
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

    /// The agent was greeted from the file. The program that starts for its first call must hear the greeting and the
    /// confirmation before the call, and the agent must not see a second answer to its greeting.
    #[cfg(unix)]
    #[test]
    fn a_late_program_is_greeted_first_and_only_its_own_answers_reach_the_agent() {
        let dir = tempfile::tempdir().unwrap();
        let answers = Arc::new(Mutex::new(Answers::new(dir.path(), "1".into(), false)));
        lock(&answers).agent_says(r#"{"id":0,"method":"initialize","params":{"clientInfo":{"name":"claude"}}}"#, false);
        lock(&answers).agent_says(r#"{"method":"notifications/initialized"}"#, false);

        let mut command = crate::background::command("/bin/sh");
        command.args(["-c", r#"read -r a; echo "$a" > heard; echo '{"id":"desk-late-start","result":{}}'
            read -r b; echo "$b" >> heard; read -r c; echo "$c" >> heard; echo '{"id":9,"result":{"content":[]}}'; cat > /dev/null"#]);
        command.current_dir(dir.path());
        let (tx, agent) = mpsc::channel();
        let mut program = Program::start(command, &answers, move |line: &[u8]| {
            let _ = tx.send(String::from_utf8_lossy(line).into_owned());
        })
        .unwrap();
        program.greet(&answers).unwrap();
        program.send(r#"{"id":9,"method":"tools/call"}"#).unwrap();
        assert_eq!(agent.recv_timeout(Duration::from_secs(5)).unwrap(), "{\"id\":9,\"result\":{\"content\":[]}}\n");
        assert_eq!(program.stop(), 0);
        assert!(agent.recv().is_err());

        let heard = fs::read_to_string(dir.path().join("heard")).unwrap();
        let heard: Vec<serde_json::Value> = heard.lines().map(|line| serde_json::from_str(line).unwrap()).collect();
        assert_eq!(heard[0]["params"]["clientInfo"]["name"], "claude");
        let methods: Vec<_> = heard.iter().map(|line| line["method"].as_str().unwrap()).collect();
        assert_eq!(methods, ["initialize", "notifications/initialized", "tools/call"]);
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
