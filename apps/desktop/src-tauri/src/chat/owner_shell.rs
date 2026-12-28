//! Owner-triggered shell commands typed with `!` in the desktop chat composer.
//!
//! Security boundary:
//! - Only invoked from Desk's own chat windows (`main` or `session-*`) via Tauri IPC.
//! - Never exposed via MCP (`mcp.rs`) or the paired phone server (`remote.rs` / `phone.rs`).
//! - Never parses `!` inside `chat_send` / `mirror_send`; only explicit `chat_shell_run` calls run.
//! - Never wakes the agent, never consumes AI quota, and never waits in Smooth work's heavy queue.

use super::{ChatEvent, Chats, emit_event, emit_event_to, unlocked};
use crate::process_guard::ManagedProcess;
use std::collections::{HashMap, VecDeque};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};
use tauri::{AppHandle, State};

/// Maximum cleaned output characters kept per owner command (split evenly between head and tail).
pub const MAX_OUTPUT_CHARS: usize = 16_000;
const HEAD_CHARS: usize = MAX_OUTPUT_CHARS / 2;
const TAIL_CHARS: usize = MAX_OUTPUT_CHARS - HEAD_CHARS;
const STREAM_INTERVAL: Duration = Duration::from_millis(80);
const EXIT_POLL_INTERVAL: Duration = Duration::from_millis(30);

const QUEUE_SHIM_VARS: &[&str] = &[
    "DESK_QUEUE_BIN",
    "DESK_QUEUE_ZDOTDIR",
    "DESK_ORIG_ZDOTDIR",
    "DESK_QUEUE_IN",
];

fn allowed_webview(label: &str) -> bool {
    label == "main" || label.starts_with("session-")
}

/// Build the platform shell command without flashing a console window on Windows
/// (`crate::background::command`), with stdin closed and without heavy-queue shims.
pub(crate) fn shell_command(shell: &str, command: &str, cwd: &Path) -> Command {
    let mut cmd = if cfg!(windows) {
        let mut c = crate::background::command(shell);
        c.args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command]);
        c
    } else {
        let bin = if shell.starts_with('/') && !Path::new(shell).is_file() {
            "/bin/sh"
        } else {
            shell
        };
        let mut c = crate::background::command(bin);
        c.args(["-c", command]);
        c
    };
    cmd.current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for var in QUEUE_SHIM_VARS {
        cmd.env_remove(var);
    }
    cmd
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum AnsiState {
    Normal,
    Esc,
    Csi,
    Osc,
    OscEsc,
    Charset,
}

/// Streaming ANSI/CR cleaner with bounded middle truncation.
/// Keeps O(1) memory even if a command produces gigabytes of output.
pub(crate) struct ShellOutputBuf {
    head_limit: usize,
    tail_limit: usize,
    utf8_pending: Vec<u8>,
    ansi: AnsiState,
    saw_cr: bool,
    line: String,
    line_chars: usize,
    head: String,
    head_chars: usize,
    tail: VecDeque<char>,
    dropped_chars: usize,
}

impl ShellOutputBuf {
    pub(crate) fn new() -> Self {
        Self::with_limits(HEAD_CHARS, TAIL_CHARS)
    }

    pub(crate) fn with_limits(head_limit: usize, tail_limit: usize) -> Self {
        Self {
            head_limit,
            tail_limit,
            utf8_pending: Vec::new(),
            ansi: AnsiState::Normal,
            saw_cr: false,
            line: String::new(),
            line_chars: 0,
            head: String::new(),
            head_chars: 0,
            tail: VecDeque::new(),
            dropped_chars: 0,
        }
    }

