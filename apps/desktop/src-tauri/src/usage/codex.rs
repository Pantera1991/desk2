//! Live plan limits of a Codex account via `codex app-server` (`account/rateLimits/read`),
//! combined with the newest local rollout file (`sessions/YYYY/MM/DD/rollout-*.jsonl`).
//! No model is started and no quota is consumed. A live answer wins over older rollout files
//! so an early reset (by OpenAI or via a reset credit) shows up within minutes without
//! running a Codex session.
use super::{Problem, Window, codex_windows, iso_seconds};
use crate::router::SPENT_PERCENT;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// What `codex app-server` (`account/rateLimits/read`) answered about an account, and when (Unix seconds).
#[derive(Debug, Clone)]
pub struct Answer {
    value: Value,
    pub at: u64,
}

#[derive(Debug, Clone)]
struct RawWindow {
    label: String,
    minutes: u64,
    used_percent: f64,
    resets_at: Option<u64>,
}

fn label_for_minutes(minutes: u64) -> String {
    if minutes < 60 {
        format!("{minutes}m")
    } else if minutes <= 24 * 60 {
        format!("{}h", minutes / 60)
    } else {
        format!("{}d", minutes / (24 * 60))
    }
}

fn parse_snapshot_windows(snapshot: &Value) -> Vec<RawWindow> {
    let mut out: Vec<RawWindow> = ["primary", "secondary"]
        .iter()
        .filter_map(|key| {
            let x = snapshot.get(key)?;
            let minutes = x
                .get("windowDurationMins")
                .or_else(|| x.get("window_minutes"))?
                .as_u64()
                .filter(|&m| m > 0)?;
            let used = x
                .get("usedPercent")
                .or_else(|| x.get("used_percent"))?
                .as_f64()
                .filter(|u| u.is_finite())?
                .clamp(0.0, 100.0);
            let resets_at = x
                .get("resetsAt")
                .or_else(|| x.get("resets_at"))
                .and_then(|v| v.as_u64().or_else(|| v.as_f64().filter(|f| *f >= 0.0).map(|f| f as u64)))
                .filter(|&t| t > 0);
            Some(RawWindow {
                label: label_for_minutes(minutes),
                minutes,
                used_percent: used,
                resets_at,
            })
        })
        .collect();
    out.sort_by_key(|w| w.minutes);
    out
}

impl Answer {
    /// None: the response carried no rate-limit windows.
    pub fn new(value: Value, at: u64) -> Option<Self> {
        let answer = Self { value, at };
        (!answer.raw_windows().is_empty()).then_some(answer)
    }

    fn snapshot(&self) -> Option<&Value> {
        self.value
            .get("rateLimits")
            .filter(|v| v.is_object())
            .or_else(|| self.value.pointer("/rateLimitsByLimitId/codex").filter(|v| v.is_object()))
            .or_else(|| (self.value.get("primary").is_some() || self.value.get("secondary").is_some()).then_some(&self.value))
    }

    fn raw_windows(&self) -> Vec<RawWindow> {
        self.snapshot().map(parse_snapshot_windows).unwrap_or_default()
    }

    fn ordinary_usage_allowed(&self) -> Option<bool> {
        self.value.get("ordinaryUsageAllowed").and_then(Value::as_bool)
    }

    fn spend_control_reached(&self) -> Option<bool> {
        self.snapshot()?.get("spendControlReached").and_then(Value::as_bool)
    }

    /// The windows still open now. One without a reset time (`resetsAt: null`) keeps `resets_at = 0` so no time is invented.
    pub fn windows(&self, now: u64) -> Vec<Window> {
        self.raw_windows()
            .into_iter()
            .filter_map(|w| {
                let resets_at = match w.resets_at {
                    Some(at) if at > now => at,
                    Some(_) => return None,
                    None => 0,
                };
                Some(Window {
                    label: w.label,
                    used_percent: w.used_percent,
                    resets_at,
                    group: None,
                })
            })
            .collect()
    }

