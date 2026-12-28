//! Process execution for `check_changed` steps:
//! - Reserves a Smooth work (`heavy`) test slot with RAII release
//! - Runs child commands at low priority (`nice +10` on Unix)
//! - Enforces per-step and overall timeouts
//! - Kills the entire child process tree (`ManagedProcess::kill_tree`) on cancellation or timeout
//! - Extracts compact, secret-redacted, ANSI-stripped error excerpts (<= 80 lines)

use super::discover::PlannedStep;
use crate::process_guard::ManagedProcess;
use serde::{Deserialize, Serialize};
use std::io::Read;
use std::process::Stdio;
use std::sync::mpsc;
use std::time::{Duration, Instant};

pub const DEFAULT_STEP_TIMEOUT: Duration = Duration::from_secs(120);
pub const DEFAULT_TOTAL_TIMEOUT: Duration = Duration::from_secs(180);
pub const DEFAULT_QUEUE_TIMEOUT: Duration = Duration::from_secs(120);
pub const DEFAULT_SLOT_POLL: Duration = Duration::from_millis(200);
pub const MAX_EXCERPT_LINES: usize = 80;
const MAX_LINE_CHARS: usize = 400;
const MAX_CAPTURE_BYTES: usize = 2 * 1024 * 1024;
#[cfg(unix)]
const CHECK_NICE: i32 = 10;

/// Host hook for reserving a Smooth work (`heavy`) test slot and checking Desk lock state.
pub trait SlotHost {
    fn try_take_slot(&self, id: &str, owner: &str) -> Result<(), crate::heavy::Reason>;
    fn release_slot(&self, id: &str);
    fn is_locked(&self) -> bool {
        false
    }
}

#[derive(Debug, Clone)]
pub struct RunLimits {
    pub step_timeout: Duration,
    pub total_timeout: Duration,
    pub queue_timeout: Duration,
    pub slot_poll: Duration,
}

impl Default for RunLimits {
    fn default() -> Self {
        Self {
            step_timeout: DEFAULT_STEP_TIMEOUT,
            total_timeout: DEFAULT_TOTAL_TIMEOUT,
            queue_timeout: DEFAULT_QUEUE_TIMEOUT,
            slot_poll: DEFAULT_SLOT_POLL,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StepResult {
    pub id: String,
    pub tool: String,
    pub package: String,
    pub command: String,
    /// `"passed"`, `"failed"`, `"timed_out"`, or `"cancelled"`.
    pub status: String,
    pub exit_code: Option<i32>,
    pub duration_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub excerpt: Option<String>,
}

pub enum QueueOutcome<'a> {
    Acquired(SlotGuard<'a>),
    Cancelled,
    Locked,
    TimedOut(crate::heavy::Reason),
}

pub struct SlotGuard<'a> {
    host: &'a dyn SlotHost,
    id: String,
}

impl Drop for SlotGuard<'_> {
    fn drop(&mut self) {
        self.host.release_slot(&self.id);
    }
}

/// Waits for one Smooth work (`heavy`) test slot while honoring cancellation, Desk lock, and timeout.
pub fn acquire_slot<'a>(
    host: &'a dyn SlotHost,
    slot_id: String,
    owner: &str,
    limits: &RunLimits,
    stop: &dyn Fn() -> bool,
) -> QueueOutcome<'a> {
    let deadline = Instant::now() + limits.queue_timeout;
    let mut last_reason = crate::heavy::Reason::Full { used: 1, limit: 1 };
    loop {
        if stop() {
            return QueueOutcome::Cancelled;
        }
        if host.is_locked() {
            return QueueOutcome::Locked;
        }
        match host.try_take_slot(&slot_id, owner) {
            Ok(()) => {
                return QueueOutcome::Acquired(SlotGuard { host, id: slot_id });
            }
            Err(reason) => {
                last_reason = reason;
                let left = deadline.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    return QueueOutcome::TimedOut(last_reason);
                }
                std::thread::sleep(left.min(limits.slot_poll));
            }
        }
    }
}