    pub(crate) fn push_bytes(&mut self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        let combined: Vec<u8>;
        let slice = if self.utf8_pending.is_empty() {
            bytes
        } else {
            combined = [&self.utf8_pending[..], bytes].concat();
            self.utf8_pending.clear();
            &combined
        };

        let mut i = 0;
        while i < slice.len() {
            match std::str::from_utf8(&slice[i..]) {
                Ok(valid) => {
                    self.push_str(valid);
                    break;
                }
                Err(err) => {
                    let valid_up_to = err.valid_up_to();
                    if valid_up_to > 0 {
                        // SAFETY: `from_utf8` verified `slice[i..i + valid_up_to]` is valid UTF-8.
                        let valid = std::str::from_utf8(&slice[i..i + valid_up_to]).unwrap();
                        self.push_str(valid);
                        i += valid_up_to;
                    }
                    if let Some(error_len) = err.error_len() {
                        self.push_char('\u{FFFD}');
                        i += error_len;
                    } else {
                        self.utf8_pending.extend_from_slice(&slice[i..]);
                        break;
                    }
                }
            }
        }
    }

    pub(crate) fn finish(&mut self) -> (String, usize) {
        if !self.utf8_pending.is_empty() {
            let leftover = std::mem::take(&mut self.utf8_pending);
            let lossy = String::from_utf8_lossy(&leftover).into_owned();
            self.push_str(&lossy);
        }
        if self.saw_cr {
            self.saw_cr = false;
            self.line.clear();
            self.line_chars = 0;
        }
        self.flush_line();
        self.render()
    }

    fn push_str(&mut self, s: &str) {
        for ch in s.chars() {
            self.push_char(ch);
        }
    }

    fn push_char(&mut self, ch: char) {
        match self.ansi {
            AnsiState::Normal => {}
            AnsiState::Esc => {
                self.ansi = match ch {
                    '[' => AnsiState::Csi,
                    ']' => AnsiState::Osc,
                    '(' | ')' | '*' | '+' => AnsiState::Charset,
                    _ => AnsiState::Normal,
                };
                return;
            }
            AnsiState::Csi => {
                if ('@'..='~').contains(&ch) {
                    self.ansi = AnsiState::Normal;
                }
                return;
            }
            AnsiState::Osc => {
                if ch == '\x07' {
                    self.ansi = AnsiState::Normal;
                } else if ch == '\x1b' {
                    self.ansi = AnsiState::OscEsc;
                }
                return;
            }
            AnsiState::OscEsc => {
                self.ansi = if ch == '\\' { AnsiState::Normal } else { AnsiState::Osc };
                return;
            }
            AnsiState::Charset => {
                self.ansi = AnsiState::Normal;
                return;
            }
        }

        if ch == '\x1b' {
            self.ansi = AnsiState::Esc;
            return;
        }

        if self.saw_cr {
            self.saw_cr = false;
            if ch == '\n' {
                self.flush_line();
                self.push_committed('\n');
                return;
            }
            // Lone CR rewrites the current line (progress bars).
            self.line.clear();
            self.line_chars = 0;
        }

        match ch {
            '\r' => {
                self.saw_cr = true;
            }
            '\n' => {
                self.flush_line();
                self.push_committed('\n');
            }
            '\x08' => {
                if self.line.pop().is_some() {
                    self.line_chars = self.line_chars.saturating_sub(1);
                }
            }
            '\t' => self.push_line_char(ch),
            c if c.is_control() => {}
            c => self.push_line_char(c),
        }
    }

    fn push_line_char(&mut self, ch: char) {
        self.line.push(ch);
        self.line_chars += 1;
        // Guard against a single unbounded line with no newlines.
        let max_line = self.head_limit.saturating_add(self.tail_limit).max(256);
        if self.line_chars >= max_line {
            self.flush_line();
        }
    }

    fn flush_line(&mut self) {
        if self.line.is_empty() {
            return;
        }
        let line = std::mem::take(&mut self.line);
        self.line_chars = 0;
        for ch in line.chars() {
            self.push_committed(ch);
        }
    }

    fn push_committed(&mut self, ch: char) {
        if self.head_chars < self.head_limit {
            self.head.push(ch);
            self.head_chars += 1;
        } else if self.tail_limit == 0 {
            self.dropped_chars += 1;
        } else {
            if self.tail.len() == self.tail_limit {
                self.tail.pop_front();
                self.dropped_chars += 1;
            }
            self.tail.push_back(ch);
        }
    }