    /// Whether the account has room again across all reported windows.
    pub fn has_any_room(&self) -> bool {
        if self.ordinary_usage_allowed() == Some(false) || self.spend_control_reached() == Some(true) {
            return false;
        }
        let raw = self.raw_windows();
        !raw.is_empty() && raw.iter().all(|w| w.used_percent < SPENT_PERCENT)
    }

    /// Whether the account can work again after a remembered limit `label` (or of one `model`).
    pub fn has_room(&self, label: &str, model: Option<&str>) -> bool {
        if model.is_some() || !self.has_any_room() {
            return false;
        }
        self.ordinary_usage_allowed() == Some(true) || self.raw_windows().iter().any(|w| w.label == label)
    }
}

/// The newest `rate_limits` event of the last rollouts, and its timestamp (event timestamp if present, else file mtime).
/// A session writes other things too, so the file written last may hold an older reading than another one.
pub(super) fn rollout(sessions: &Path, now: u64) -> Option<(Vec<Window>, u64)> {
    let mut files = Vec::new();
    collect_rollouts(sessions, 3, &mut files);
    files.sort_by_key(|f| std::cmp::Reverse(f.0));
    let mut newest: Option<(Vec<Window>, u64)> = None;
    for (written, p) in files.iter().take(10) {
        let file_at = written.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
        // No event is newer than its file: the rest, which can be long, need not be read.
        if newest.as_ref().is_some_and(|(_, at)| *at > file_at) {
            break;
        }
        let Ok(text) = std::fs::read_to_string(p) else { continue };
        let found = text
            .lines()
            .rev()
            .filter(|l| l.contains("\"rate_limits\""))
            .find_map(|l| {
                let v: Value = serde_json::from_str(l).ok()?;
                let windows = codex_windows(v.get("payload")?.get("rate_limits")?, now)?;
                let at = v
                    .get("timestamp")
                    .and_then(Value::as_str)
                    .and_then(iso_seconds)
                    .unwrap_or(file_at);
                Some((windows, at))
            });
        if let Some(found) = found
            && newest.as_ref().is_none_or(|(_, at)| found.1 > *at)
        {
            newest = Some(found);
        }
    }
    newest
}

/// Walk YYYY/MM/DD newest first, collecting rollout files from at most a few days.
fn collect_rollouts(dir: &Path, depth: usize, out: &mut Vec<(SystemTime, PathBuf)>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<_> = entries.flatten().map(|e| e.path()).collect();
    entries.sort();
    entries.reverse();
    for p in entries {
        if out.len() >= 10 {
            return;
        }
        if depth > 0 && p.is_dir() {
            collect_rollouts(&p, depth - 1, out);
        } else if p.extension().is_some_and(|x| x == "jsonl")
            && let Ok(t) = p.metadata().and_then(|m| m.modified())
        {
            out.push((t, p));
        }
    }
}

/// Live answer wins over older rollout files. A rollout event written strictly after the live answer
/// (a session that worked since the last poll) takes precedence until the next poll.
pub fn merge(rollout: Option<(Vec<Window>, u64)>, answer: Option<&Answer>, now: u64) -> (Vec<Window>, Option<u64>) {
    match answer {
        Some(answer) => {
            if let Some((rw, rat)) = rollout
                && rat > answer.at
                && !rw.is_empty()
            {
                return (rw, Some(rat));
            }
            let live = answer.windows(now);
            let at = (!live.is_empty()).then_some(answer.at);
            (live, at)
        }
        None => match rollout {
            Some((rw, rat)) if !rw.is_empty() => (rw, Some(rat)),
            _ => (Vec::new(), None),
        },
    }
}