/// Runs a single planned step with low priority, bounded output capture, timeout, and tree-kill on cancel.
pub fn run_step(
    step: &PlannedStep,
    timeout: Duration,
    stop: &dyn Fn() -> bool,
) -> StepResult {
    let started = Instant::now();
    if stop() {
        return StepResult {
            id: step.id.clone(),
            tool: step.tool.clone(),
            package: step.package.clone(),
            command: step.command.clone(),
            status: "cancelled".into(),
            exit_code: None,
            duration_ms: 0,
            excerpt: None,
        };
    }

    let mut cmd = crate::background::command(&step.program);
    cmd.args(&step.args)
        .current_dir(&step.cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (k, v) in &step.env {
        cmd.env(k, v);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // SAFETY: `setpriority` is async-signal-safe and only lowers this child's CPU priority.
        unsafe {
            cmd.pre_exec(|| {
                let _ = libc::setpriority(libc::PRIO_PROCESS, 0, CHECK_NICE);
                Ok(())
            });
        }
    }

    let mut proc = match ManagedProcess::spawn(cmd) {
        Ok(p) => p,
        Err(err) => {
            return StepResult {
                id: step.id.clone(),
                tool: step.tool.clone(),
                package: step.package.clone(),
                command: step.command.clone(),
                status: "failed".into(),
                exit_code: None,
                duration_ms: started.elapsed().as_millis() as u64,
                excerpt: Some(format!("Failed to start {}: {err}", step.program.display())),
            };
        }
    };

    let stdout_rx = spawn_reader(proc.child.stdout.take());
    let stderr_rx = spawn_reader(proc.child.stderr.take());

    let deadline = started + timeout;
    let mut cancelled = false;
    let mut timed_out = false;
    let mut exit_code: Option<i32> = None;

    loop {
        if stop() {
            cancelled = true;
            proc.kill_tree();
            break;
        }
        match proc.try_wait() {
            Ok(Some(status)) => {
                exit_code = status.code();
                break;
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    timed_out = true;
                    proc.kill_tree();
                    break;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(_) => {
                proc.kill_tree();
                break;
            }
        }
    }

    let drain_limit = if cancelled || timed_out {
        Duration::from_millis(300)
    } else {
        Duration::from_secs(2)
    };
    let stdout = recv_capped(&stdout_rx, drain_limit);
    let stderr = recv_capped(&stderr_rx, drain_limit);
    let duration_ms = started.elapsed().as_millis() as u64;

    let combined = join_output(&stdout, &stderr);
    if cancelled {
        return StepResult {
            id: step.id.clone(),
            tool: step.tool.clone(),
            package: step.package.clone(),
            command: step.command.clone(),
            status: "cancelled".into(),
            exit_code: None,
            duration_ms,
            excerpt: None,
        };
    }
    if timed_out {
        let mut excerpt = extract_excerpt(&combined, MAX_EXCERPT_LINES);
        let note = format!("Timed out after {}s; child processes terminated.", timeout.as_secs());
        if excerpt.is_empty() {
            excerpt = note;
        } else {
            excerpt = format!("{note}\n{excerpt}");
        }
        return StepResult {
            id: step.id.clone(),
            tool: step.tool.clone(),
            package: step.package.clone(),
            command: step.command.clone(),
            status: "timed_out".into(),
            exit_code: None,
            duration_ms,
            excerpt: Some(excerpt),
        };
    }

    if exit_code == Some(0) {
        StepResult {
            id: step.id.clone(),
            tool: step.tool.clone(),
            package: step.package.clone(),
            command: step.command.clone(),
            status: "passed".into(),
            exit_code: Some(0),
            duration_ms,
            excerpt: None,
        }
    } else {
        let excerpt = extract_excerpt(&combined, MAX_EXCERPT_LINES);
        StepResult {
            id: step.id.clone(),
            tool: step.tool.clone(),
            package: step.package.clone(),
            command: step.command.clone(),
            status: "failed".into(),
            exit_code,
            duration_ms,
            excerpt: (!excerpt.is_empty()).then_some(excerpt),
        }
    }
}

fn spawn_reader<R: Read + Send + 'static>(pipe: Option<R>) -> mpsc::Receiver<Vec<u8>> {
    let (tx, rx) = mpsc::channel();
    if let Some(mut reader) = pipe {
        std::thread::spawn(move || {
            let mut out = Vec::new();
            let mut buf = [0u8; 8192];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if out.len() < MAX_CAPTURE_BYTES {
                            let take = n.min(MAX_CAPTURE_BYTES - out.len());
                            out.extend_from_slice(&buf[..take]);
                        }
                    }
                }
            }
            let _ = tx.send(out);
        });
    } else {
        let _ = tx.send(Vec::new());
    }
    rx
}