    pub(crate) fn render(&self) -> (String, usize) {
        let mut head = self.head.clone();
        let mut head_chars = self.head_chars;
        let mut tail = self.tail.clone();
        let mut dropped = self.dropped_chars;

        if !self.line.is_empty() {
            for ch in self.line.chars() {
                if head_chars < self.head_limit {
                    head.push(ch);
                    head_chars += 1;
                } else if self.tail_limit == 0 {
                    dropped += 1;
                } else {
                    if tail.len() == self.tail_limit {
                        tail.pop_front();
                        dropped += 1;
                    }
                    tail.push_back(ch);
                }
            }
        }

        let tail_str: String = tail.into_iter().collect();
        if dropped == 0 {
            let mut out = String::with_capacity(head.len() + tail_str.len());
            out.push_str(&head);
            out.push_str(&tail_str);
            return (out, 0);
        }

        let marker = format!("… [ucięto {dropped} znaków / {dropped} characters omitted] …\n");
        let mut out = String::with_capacity(head.len() + marker.len() + tail_str.len() + 1);
        out.push_str(&head);
        if !out.is_empty() && !out.ends_with('\n') {
            out.push('\n');
        }
        out.push_str(&marker);
        out.push_str(&tail_str);
        (out, dropped)
    }
}

enum StreamMsg {
    Chunk(Vec<u8>),
    Eof,
}

struct ActiveRun {
    chat_id: String,
    proc: Arc<Mutex<ManagedProcess>>,
    stopped: Arc<AtomicBool>,
}

#[derive(Default)]
pub(crate) struct OwnerShells {
    next: AtomicU64,
    active: Arc<Mutex<HashMap<String, ActiveRun>>>,
}

impl OwnerShells {
    pub(crate) fn has_running(&self, chat_id: &str) -> bool {
        self.active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .any(|run| run.chat_id == chat_id)
    }

    pub(crate) fn stop(&self, run_id: &str) -> bool {
        let found = {
            let map = self.active.lock().unwrap_or_else(|e| e.into_inner());
            map.get(run_id)
                .map(|run| (run.proc.clone(), run.stopped.clone()))
        };
        let Some((proc, stopped)) = found else {
            return false;
        };
        stopped.store(true, Ordering::SeqCst);
        proc.lock().unwrap_or_else(|e| e.into_inner()).kill_tree();
        true
    }

    pub(crate) fn stop_chat(&self, chat_id: &str) {
        let targets: Vec<_> = {
            let map = self.active.lock().unwrap_or_else(|e| e.into_inner());
            map.values()
                .filter(|run| run.chat_id == chat_id)
                .map(|run| (run.proc.clone(), run.stopped.clone()))
                .collect()
        };
        for (proc, stopped) in targets {
            stopped.store(true, Ordering::SeqCst);
            proc.lock().unwrap_or_else(|e| e.into_inner()).kill_tree();
        }
    }

    pub(crate) fn shutdown(&self) {
        let targets: Vec<_> = {
            let mut map = self.active.lock().unwrap_or_else(|e| e.into_inner());
            map.drain()
                .map(|(_, run)| (run.proc, run.stopped))
                .collect()
        };
        for (proc, stopped) in targets {
            stopped.store(true, Ordering::SeqCst);
            proc.lock().unwrap_or_else(|e| e.into_inner()).kill_tree();
        }
    }