/// Ensure the directory holding `exe` (and standard CLI dirs) is on PATH so `#!/usr/bin/env node` shims work even under a minimal GUI PATH.
fn augmented_path(exe: &Path, current: Option<&std::ffi::OsStr>, extra: &[PathBuf]) -> Option<std::ffi::OsString> {
    let mut dirs: Vec<PathBuf> = current.map(std::env::split_paths).into_iter().flatten().collect();
    if let Some(parent) = exe.parent().filter(|p| !p.as_os_str().is_empty())
        && !dirs.iter().any(|d| d == parent)
    {
        dirs.insert(0, parent.to_path_buf());
    }
    for dir in extra {
        if !dirs.iter().any(|d| d == dir) {
            dirs.push(dir.clone());
        }
    }
    std::env::join_paths(dirs).ok()
}

#[cfg(not(test))]
pub(super) fn fetch(codex_home: &Path, is_other: bool) -> Result<Value, Problem> {
    use serde_json::json;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::process::{Child, Stdio};
    use std::sync::mpsc::{self, RecvTimeoutError};
    use std::time::{Duration, Instant};

    const LINE_LIMIT: usize = 256 * 1024;
    const TOTAL_LIMIT: usize = 1024 * 1024;
    const TIMEOUT: Duration = Duration::from_secs(10);

    struct OwnedChild(Child);
    impl Drop for OwnedChild {
        fn drop(&mut self) {
            #[cfg(unix)]
            unsafe {
                libc::killpg(self.0.id() as i32, libc::SIGKILL);
            }
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    let exe = crate::agents::which("codex").ok_or(Problem::NoCli)?;
    if !codex_home.is_dir() {
        return Err(Problem::NoReading);
    }

    let mut cmd = crate::background::command(&exe);
    cmd.args([
        "app-server",
        "--listen",
        "stdio://",
        "-c",
        "mcp_servers={}",
        "-c",
        "check_for_update_on_startup=false",
    ])
    .current_dir(std::env::temp_dir())
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::null());
    let home = crate::env::home();
    let extras = [
        home.join(".local/bin"),
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ];
    if let Some(path) = augmented_path(&exe, std::env::var_os("PATH").as_deref(), &extras) {
        cmd.env("PATH", path);
    }
    if is_other {
        cmd.env("CODEX_HOME", codex_home);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }

    let mut child = OwnedChild(cmd.spawn().map_err(|_| Problem::Unavailable)?);
    let mut stdin = child.0.stdin.take().ok_or(Problem::Unavailable)?;
    let stdout = child.0.stdout.take().ok_or(Problem::Unavailable)?;
    let (tx, rx) = mpsc::sync_channel::<Value>(32);
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut total = 0usize;
        loop {
            let mut line = Vec::new();
            match Read::by_ref(&mut reader).take(LINE_LIMIT as u64 + 1).read_until(b'\n', &mut line) {
                Ok(0) | Err(_) => return,
                Ok(n) => total += n,
            }
            if line.len() > LINE_LIMIT || total > TOTAL_LIMIT {
                return;
            }
            if let Ok(val) = serde_json::from_slice::<Value>(&line)
                && tx.send(val).is_err()
            {
                return;
            }
        }
    });

    let deadline = Instant::now() + TIMEOUT;
    let send = |w: &mut std::process::ChildStdin, msg: Value| -> Result<(), Problem> {
        writeln!(w, "{msg}").and_then(|()| w.flush()).map_err(|_| Problem::Unavailable)
    };
    let wait_id = |w: &mut std::process::ChildStdin, expected: u64| -> Result<Value, Problem> {
        loop {
            let rem = deadline.saturating_duration_since(Instant::now());
            if rem.is_zero() {
                return Err(Problem::Unavailable);
            }
            match rx.recv_timeout(rem) {
                Ok(msg) => {
                    if msg.get("method").is_some_and(Value::is_string) && !msg.get("id").is_none_or(Value::is_null) {
                        let _ = send(w, json!({"jsonrpc": "2.0", "id": msg["id"], "error": {"code": -32601, "message": "Read-only usage probe"}}));
                        continue;
                    }
                    if msg.get("id").and_then(Value::as_u64) == Some(expected) {
                        return Ok(msg);
                    }
                }
                Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => return Err(Problem::Unavailable),
            }
        }
    };

    send(
        &mut stdin,
        json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "clientInfo": { "name": "desk", "version": env!("CARGO_PKG_VERSION") },
                "capabilities": {}
            }
        }),
    )?;
    let init = wait_id(&mut stdin, 1)?;
    if init.get("error").is_some_and(|e| !e.is_null()) {
        return Err(Problem::Unavailable);
    }
    send(&mut stdin, json!({ "jsonrpc": "2.0", "method": "initialized" }))?;
    send(&mut stdin, json!({ "jsonrpc": "2.0", "id": 2, "method": "account/rateLimits/read", "params": {} }))?;
    let resp = wait_id(&mut stdin, 2)?;
    if let Some(err) = resp.get("error").filter(|e| !e.is_null()) {
        let msg = err.get("message").and_then(Value::as_str).unwrap_or("").to_ascii_lowercase();
        if msg.contains("authentication required")
            || msg.contains("not authenticated")
            || msg.contains("unauthorized")
            || msg.contains("login")
            || msg.contains("sign in")
            || msg.contains("signed out")
        {
            return Err(Problem::SignedOut);
        }
        return Err(Problem::Unavailable);
    }
    resp.get("result").cloned().ok_or(Problem::Unavailable)
}