fn recv_capped(rx: &mpsc::Receiver<Vec<u8>>, timeout: Duration) -> String {
    rx.recv_timeout(timeout)
        .map(|b| String::from_utf8_lossy(&b).into_owned())
        .unwrap_or_default()
}

fn join_output(stdout: &str, stderr: &str) -> String {
    match (stdout.trim().is_empty(), stderr.trim().is_empty()) {
        (true, true) => String::new(),
        (false, true) => stdout.to_string(),
        (true, false) => stderr.to_string(),
        (false, false) => format!("{}\n{}", stdout.trim_end(), stderr.trim_end()),
    }
}

/// Strips ANSI CSI/OSC escape sequences.
pub fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            match chars.peek().copied() {
                Some('[') => {
                    chars.next();
                    for n in chars.by_ref() {
                        if ('@'..='~').contains(&n) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    while let Some(n) = chars.next() {
                        if n == '\x07' || (n == '\x1b' && chars.peek() == Some(&'\\')) {
                            if n == '\x1b' {
                                chars.next();
                            }
                            break;
                        }
                    }
                }
                Some(_) => {
                    chars.next();
                }
                None => {}
            }
        } else if c != '\r' {
            out.push(c);
        }
    }
    out
}

fn is_error_anchor(line: &str) -> bool {
    let trimmed = line.trim_start();
    trimmed.starts_with("FAIL ")
        || trimmed.starts_with("FAILED ")
        || trimmed.starts_with("--- FAIL:")
        || trimmed.starts_with("E   ")
        || trimmed.starts_with("× ")
        || trimmed.starts_with("✖ ")
        || trimmed.starts_with("Traceback ")
        || trimmed.contains("error TS")
        || trimmed.contains("AssertionError")
        || trimmed.contains("TypeError:")
        || trimmed.contains("ReferenceError:")
        || trimmed.contains("SyntaxError:")
        || trimmed.contains("Error:")
        || trimmed.contains("FAIL\t")
}

fn clip_line(line: &str) -> String {
    if line.chars().count() <= MAX_LINE_CHARS {
        line.to_string()
    } else {
        let mut s: String = line.chars().take(MAX_LINE_CHARS).collect();
        s.push('…');
        s
    }
}

/// Extracts at most `max_lines` relevant lines from raw tool output, stripping ANSI codes
/// and redacting secrets.
pub fn extract_excerpt(raw: &str, max_lines: usize) -> String {
    let max_lines = max_lines.max(5);
    let clean = crate::automations::redact(&strip_ansi(raw));
    let mut lines: Vec<&str> = clean.lines().collect();
    while lines.first().is_some_and(|l| l.trim().is_empty()) {
        lines.remove(0);
    }
    while lines.last().is_some_and(|l| l.trim().is_empty()) {
        lines.pop();
    }
    if lines.is_empty() {
        return String::new();
    }
    if lines.len() <= max_lines {
        return lines
            .into_iter()
            .map(clip_line)
            .collect::<Vec<_>>()
            .join("\n");
    }

    // Prefer a window around the first failure anchor + trailing summary lines.
    if let Some(anchor) = lines.iter().position(|l| is_error_anchor(l)) {
        let start = anchor.saturating_sub(3);
        let tail_keep = (max_lines / 4).clamp(10, 22);
        let head_budget = max_lines.saturating_sub(tail_keep + 1);
        let head_end = (start + head_budget).min(lines.len());
        let tail_start = lines.len().saturating_sub(tail_keep);

        if head_end >= tail_start {
            // Ranges overlap: take a single contiguous slice capped at `max_lines`.
            let slice_start = lines.len().saturating_sub(max_lines).min(start);
            let slice_end = (slice_start + max_lines).min(lines.len());
            return lines[slice_start..slice_end]
                .iter()
                .map(|l| clip_line(l))
                .collect::<Vec<_>>()
                .join("\n");
        }

        let omitted = tail_start - head_end;
        let mut out: Vec<String> = lines[start..head_end].iter().map(|l| clip_line(l)).collect();
        out.push(format!("... ({omitted} lines omitted) ..."));
        out.extend(lines[tail_start..].iter().map(|l| clip_line(l)));
        return out.join("\n");
    }

    // No recognizable anchor: keep the last `max_lines` lines where errors usually appear.
    let start = lines.len() - max_lines;
    lines[start..]
        .iter()
        .map(|l| clip_line(l))
        .collect::<Vec<_>>()
        .join("\n")
}