    pub(crate) fn run(
        &self,
        chat_id: String,
        cwd: PathBuf,
        command: String,
        emit: impl Fn(ChatEvent) + Send + 'static,
    ) -> Result<String, String> {
        let trimmed = command.trim();
        if trimmed.is_empty() {
            return Err(tr!("Wpisz polecenie po „!”.", "Enter a command after \"!\".").into());
        }
        if !cwd.is_dir() {
            return Err(format!(
                "{}: {}",
                tr!("Folder rozmowy nie istnieje", "Conversation folder does not exist"),
                cwd.display()
            ));
        }
        let cwd = cwd
            .canonicalize()
            .map(crate::discovery::strip_verbatim_on_windows)
            .unwrap_or(cwd);
        let cmd = shell_command(&crate::env::user_shell(), trimmed, &cwd);
        let mut proc = ManagedProcess::spawn(cmd)?;
        let stdout = proc.child.stdout.take();
        let stderr = proc.child.stderr.take();

        let run_id = format!(
            "sh-{}-{}",
            std::process::id(),
            self.next.fetch_add(1, Ordering::Relaxed) + 1
        );
        let proc = Arc::new(Mutex::new(proc));
        let stopped = Arc::new(AtomicBool::new(false));
        let started = Instant::now();

        self.active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(
                run_id.clone(),
                ActiveRun {
                    chat_id,
                    proc: proc.clone(),
                    stopped: stopped.clone(),
                },
            );

        emit(ChatEvent::ShellStart {
            id: run_id.clone(),
            command: trimmed.to_string(),
            cwd: cwd.display().to_string(),
        });

        let active = self.active.clone();
        let id = run_id.clone();
        let unwatched = proc.clone();
        std::thread::Builder::new()
            .name(format!("owner-shell-{id}"))
            .spawn(move || {
                let (tx, rx) = mpsc::channel::<StreamMsg>();
                let mut open_pipes = 0usize;
                let mut readers = Vec::new();

                if let Some(mut out) = stdout {
                    open_pipes += 1;
                    let tx = tx.clone();
                    if let Ok(handle) = std::thread::Builder::new()
                        .name(format!("owner-shell-out-{id}"))
                        .spawn(move || read_pipe(&mut out, tx))
                    {
                        readers.push(handle);
                    } else {
                        open_pipes -= 1;
                    }
                }
                if let Some(mut err) = stderr {
                    open_pipes += 1;
                    let tx = tx.clone();
                    if let Ok(handle) = std::thread::Builder::new()
                        .name(format!("owner-shell-err-{id}"))
                        .spawn(move || read_pipe(&mut err, tx))
                    {
                        readers.push(handle);
                    } else {
                        open_pipes -= 1;
                    }
                }
                drop(tx);

                let mut buf = ShellOutputBuf::new();
                let mut dirty = false;
                let mut last_emit = Instant::now();
                let mut exit_status: Option<ExitStatus> = None;

                while open_pipes > 0 {
                    match rx.recv_timeout(STREAM_INTERVAL) {
                        Ok(StreamMsg::Chunk(bytes)) => {
                            buf.push_bytes(&bytes);
                            dirty = true;
                        }
                        Ok(StreamMsg::Eof) => {
                            open_pipes = open_pipes.saturating_sub(1);
                        }
                        Err(mpsc::RecvTimeoutError::Timeout) => {}
                        Err(mpsc::RecvTimeoutError::Disconnected) => {
                            open_pipes = 0;
                        }
                    }

                    if dirty && last_emit.elapsed() >= STREAM_INTERVAL {
                        let (output, dropped) = buf.render();
                        emit(ChatEvent::ShellOutput {
                            id: id.clone(),
                            output,
                            truncated_chars: (dropped > 0).then_some(dropped),
                        });
                        dirty = false;
                        last_emit = Instant::now();
                    }

                    if exit_status.is_none() {
                        if let Ok(Some(st)) = proc.lock().unwrap_or_else(|e| e.into_inner()).try_wait() {
                            exit_status = Some(st);
                        }
                    }
                }

                // Pipes hit EOF before the process exited (e.g. stdout/stderr redirected to /dev/null):
                // poll `try_wait` without holding the mutex across sleeps so `stop()` can always kill immediately.
                while exit_status.is_none() {
                    if stopped.load(Ordering::SeqCst) {
                        let mut guard = proc.lock().unwrap_or_else(|e| e.into_inner());
                        guard.kill_tree();
                        exit_status = guard.try_wait().ok().flatten();
                        break;
                    }
                    match proc.lock().unwrap_or_else(|e| e.into_inner()).try_wait() {
                        Ok(Some(st)) => {
                            exit_status = Some(st);
                            break;
                        }
                        Ok(None) => std::thread::sleep(EXIT_POLL_INTERVAL),
                        Err(_) => break,
                    }
                }

                for handle in readers {
                    let _ = handle.join();
                }

                active.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);

                let (output, dropped) = buf.finish();
                let was_stopped = stopped.load(Ordering::SeqCst);
                let exit_code = exit_status.and_then(|s| s.code());
                let ok = !was_stopped && exit_code == Some(0);
                emit(ChatEvent::ShellEnd {
                    id,
                    ok,
                    exit_code,
                    stopped: was_stopped,
                    output,
                    truncated_chars: (dropped > 0).then_some(dropped),
                    ms: started.elapsed().as_millis() as u64,
                });
            })
            .map_err(|e| {
                self.active.lock().unwrap_or_else(|e| e.into_inner()).remove(&run_id);
                unwatched.lock().unwrap_or_else(|e| e.into_inner()).kill_tree();
                e.to_string()
            })?;