#[cfg(test)]
pub(super) fn fetch(codex_home: &Path, is_other: bool) -> Result<Value, Problem> {
    super::fake::fetch_codex(codex_home, is_other)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_live_rate_limits_and_checks_room() {
        let now = 1_798_000_000;
        let v = json!({
            "ordinaryUsageAllowed": true,
            "rateLimits": {
                "limitId": "codex",
                "primary": { "usedPercent": 12, "windowDurationMins": 300, "resetsAt": now + 18_000 },
                "secondary": { "usedPercent": 2, "windowDurationMins": 10080, "resetsAt": now + 600_000 },
                "spendControlReached": false
            }
        });
        let ans = Answer::new(v, now).unwrap();
        let w = ans.windows(now);
        assert_eq!(w.len(), 2);
        assert_eq!((w[0].label.as_str(), w[0].used_percent), ("5h", 12.0));
        assert_eq!((w[1].label.as_str(), w[1].used_percent), ("7d", 2.0));
        assert!(ans.has_any_room());
        assert!(ans.has_room("7d", None));
        assert!(ans.has_room("5h", None));
        assert!(!ans.has_room("7d", Some("gpt")));
    }

    #[test]
    fn unstarted_window_with_null_resets_at_and_blocked_usage() {
        let now = 1_798_000_000;
        let reset = Answer::new(
            json!({
                "ordinaryUsageAllowed": true,
                "rateLimits": {
                    "primary": null,
                    "secondary": { "usedPercent": 0, "windowDurationMins": 10080, "resetsAt": null }
                }
            }),
            now,
        )
        .unwrap();
        let w = reset.windows(now + 10);
        assert_eq!(w.len(), 1);
        assert_eq!((w[0].label.as_str(), w[0].used_percent, w[0].resets_at), ("7d", 0.0, 0));
        assert!(reset.has_room("7d", None));

        // Expired window is dropped rather than shown with a stale percentage.
        let expired = Answer::new(
            json!({
                "ordinaryUsageAllowed": true,
                "rateLimits": {
                    "primary": { "usedPercent": 80, "windowDurationMins": 300, "resetsAt": now - 60 },
                    "secondary": { "usedPercent": 12, "windowDurationMins": 10080, "resetsAt": now + 600_000 }
                }
            }),
            now,
        )
        .unwrap();
        let ew = expired.windows(now);
        assert_eq!(ew.iter().map(|x| (x.label.as_str(), x.used_percent)).collect::<Vec<_>>(), [("7d", 12.0)]);

        let path = augmented_path(Path::new("/opt/cli/bin/codex"), Some(std::ffi::OsStr::new("/usr/bin")), &[PathBuf::from("/usr/local/bin")]).unwrap();
        let parts: Vec<PathBuf> = std::env::split_paths(&path).collect();
        assert_eq!(parts[0], PathBuf::from("/opt/cli/bin"));
        assert!(parts.contains(&PathBuf::from("/usr/local/bin")));

        let blocked = Answer::new(
            json!({
                "ordinaryUsageAllowed": false,
                "rateLimits": {
                    "primary": { "usedPercent": 5, "windowDurationMins": 300, "resetsAt": now + 10_000 }
                }
            }),
            now,
        )
        .unwrap();
        assert!(!blocked.has_any_room());
        assert!(!blocked.has_room("5h", None));
    }

    #[test]
    fn newest_event_wins_over_a_file_written_later() {
        let now = 1_798_000_000;
        let tmp = tempfile::tempdir().unwrap();
        let day = tmp.path().join("2026/12/22");
        std::fs::create_dir_all(&day).unwrap();
        // `event`: seconds after 10:00 of its reading, `written`: of the last line of the file.
        let session = |name: &str, used: f64, event: u64, written: u64| {
            let line = json!({"timestamp": format!("2026-12-22T10:{:02}:{:02}.120Z", event / 60, event % 60), "payload": {"rate_limits": {
                "primary": {"used_percent": used, "window_minutes": 300, "resets_at": now + 90_000}
            }}});
            let path = day.join(name);
            std::fs::write(&path, format!("{line}\n{{\"type\":\"other\"}}\n")).unwrap();
            let at = iso_seconds("2026-12-22T10:00:00Z").unwrap() + written;
            std::fs::File::options().write(true).open(&path).unwrap().set_modified(UNIX_EPOCH + std::time::Duration::from_secs(at)).unwrap();
        };
        session("rollout-a.jsonl", 20.0, 60, 900);
        session("rollout-b.jsonl", 55.0, 600, 601);
        session("rollout-c.jsonl", 40.0, 300, 300);
        let (windows, at) = rollout(tmp.path(), now).unwrap();
        assert_eq!(windows[0].used_percent, 55.0);
        assert_eq!(Some(at), iso_seconds("2026-12-22T10:10:00Z"));
    }

    #[test]
    fn live_answer_wins_over_older_rollout_and_newer_rollout_wins_until_next_poll() {
        let now = 1_798_000_000;
        let w = |label: &str, used: f64| Window { label: label.into(), used_percent: used, resets_at: now + 50_000, group: None };
        let ans = Answer::new(
            json!({
                "ordinaryUsageAllowed": true,
                "rateLimits": {
                    "primary": { "usedPercent": 12, "windowDurationMins": 300, "resetsAt": now + 18_000 },
                    "secondary": { "usedPercent": 2, "windowDurationMins": 10080, "resetsAt": now + 600_000 }
                }
            }),
            now,
        )
        .unwrap();

        // Older rollout with stale 100% loses to fresh live answer.
        let (wins, at) = merge(Some((vec![w("7d", 100.0)], now - 600)), Some(&ans), now);
        assert_eq!(at, Some(now));
        assert_eq!(wins.iter().map(|x| (x.label.as_str(), x.used_percent)).collect::<Vec<_>>(), [("5h", 12.0), ("7d", 2.0)]);

        // Newer rollout after the live poll wins until the next live poll.
        let (wins, at) = merge(Some((vec![w("5h", 25.0), w("7d", 4.0)], now + 30)), Some(&ans), now + 30);
        assert_eq!(at, Some(now + 30));
        assert_eq!(wins.iter().map(|x| (x.label.as_str(), x.used_percent)).collect::<Vec<_>>(), [("5h", 25.0), ("7d", 4.0)]);
    }
}