        Ok(run_id)
    }
}

fn read_pipe<R: Read>(reader: &mut R, tx: mpsc::Sender<StreamMsg>) {
    let mut chunk = [0u8; 4096];
    loop {
        match reader.read(&mut chunk) {
            Ok(0) | Err(_) => {
                let _ = tx.send(StreamMsg::Eof);
                break;
            }
            Ok(n) => {
                if tx.send(StreamMsg::Chunk(chunk[..n].to_vec())).is_err() {
                    break;
                }
            }
        }
    }
}

#[tauri::command(async)]
pub fn chat_shell_run(
    handle: AppHandle,
    webview: tauri::Webview,
    chats: State<Chats>,
    lock: State<crate::lock::Lock>,
    chat_id: String,
    cwd: String,
    command: String,
) -> Result<String, String> {
    unlocked(&lock)?;
    let label = webview.label().to_string();
    if !allowed_webview(&label) {
        return Err("not allowed".into());
    }
    let dir = PathBuf::from(cwd.trim());
    let chat_for_emit = chat_id.clone();
    chats.run_shell(chat_id, dir, command, move |event| {
        if label == "main" {
            emit_event(&handle, &chat_for_emit, event);
        } else {
            emit_event(&handle, &chat_for_emit, event.clone());
            emit_event_to(&handle, &label, &chat_for_emit, event);
        }
    })
}

#[tauri::command(async)]
pub fn chat_shell_stop(
    webview: tauri::Webview,
    chats: State<Chats>,
    lock: State<crate::lock::Lock>,
    run_id: String,
) -> Result<bool, String> {
    unlocked(&lock)?;
    if !allowed_webview(webview.label()) {
        return Err("not allowed".into());
    }
    Ok(chats.stop_shell(&run_id))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_main_and_session_webviews_may_run_owner_shell() {
        assert!(allowed_webview("main"));
        assert!(allowed_webview("session-abc"));
        assert!(!allowed_webview("preview"));
        assert!(!allowed_webview("panel"));
        assert!(!allowed_webview("freefall"));
        assert!(!allowed_webview("freefall-marks"));
    }

    #[test]
    fn strips_ansi_and_progress_cr_across_chunk_boundaries() {
        let mut buf = ShellOutputBuf::with_limits(100, 100);
        // Split CSI color code and multi-byte Polish UTF-8 across chunks.
        buf.push_bytes(b"\x1b[3");
        buf.push_bytes(b"2mok\x1b[0m \x1b]0;title\x07");
        buf.push_bytes(b"za\xc5");
        buf.push_bytes(b"\xbc\xc3\xb3\xc5\x82\xc4\x87\r\n10%\r50%\r100%\n");
        let (out, dropped) = buf.finish();
        assert_eq!(dropped, 0);
        assert_eq!(out, "ok zażółć\n100%\n");
    }

    #[test]
    fn truncates_middle_and_reports_exact_omitted_char_count() {
        let mut buf = ShellOutputBuf::with_limits(5, 5);
        buf.push_bytes(b"abcdefghijklmno");
        let (out, dropped) = buf.finish();
        assert_eq!(dropped, 5);
        assert!(out.starts_with("abcde\n"));
        assert!(out.contains("5 znaków / 5 characters omitted"));
        assert!(out.ends_with("klmno"));
    }

    #[test]
    fn shell_command_uses_platform_shell_with_closed_stdin_and_no_queue_shims() {
        let dir = tempfile::tempdir().unwrap();
        let cmd = shell_command("/bin/zsh", "echo ok", dir.path());
        let args: Vec<String> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        if cfg!(windows) {
            assert_eq!(args, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "echo ok"]);
        } else {
            assert_eq!(args, ["-c", "echo ok"]);
        }
    }

    #[cfg(unix)]
    #[test]
    fn runs_in_cwd_with_closed_stdin_merges_streams_and_kills_process_tree() {
        let dir = tempfile::tempdir().unwrap();
        let shells = OwnerShells::default();

        // 1. Runs in cwd, merges stdout+stderr, strips ANSI, stdin is closed (`cat` exits immediately).
        let (tx, rx) = mpsc::channel();
        let id = shells
            .run(
                "c1".into(),
                dir.path().to_path_buf(),
                r#"cat; printf '\033[31merr\033[0m\n' >&2; pwd"#.into(),
                move |ev| {
                    let _ = tx.send(ev);
                },
            )
            .unwrap();
        let mut ended = None;
        for _ in 0..200 {
            match rx.recv_timeout(Duration::from_secs(5)).unwrap() {
                ChatEvent::ShellEnd {
                    id: eid,
                    ok,
                    exit_code,
                    stopped,
                    output,
                    ..
                } if eid == id => {
                    ended = Some((ok, exit_code, stopped, output));
                    break;
                }
                _ => {}
            }
        }
        let (ok, code, stopped, output) = ended.expect("command must finish");
        assert!(ok && code == Some(0) && !stopped, "got ok={ok} code={code:?} stopped={stopped}");
        assert!(output.contains("err"), "{output:?}");
        assert!(!output.contains('\x1b'), "ANSI must be stripped: {output:?}");
        let canonical = dir.path().canonicalize().unwrap();
        assert!(output.contains(&canonical.display().to_string()), "{output:?}");
        assert!(!shells.has_running("c1"));

        // 2. Stopping terminates the entire process tree (including backgrounded child sleep).
        let pid_file = dir.path().join("child.pid");
        let (tx2, rx2) = mpsc::channel();
        let stop_id = shells
            .run(
                "c2".into(),
                dir.path().to_path_buf(),
                format!("sh -c 'sleep 60 & echo $! > \"{}\"; wait'", pid_file.display()),
                move |ev| {
                    let _ = tx2.send(ev);
                },
            )
            .unwrap();
        assert!(shells.has_running("c2"));
        let mut child_pid: Option<i32> = None;
        for _ in 0..100 {
            if let Ok(raw) = std::fs::read_to_string(&pid_file)
                && let Ok(pid) = raw.trim().parse::<i32>()
            {
                child_pid = Some(pid);
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let child_pid = child_pid.expect("grandchild pid should be recorded");
        assert!(shells.stop(&stop_id));

        let mut stopped_end = None;
        for _ in 0..200 {
            match rx2.recv_timeout(Duration::from_secs(5)).unwrap() {
                ChatEvent::ShellEnd { id: eid, stopped, ok, .. } if eid == stop_id => {
                    stopped_end = Some((stopped, ok));
                    break;
                }
                _ => {}
            }
        }
        assert_eq!(stopped_end, Some((true, false)));
        assert!(!shells.has_running("c2"));
        // Verify grandchild is dead (ESRCH).
        let mut dead = false;
        for _ in 0..50 {
            // SAFETY: kill(pid, 0) checks process existence without sending a signal.
            let rc = unsafe { libc::kill(child_pid, 0) };
            if rc != 0 {
                dead = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(dead, "grandchild pid {child_pid} must be killed with process tree");
    }
}
