//! Plan usage limits per harness. From live provider reads and local files:
//! - Claude Code passes `rate_limits` to the status line command. desk wraps
//!   the user's status line (see `STATUSLINE_SCRIPT`), saves that input to
//!   `state/<slug>.status` and then runs the user's own command unchanged.
//! - Codex writes `rate_limits` into `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`,
//!   and answers live via `codex app-server` (`account/rateLimits/read`), with no
//!   model and no tokens.
//!
//! A session only fetches limits when it works, so desk also asks Anthropic and
//! Codex themselves every few minutes (`account` / `codex_account`).
//! Antigravity is asked with its own `agy usage`. Gemini CLI tells its limit
//! only inside a conversation.

mod claude;
mod codex;
pub mod history;

pub use claude::Answer;
pub use codex::Answer as CodexAnswer;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const STATUSLINE_SCRIPT: &str = r#"#!/bin/sh
# Written by desk. Saves Claude Code's status line input (it carries the plan's
# rate limits) for desk, then runs your own status line command with it.
input=$(cat)
if [ -n "$DESK_SLUG" ] && [ -n "$DESK_STATE_DIR" ]; then
  tmp="$DESK_STATE_DIR/.$DESK_SLUG.status.$$"
  printf '%s' "$input" > "$tmp" && mv -f "$tmp" "$DESK_STATE_DIR/$DESK_SLUG.status"
fi
if [ -n "$DESK_STATUSLINE" ]; then
  printf '%s' "$input" | sh -c "$DESK_STATUSLINE"
fi
exit 0
"#;

/// `desk --desk-statusline`: what STATUSLINE_SCRIPT does, for Windows. Saves
/// the input, then runs the user's status line with the shell Claude Code
/// would use (Git Bash when installed, else PowerShell) and passes its output on.
pub fn run_statusline() {
    use std::io::{Read, Write};
    use std::process::Stdio;
    let mut input = String::new();
    let _ = std::io::stdin().read_to_string(&mut input);
    if let (Ok(slug), Ok(dir)) = (std::env::var("DESK_SLUG"), std::env::var("DESK_STATE_DIR"))
        && !slug.is_empty()
    {
        let dir = Path::new(&dir);
        let tmp = dir.join(format!(".{slug}.status.{}", std::process::id()));
        if std::fs::write(&tmp, &input).is_ok() {
            let _ = std::fs::rename(&tmp, dir.join(format!("{slug}.status")));
        }
    }
    let user = std::env::var("DESK_STATUSLINE").unwrap_or_default();
    if user.trim().is_empty() {
        return;
    }
    let mut cmd = if !cfg!(windows) {
        let mut c = crate::background::command("sh");
        c.args(["-c", &user]);
        c
    } else if let Some(bash) = git_bash_exe() {
        let mut c = crate::background::command(bash);
        c.args(["-c", &user]);
        c
    } else {
        let mut c = crate::background::command("powershell.exe");
        c.args(["-NoProfile", "-Command", &user]);
        c
    };
    if let Ok(mut child) = cmd.stdin(Stdio::piped()).stdout(Stdio::inherit()).spawn() {
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(input.as_bytes());
        }
        let _ = child.wait();
    }
}

pub fn git_bash_exe() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("CLAUDE_CODE_GIT_BASH_PATH") {
        return Some(PathBuf::from(p));
    }
    let program_files =
        std::env::var("ProgramFiles").unwrap_or_else(|_| r"C:\Program Files".into());
    let bash = Path::new(&program_files).join(r"Git\bin\bash.exe");
    bash.is_file()
        .then_some(bash)
        .or_else(|| crate::agents::which("bash"))
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Window {
    /// "5h" or "7d".
    pub label: String,
    pub used_percent: f64,
    /// Unix seconds.
    pub resets_at: u64,
    /// The models this limit is for, when it is not the account's general one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
}

impl Window {
    /// "7d", or "Gemini 7d" for the limit of one group of models.
    pub fn name(&self) -> String {
        self.group.as_ref().map_or_else(|| self.label.clone(), |g| format!("{g} {}", self.label))
    }
}

/// The windows that decide whether an account can work: the general ones, or, for an account that is limited per group
/// of models only, those of the group with the most room. A full limit of one model does not stop the account.
pub fn deciding(windows: &[Window]) -> Vec<&Window> {
    let general: Vec<&Window> = windows.iter().filter(|w| w.group.is_none()).collect();
    if !general.is_empty() {
        return general;
    }
    let peak = |of: &Window| windows.iter().filter(|w| w.group == of.group).map(|w| w.used_percent).fold(0.0, f64::max);
    let Some(freest) = windows.iter().min_by(|a, b| peak(a).total_cmp(&peak(b))) else { return Vec::new() };
    windows.iter().filter(|w| w.group == freest.group).collect()
}

/// Why there is no current reading of an account.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Problem {
    SignedOut,
    /// Claude Code renews its sign-in when a session works; desk never does.
    Expired,
    Unavailable,
    /// Nothing was written yet.
    NoReading,
    /// The program gives its limit only inside a conversation.
    NotShared,
    NoCli,
    OldCli,
}

/// What is known of one account's limits.
#[derive(Debug, Clone, Default)]
pub struct Read {
    pub windows: Vec<Window>,
    /// When the numbers were read, Unix seconds.
    pub checked_at: Option<u64>,
    pub problem: Option<Problem>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub agent: String,
    pub windows: Vec<Window>,
}

fn now() -> u64 {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    #[cfg(test)]
    let now = now + fake::LATER.get();
    now
}

/// The account and the clock of one test (each test runs in a thread of its own).
#[cfg(test)]
pub(crate) mod fake {
    use super::*;
    use std::cell::{Cell, RefCell};
    use std::collections::HashMap;

    thread_local! {
        /// Seconds added to the clock.
        pub static LATER: Cell<u64> = const { Cell::new(0) };
        /// What the account answers; None: the request fails.
        pub static ANSWER: RefCell<Option<Value>> = const { RefCell::new(None) };
        pub static ASKED: Cell<usize> = const { Cell::new(0) };
        /// What `agy usage` answers; None: there is no agy.
        pub static AGY: RefCell<Option<Value>> = const { RefCell::new(None) };
        /// What `codex app-server` (`account/rateLimits/read`) answers by default; None: no reading.
        pub static CODEX: RefCell<Option<Result<Value, Problem>>> = const { RefCell::new(None) };
        /// Per-account `CODEX_HOME` overrides for multi-account tests.
        pub static CODEX_BY_DIR: RefCell<HashMap<PathBuf, Result<Value, Problem>>> = RefCell::new(HashMap::new());
        pub static CODEX_ASKED: Cell<usize> = const { Cell::new(0) };
        /// Recorded `(codex_home, is_other)` live polls in this test.
        pub static CODEX_POLLS: RefCell<Vec<(PathBuf, bool)>> = const { RefCell::new(Vec::new()) };
        /// Per-test `forget_answers` counter so parallel tests do not invalidate each other's caches.
        pub static FORGET: Cell<u64> = const { Cell::new(0) };
    }

    pub fn answer(value: Option<Value>) {
        ANSWER.set(value);
    }

    pub fn codex_answer(value: Option<Result<Value, Problem>>) {
        CODEX.set(value);
    }

    pub fn codex_answer_for(dir: &Path, value: Result<Value, Problem>) {
        CODEX_BY_DIR.with_borrow_mut(|m| {
            m.insert(dir.to_path_buf(), value);
        });
    }

    pub(super) fn fetch_codex(dir: &Path, is_other: bool) -> Result<Value, Problem> {
        CODEX_ASKED.set(CODEX_ASKED.get() + 1);
        CODEX_POLLS.with_borrow_mut(|v| v.push((dir.to_path_buf(), is_other)));
        if let Some(res) = CODEX_BY_DIR.with_borrow(|m| m.get(dir).cloned()) {
            return res;
        }
        CODEX.with_borrow(Clone::clone).unwrap_or(Err(Problem::NoReading))
    }

    pub fn wait(secs: u64) {
        LATER.set(LATER.get() + secs);
    }

    pub fn clock() -> u64 {
        now()
    }

    /// A made-up login in the config folder of an account.
    pub fn login(config_dir: &Path) {
        std::fs::create_dir_all(config_dir).unwrap();
        let text = serde_json::json!({"claudeAiOauth": {"accessToken": "made-up", "expiresAt": u64::MAX / 2}}).to_string();
        std::fs::write(config_dir.join(".credentials.json"), text).unwrap();
    }

    /// The time as the account writes it.
    pub fn iso(secs: u64) -> String {
        chrono::DateTime::from_timestamp(secs as i64, 0).unwrap().to_rfc3339()
    }
}

pub fn usage(agents: &[String], state_dir: &Path, home: &Path) -> Vec<Usage> {
    let now = now();
    agents
        .iter()
        .filter_map(|a| {
            let windows = match a.as_str() {
                // The limits of single models are on the accounts screen: here one must not pass for the account's.
                "claude" => Some(claude(state_dir, home, None, now).windows.into_iter().filter(|w| w.group.is_none()).collect::<Vec<_>>())
                    .filter(|w| !w.is_empty()),
                "codex" => Some(codex(home, None, now).windows.into_iter().filter(|w| w.group.is_none()).collect::<Vec<_>>())
                    .filter(|w| !w.is_empty()),
                "agy" => agy_usage_json().and_then(|v| agy_windows(&v, now)),
                _ => None,
            }?;
            Some(Usage {
                agent: a.clone(),
                windows,
            })
        })
        .collect()
}

/// `agy usage --output-format json`: quota per model group. Each bucket reports what is left.
pub fn agy_usage_json() -> Option<Value> {
    agy_read().0.ok()
}

/// The last answer of `agy usage`, or why there is none, and when it was asked (Unix seconds).
#[cfg(not(test))]
fn agy_read() -> (Result<Value, Problem>, u64) {
    let mut cached = AGY_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((at, asked, value)) = cached.as_ref() {
        if at.elapsed() < std::time::Duration::from_secs(60) {
            return (value.clone(), *asked);
        }
    }
    let (value, asked) = (ask_agy(), now());
    *cached = Some((std::time::Instant::now(), asked, value.clone()));
    (value, asked)
}

#[cfg(not(test))]
type AgyCache = Option<(std::time::Instant, u64, Result<Value, Problem>)>;
#[cfg(not(test))]
static AGY_CACHE: std::sync::Mutex<AgyCache> = std::sync::Mutex::new(None);

#[cfg(test)]
fn agy_read() -> (Result<Value, Problem>, u64) {
    (fake::AGY.with_borrow(Clone::clone).ok_or(Problem::NoCli), now())
}

#[cfg(not(test))]
fn ask_agy() -> Result<Value, Problem> {
    // New usage subcommand is read-only and never opens a login browser. Never
    // fall back to print /usage: older versions can bill it as a model prompt.
    let exe = crate::agents::which("agy").ok_or(Problem::NoCli)?;
    let v = crate::routing_runtime::capture(&exe, &["--version"], std::time::Duration::from_secs(5)).ok_or(Problem::Unavailable)?;
    let version = v.split_whitespace().find_map(|s| crate::update::parse_version(s.trim_start_matches("v"))).ok_or(Problem::OldCli)?;
    if (version.major, version.minor, version.patch) < (1, 5, 22) {
        return Err(Problem::OldCli);
    }
    crate::routing_runtime::capture(&exe, &["usage", "--output-format", "json"], std::time::Duration::from_secs(30))
        .and_then(|text| serde_json::from_str(&text).ok())
        .ok_or(Problem::Unavailable)
}

/// The next reading asks the providers again, however fresh the last answer is.
pub fn forget_answers() {
    #[cfg(not(test))]
    {
        FORGET.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        *AGY_CACHE.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
    #[cfg(test)]
    fake::FORGET.set(fake::FORGET.get() + 1);
}

/// Quota buckets of `agy usage --output-format json` as (group, windows), a group being a
/// set of models that share a weekly and a 5-hour limit.
pub fn agy_groups(v: &Value, now: u64) -> Vec<(String, Vec<Window>)> {
    let groups = v.pointer("/command/data/groups").and_then(Value::as_array);
    groups
        .into_iter()
        .flatten()
        .filter_map(|g| {
            // "Gemini Models", "Claude and GPT models".
            let name = g.get("name")?.as_str()?;
            let name = name.strip_suffix(" Models").or_else(|| name.strip_suffix(" models")).unwrap_or(name).to_string();
            let w: Vec<Window> = g
                .get("buckets")?
                .as_array()?
                .iter()
                .filter_map(|b| {
                    let label = match b.get("window")?.as_str()? {
                        "5h" => "5h",
                        "weekly" => "7d",
                        _ => return None,
                    };
                    if b.get("disabled").and_then(Value::as_bool) == Some(true) { return None; }
                    let fraction = b.get("remaining_fraction")?.as_f64()?;
                    if !fraction.is_finite() { return None; }
                    let used = ((1.0 - fraction) * 100.0).clamp(0.0, 100.0);
                    // An untouched bucket has no reset time: keep `0` so no reset time is invented.
                    // An explicit past reset time means the reading is expired and must not be shown as current.
                    let at = match b.get("reset_time").and_then(Value::as_str).and_then(iso_seconds) {
                        Some(t) if t > now => t,
                        Some(_) => return None,
                        None => 0,
                    };
                    Some(Window { label: label.into(), used_percent: used, resets_at: at, group: Some(name.clone()) })
                })
                .collect();
            Some((name, w))
        })
        .collect()
}

/// The worst group per window label, for where there is room for one number each.
pub fn agy_windows(v: &Value, now: u64) -> Option<Vec<Window>> {
    let mut worst: Vec<Window> = vec![];
    for (_, ws) in agy_groups(v, now) {
        for w in ws.into_iter().map(|w| Window { group: None, ..w }) {
            match worst.iter_mut().find(|x| x.label == w.label) {
                Some(x) if x.used_percent >= w.used_percent => {}
                Some(x) => *x = w,
                None => worst.push(w),
            }
        }
    }
    worst.sort_by(|a, b| a.label.cmp(&b.label));
    (!worst.is_empty()).then_some(worst)
}

/// Spent groups of Antigravity as router keys (`agy/gemini`, `agy/other`).
pub fn agy_spent(v: &Value, now: u64) -> std::collections::BTreeMap<String, String> {
    let mut out = std::collections::BTreeMap::new();
    for (name, ws) in agy_groups(v, now) {
        if let Some(w) = ws.iter().find(|w| w.used_percent >= 99.5) {
            let key = if name.to_ascii_lowercase().contains("gemini") { "agy/gemini" } else { "agy/other" };
            out.insert(key.to_string(), format!("{} window full", w.label));
        }
    }
    out
}

#[cfg(not(test))]
const USAGE_URL: &str = "https://api.anthropic.com/api/oauth/usage";
/// Seconds of the wall clock, so that the sleep of the computer counts too. With the screens reading every minute,
/// what they show is at most 5 minutes old.
const ACCOUNT_EVERY: u64 = 4 * 60;
/// How soon Desk looks again for a login that was not there.
const LOGIN_EVERY: u64 = 5;
/// Counts `forget_answers`, so that an account asked before it is asked again.
#[cfg(not(test))]
static FORGET: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn forget_count() -> u64 {
    #[cfg(not(test))]
    {
        FORGET.load(std::sync::atomic::Ordering::SeqCst)
    }
    #[cfg(test)]
    {
        fake::FORGET.get()
    }
}

/// The config folder of the default Claude account.
fn default_config_dir(home: &Path) -> PathBuf {
    let own = (!cfg!(test)).then(|| std::env::var_os("CLAUDE_CONFIG_DIR")).flatten();
    own.map_or_else(|| home.join(".claude"), PathBuf::from)
}

/// The config folder of the default Codex account.
fn default_codex_dir(home: &Path) -> PathBuf {
    let own = (!cfg!(test)).then(|| std::env::var_os("CODEX_HOME")).flatten().filter(|v| !v.is_empty());
    own.map_or_else(|| home.join(".codex"), PathBuf::from)
}

/// The keychain item of the login of another config folder, as Claude Code names it: with the first 8 hex
/// characters of the SHA-256 of `CLAUDE_CONFIG_DIR`.
pub fn keychain_service(config_dir: Option<&Path>) -> String {
    let Some(dir) = config_dir else { return "Claude Code-credentials".into() };
    use sha2::{Digest, Sha256};
    let dir = dir.to_string_lossy();
    let hash = Sha256::digest(dir.trim_end_matches('/').as_bytes());
    let hex: String = hash.iter().take(4).map(|b| format!("{b:02x}")).collect();
    format!("Claude Code-credentials-{hex}")
}

/// Claude Code's login: the access token while it is valid. desk never
/// refreshes it (that would rotate the refresh token under Claude Code).
fn claude_token(home: &Path, config_dir: Option<&Path>, now: u64) -> Result<String, Problem> {
    let json = if cfg!(target_os = "macos") && !cfg!(test) {
        let out = crate::background::command("/usr/bin/security")
            .args(["find-generic-password", "-s", &keychain_service(config_dir), "-w"])
            .output()
            .ok();
        out.filter(|o| o.status.success()).map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
    } else {
        None
    }
    .or_else(|| {
        let dir = config_dir.map_or_else(|| default_config_dir(home), Path::to_path_buf);
        std::fs::read_to_string(dir.join(".credentials.json")).ok()
    })
    .ok_or(Problem::SignedOut)?;
    let creds: Value = serde_json::from_str(&json).map_err(|_| Problem::SignedOut)?;
    token_from(&creds, now).ok_or(if creds.get("claudeAiOauth").is_some() { Problem::Expired } else { Problem::SignedOut })
}

pub fn token_from(creds: &Value, now: u64) -> Option<String> {
    let o = creds.get("claudeAiOauth")?;
    let expires_ms = o.get("expiresAt")?.as_u64()?;
    // A minute's margin: a token about to expire gets a 401 anyway.
    (expires_ms / 1000 > now + 60).then(|| o.get("accessToken")?.as_str().map(str::to_string))?
}

/// GET the usage with `curl` (on every system desk supports); the token goes
/// in on stdin, never on the command line where other programs could see it.
#[cfg(not(test))]
fn fetch_account(token: &str) -> Option<Value> {
    use std::io::Write;
    use std::process::Stdio;
    let mut cmd = crate::background::command("curl");
    cmd.args(["-sS", "--fail", "--max-time", "10", "-H", "@-", USAGE_URL])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = cmd.spawn().ok()?;
    let headers = format!("Authorization: Bearer {token}\nanthropic-beta: oauth-2025-04-20\nAccept: application/json\n");
    child.stdin.take()?.write_all(headers.as_bytes()).ok()?;
    let out = child.wait_with_output().ok()?;
    out.status.success().then(|| serde_json::from_slice(&out.stdout).ok())?
}

// Production polling must never run from the isolated test suite.
#[cfg(test)]
fn fetch_account(_token: &str) -> Option<Value> {
    fake::ASKED.set(fake::ASKED.get() + 1);
    fake::ANSWER.with_borrow(Clone::clone)
}

/// "2026-10-26T10:09:59.519952+00:00" (UTC, as the API sends it) -> Unix seconds.
pub fn iso_seconds(s: &str) -> Option<u64> {
    let (date, time) = s.split_once('T')?;
    let mut d = date.split('-').map(|x| x.parse::<i64>().ok());
    let (y, m, day) = (d.next()??, d.next()??, d.next()??);
    let hms = &time[..time.find(|c: char| c != ':' && !c.is_ascii_digit()).unwrap_or(time.len())];
    let mut t = hms.split(':').map(|x| x.parse::<i64>().ok());
    let (h, min, sec) = (t.next()??, t.next()??, t.next().flatten().unwrap_or(0));
    let offset = time.rfind(['+', '-']).filter(|&i| i >= 8).map_or(0, |i| {
        let sign = if &time[i..=i] == "-" { -1 } else { 1 };
        let mut o = time[i + 1..].split(':').map(|x| x.parse::<i64>().unwrap_or(0));
        sign * (o.next().unwrap_or(0) * 3600 + o.next().unwrap_or(0) * 60)
    });
    // Days from the civil date (Howard Hinnant's algorithm).
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    u64::try_from(days * 86_400 + h * 3600 + min * 60 + sec - offset).ok()
}

/// The last answer of the account, asked for at most every few minutes (also after a failure, which keeps the answer
/// before it), and why the last question got none. `config_dir` None is the default login; another account passes its
/// folder.
fn account(home: &Path, config_dir: Option<&Path>, now: u64) -> (Option<Answer>, Option<Problem>) {
    use std::collections::HashMap;
    use std::sync::Mutex;
    /// When it was asked last, its last good answer and why the last question got none.
    type Cache = HashMap<PathBuf, ((u64, u64), Option<Answer>, Option<Problem>)>;
    static LAST: Mutex<Option<Cache>> = Mutex::new(None);
    let mut guard = LAST.lock().unwrap_or_else(|e| e.into_inner());
    let last = guard.get_or_insert_with(HashMap::new);
    let key = config_dir.map_or_else(|| home.join(".claude"), Path::to_path_buf);
    let asks = forget_count();
    // Without a login nobody was asked: Desk only looked for it here, and the person may have just signed in.
    let every = |problem: &Option<Problem>| if matches!(problem, Some(Problem::SignedOut | Problem::Expired)) { LOGIN_EVERY } else { ACCOUNT_EVERY };
    if last.get(&key).is_none_or(|((at, forgot), _, problem)| at.abs_diff(now) >= every(problem) || *forgot != asks) {
        let got = claude_token(home, config_dir, now)
            .and_then(|t| fetch_account(&t).and_then(|v| Answer::new(v, now)).ok_or(Problem::Unavailable));
        let known = last.remove(&key).and_then(|(_, answer, _)| answer);
        let (answer, problem) = match got {
            Ok(answer) => (Some(answer), None),
            Err(problem) => (known, Some(problem)),
        };
        last.insert(key.clone(), ((now, asks), answer, problem));
    }
    last.get(&key).map_or((None, None), |(_, answer, problem)| (answer.clone(), *problem))
}

/// The last answer of a Claude account; see `account` for how often it is asked.
pub fn claude_answer(dir: &Path, is_default: bool, home: &Path) -> Option<Answer> {
    account(home, (!is_default).then_some(dir), now()).0
}

/// The last live answer of a Codex account (`codex app-server` `account/rateLimits/read`), asked at most every few
/// minutes per `CODEX_HOME`. On a failure the previous good answer is kept.
fn codex_account(home: &Path, config_dir: Option<&Path>, now: u64) -> (Option<CodexAnswer>, Option<Problem>) {
    use std::collections::HashMap;
    use std::sync::Mutex;
    type Cache = HashMap<PathBuf, ((u64, u64), Option<CodexAnswer>, Option<Problem>)>;
    static LAST: Mutex<Option<Cache>> = Mutex::new(None);
    let mut guard = LAST.lock().unwrap_or_else(|e| e.into_inner());
    let last = guard.get_or_insert_with(HashMap::new);
    let key = config_dir.map_or_else(|| default_codex_dir(home), Path::to_path_buf);
    let asks = forget_count();
    // A login writes this file. Only its time is read: asking Codex itself starts a program.
    let signed_in_after = |at: u64| std::fs::metadata(key.join("auth.json")).and_then(|m| m.modified()).ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok()).is_some_and(|t| t.as_secs() > at);
    if last.get(&key).is_none_or(|((at, forgot), _, problem)| {
        at.abs_diff(now) >= ACCOUNT_EVERY || *forgot != asks || (*problem == Some(Problem::SignedOut) && signed_in_after(*at))
    }) {
        let got = codex::fetch(&key, config_dir.is_some())
            .and_then(|v| CodexAnswer::new(v, now).ok_or(Problem::NoReading));
        let known = last.remove(&key).and_then(|(_, answer, _)| answer);
        let (answer, problem) = match got {
            Ok(answer) => (Some(answer), None),
            Err(problem) => (known, Some(problem)),
        };
        last.insert(key.clone(), ((now, asks), answer, problem));
    }
    last.get(&key).map_or((None, None), |(_, answer, problem)| (answer.clone(), *problem))
}

/// The last live answer of a Codex account; see `codex_account` for how often it is asked.
pub fn codex_answer(dir: &Path, is_default: bool, home: &Path) -> Option<CodexAnswer> {
    codex_account(home, (!is_default).then_some(dir), now()).0
}

/// What is known of one account folder's limits (see `accounts.rs`).
pub fn account_usage(agent: &str, dir: &Path, is_default: bool, state_dir: &Path, home: &Path) -> Read {
    let now = now();
    let only = |problem| Read { problem: Some(problem), ..Read::default() };
    match agent {
        "claude" => claude(state_dir, home, (!is_default).then_some(dir), now),
        "codex" => codex(home, (!is_default).then_some(dir), now),
        "agy" => match agy_read() {
            (Ok(v), at) => {
                let windows: Vec<Window> = agy_groups(&v, now).into_iter().flat_map(|(_, w)| w).collect();
                let problem = windows.is_empty().then_some(Problem::Unavailable);
                Read { checked_at: (!windows.is_empty()).then_some(at), windows, problem }
            }
            (Err(problem), _) => only(problem),
        },
        "gemini" => only(if crate::agents::which("gemini").is_some() { Problem::NotShared } else { Problem::NoCli }),
        _ => Read::default(),
    }
}

pub fn usage_for_account(
    agent: &str,
    dir: &Path,
    is_default: bool,
    state_dir: &Path,
    home: &Path,
) -> Option<Vec<Window>> {
    Some(account_usage(agent, dir, is_default, state_dir, home).windows).filter(|w| !w.is_empty())
}

/// The limits of a Claude account: its own answer, and what its sessions have learned since then (see `claude.rs`).
/// `other`: the config folder of an account that is not the default one.
fn claude(state_dir: &Path, home: &Path, other: Option<&Path>, now: u64) -> Read {
    use std::collections::HashMap;
    use std::sync::Mutex;
    static FILES: Mutex<Option<HashMap<PathBuf, claude::Files>>> = Mutex::new(None);
    // Before the question: what the files say by then is older than the answer.
    let mut files = FILES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get_or_insert_with(HashMap::new)
        .entry(state_dir.to_path_buf())
        .or_default()
        .look(state_dir, now);
    let own = other.map_or_else(|| default_config_dir(home), Path::to_path_buf);
    files.retain(|r| r.config_dir.as_ref().map_or(other.is_none(), |dir| *dir == own));
    let (answer, problem) = account(home, other, now);
    let (windows, checked_at) = claude::merge(&files, answer.as_ref(), now);
    // One failed question after good answers is not worth a word.
    let problem = problem.filter(|_| answer.is_none_or(|a| now.saturating_sub(a.at) > 3 * ACCOUNT_EVERY));
    Read { windows, checked_at, problem }
}

/// Per window label, the latest of readings whose age is not known: usage in a
/// window mostly grows, and a reset moves `resets_at` on by hours. So the later
/// window wins, and in the same one (reset times differ by rounding only) the
/// higher share. A limit reset before its time breaks this rule, so readings
/// with a known age go through `claude::merge`. 5h comes before 7d.
pub fn freshest(readings: impl IntoIterator<Item = Vec<Window>>) -> Vec<Window> {
    let mut out: Vec<Window> = Vec::new();
    for w in readings.into_iter().flatten() {
        match out.iter_mut().find(|o| o.label == w.label) {
            Some(o)
                if if w.resets_at.abs_diff(o.resets_at) < 3600 {
                    w.used_percent > o.used_percent
                } else {
                    w.resets_at > o.resets_at
                } =>
            {
                *o = w
            }
            Some(_) => {}
            None => out.push(w),
        }
    }
    out.sort_by_key(|w| if w.label == "5h" { 0 } else { 1 });
    out
}

pub fn claude_windows(status: &Value, now: u64) -> Option<Vec<Window>> {
    let rl = status.get("rate_limits")?;
    let w: Vec<Window> = [("five_hour", "5h"), ("seven_day", "7d")]
        .iter()
        .filter_map(|(key, label)| {
            let x = rl.get(key)?;
            window(
                label,
                x.get("used_percentage")?.as_f64()?,
                x.get("resets_at")?,
                now,
            )
        })
        .collect();
    (!w.is_empty()).then_some(w)
}

/// The limits of a Codex account: live `account/rateLimits/read` combined with its newest rollout file.
fn codex(home: &Path, other: Option<&Path>, now: u64) -> Read {
    let dir = other.map_or_else(|| default_codex_dir(home), Path::to_path_buf);
    let rollout = codex::rollout(&dir.join("sessions"), now);
    let (answer, problem) = codex_account(home, other, now);
    let (windows, checked_at) = codex::merge(rollout, answer.as_ref(), now);
    let problem = if windows.is_empty() {
        problem.or(Some(Problem::NoReading))
    } else if let Some(a) = answer.as_ref() {
        problem.filter(|_| now.saturating_sub(a.at) > 3 * ACCOUNT_EVERY)
    } else {
        problem.filter(|p| matches!(p, Problem::SignedOut))
    };
    Read { windows, checked_at, problem }
}

pub fn codex_windows(rl: &Value, now: u64) -> Option<Vec<Window>> {
    let mut w: Vec<(u64, Window)> = ["primary", "secondary"]
        .iter()
        .filter_map(|key| {
            let x = rl.get(key)?;
            let minutes = x.get("window_minutes")?.as_u64().filter(|&m| m > 0)?;
            let label = if minutes < 60 {
                format!("{minutes}m")
            } else if minutes <= 24 * 60 {
                format!("{}h", minutes / 60)
            } else {
                format!("{}d", minutes / (24 * 60))
            };
            Some((
                minutes,
                window(
                    &label,
                    x.get("used_percent")?.as_f64()?,
                    x.get("resets_at")?,
                    now,
                )?,
            ))
        })
        .collect();
    w.sort_by_key(|(minutes, _)| *minutes);
    let w: Vec<Window> = w.into_iter().map(|(_, win)| win).collect();
    (!w.is_empty()).then_some(w)
}

/// A window whose reset time has passed no longer says anything: skip it.
fn window(label: &str, used: f64, resets_at: &Value, now: u64) -> Option<Window> {
    let resets_at = resets_at
        .as_u64()
        .or_else(|| resets_at.as_f64().map(|f| f as u64))?;
    (resets_at > now).then(|| Window {
        label: label.to_string(),
        used_percent: used,
        resets_at,
        group: None,
    })
}

/// The user's own status line command from ~/.claude/settings.json. desk's
/// `--settings` replaces it, so the wrapper runs it. A project's
/// `.claude/settings*.json` is not followed: desk would run a command chosen
/// by whoever wrote that repository.
pub fn user_statusline(home: &Path) -> Option<String> {
    let text = std::fs::read_to_string(home.join(".claude/settings.json")).ok()?;
    let v: Value = serde_json::from_str(&text).ok()?;
    let sl = v.get("statusLine")?;
    (sl.get("type")?.as_str()? == "command")
        .then(|| sl.get("command")?.as_str().map(str::to_string))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn claude_rate_limits_from_status_line_input() {
        let v = json!({"model": {}, "rate_limits": {
            "five_hour": {"used_percentage": 42.5, "resets_at": 2000},
            "seven_day": {"used_percentage": 18, "resets_at": 999}
        }});
        let w = claude_windows(&v, 1000).unwrap();
        assert_eq!(w.len(), 1, "expired 7d window dropped");
        assert_eq!(w[0].label, "5h");
        assert_eq!(w[0].used_percent, 42.5);
        assert!(claude_windows(&json!({"model": {}}), 0).is_none());
    }

    #[test]
    fn codex_rate_limits_from_rollout_event() {
        let rl = json!({"primary": {"used_percent": 23.0, "window_minutes": 300, "resets_at": 5000},
                        "secondary": {"used_percent": 4.0, "window_minutes": 10080, "resets_at": 9000}});
        let w = codex_windows(&rl, 1000).unwrap();
        assert_eq!(w[0].label, "5h");
        assert_eq!(w[1].label, "7d");
        assert_eq!(w[1].used_percent, 4.0);
    }

    #[test]
    fn reads_newest_codex_rollout_and_status_files() {
        let tmp = tempfile::tempdir().unwrap();
        let day = tmp.path().join(".codex/sessions/2026/10/25");
        std::fs::create_dir_all(&day).unwrap();
        let line = json!({"type": "event_msg", "payload": {"type": "token_count", "rate_limits":
            {"primary": {"used_percent": 7.0, "window_minutes": 300, "resets_at": u64::MAX / 2}}}});
        std::fs::write(
            day.join("rollout-a.jsonl"),
            format!("{{}}\n{line}\n{{\"x\":1}}\n"),
        )
        .unwrap();
        let state = tmp.path().join("state");
        std::fs::create_dir_all(&state).unwrap();
        std::fs::write(
            state.join("p-1.status"),
            json!({"rate_limits": {"five_hour": {"used_percentage": 50, "resets_at": u64::MAX / 2}}}).to_string(),
        )
        .unwrap();
        let u = usage(
            &["claude".into(), "codex".into(), "shell".into()],
            &state,
            tmp.path(),
        );
        assert_eq!(u.len(), 2);
        assert_eq!(u[0].windows[0].used_percent, 50.0);
        assert_eq!(u[1].windows[0].used_percent, 7.0);
    }

    #[test]
    fn usage_per_account_folder() {
        let tmp = tempfile::tempdir().unwrap();
        let day = tmp.path().join("acc2/sessions/2026/10/25");
        std::fs::create_dir_all(&day).unwrap();
        let line = json!({"payload": {"rate_limits":
            {"primary": {"used_percent": 33.0, "window_minutes": 300, "resets_at": u64::MAX / 2}}}});
        std::fs::write(day.join("rollout-a.jsonl"), format!("{line}\n")).unwrap();
        let w = usage_for_account("codex", &tmp.path().join("acc2"), false, tmp.path(), tmp.path()).unwrap();
        assert_eq!(w[0].used_percent, 33.0);
        // Another folder has no sessions: no reading, not the first account's.
        assert!(usage_for_account("codex", &tmp.path().join("acc3"), false, tmp.path(), tmp.path()).is_none());
        // A Claude account folder without a login has no reading either.
        assert!(usage_for_account("claude", &tmp.path().join("acc4"), false, tmp.path(), tmp.path()).is_none());
    }

    #[test]
    fn idle_sessions_old_limits_lose_to_fresh_ones() {
        let w = |label: &str, used: f64, resets_at: u64| Window { label: label.into(), used_percent: used, resets_at, group: None };
        let got = freshest([
            vec![w("7d", 75.0, 9000)],                // idle since this morning
            vec![w("5h", 13.0, 30_000), w("7d", 80.0, 9000)], // working now
            vec![w("5h", 40.0, 12_000)],              // before the last 5h reset
            vec![w("7d", 76.0, 9000)],
        ]);
        assert_eq!(got, vec![w("5h", 13.0, 30_000), w("7d", 80.0, 9000)]);
        assert!(freshest(Vec::<Vec<Window>>::new()).is_empty());
        // Same window, reset times rounded differently: the higher share wins.
        let got = freshest([vec![w("7d", 80.0, 9000)], vec![w("7d", 84.0, 8999)]]);
        assert_eq!(got, vec![w("7d", 84.0, 8999)]);
    }

    /// A default account with a made-up login, and the files its sessions write.
    struct Desk {
        dir: tempfile::TempDir,
        week: u64,
    }

    impl Desk {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            fake::login(&dir.path().join(".claude"));
            std::fs::create_dir_all(dir.path().join("state")).unwrap();
            Self { dir, week: fake::clock() + 4 * 86_400 }
        }

        /// What the status line of a session writes every 10 seconds, also while the session is idle.
        fn session(&self, slug: &str, used: f64) {
            let text = json!({"rate_limits": {"seven_day": {"used_percentage": used, "resets_at": self.week}}}).to_string();
            std::fs::write(self.dir.path().join(format!("state/{slug}.status")), text).unwrap();
        }

        fn account(&self, used: f64) {
            fake::answer(Some(json!({"five_hour": null, "seven_day": {"utilization": used, "resets_at": fake::iso(self.week)}})));
        }

        /// The used share of the week, as every screen gets it.
        fn week(&self) -> Option<f64> {
            let of = |w: Vec<Window>| w.into_iter().find(|w| w.label == "7d").map(|w| w.used_percent);
            let (state, home) = (self.dir.path().join("state"), self.dir.path());
            let account = usage_for_account("claude", &home.join(".claude"), true, &state, home).and_then(of);
            let agent = usage(&["claude".into()], &state, home).pop().and_then(|u| of(u.windows));
            assert_eq!(account, agent, "both ways to read the limit agree");
            account
        }
    }

    #[test]
    fn a_limit_reset_before_its_time_shows_within_five_minutes() {
        let desk = Desk::new();
        desk.session("idle", 98.0);
        desk.account(98.0);
        assert_eq!(desk.week(), Some(98.0));
        // The owner resets the limit by hand: the time of the next reset stays, the idle session repeats its old number.
        desk.account(2.0);
        // Asked every 4 minutes: with screens that read every minute, the number is at most 5 minutes old.
        fake::wait(239);
        desk.session("idle", 98.0);
        assert_eq!((desk.week(), fake::ASKED.get()), (Some(98.0), 1), "the account is not asked at every read");
        fake::wait(1);
        assert_eq!((desk.week(), fake::ASKED.get()), (Some(2.0), 2));
        // A session that works now is newer than the answer, the idle one is not.
        fake::wait(60);
        desk.session("idle", 98.0);
        desk.session("works", 3.0);
        assert_eq!((desk.week(), fake::ASKED.get()), (Some(3.0), 2));
    }

    #[test]
    fn a_reset_limit_without_a_next_reset_time_is_unused() {
        let desk = Desk::new();
        desk.session("idle", 98.0);
        fake::answer(Some(json!({"five_hour": null, "seven_day": {"utilization": 0.0, "resets_at": null}})));
        assert_eq!(desk.week(), Some(0.0));
        fake::wait(60);
        desk.session("works", 1.0);
        assert_eq!(desk.week(), Some(1.0), "the first work opens the window");
    }

    #[test]
    fn a_failed_question_keeps_the_last_answer() {
        let desk = Desk::new();
        desk.session("idle", 98.0);
        desk.account(2.0);
        assert_eq!(desk.week(), Some(2.0));
        for answer in [None, Some(json!({"error": "overloaded"}))] {
            fake::answer(answer);
            fake::wait(300);
            desk.session("idle", 98.0);
            assert_eq!(desk.week(), Some(2.0));
        }
        assert_eq!(fake::ASKED.get(), 3);
        // A session that worked since then knows better.
        fake::wait(60);
        desk.session("works", 5.0);
        assert_eq!(desk.week(), Some(5.0));
    }

    #[test]
    fn without_any_answer_the_session_that_changed_last_decides() {
        let desk = Desk::new();
        fake::answer(None);
        desk.session("idle", 98.0);
        desk.session("works", 97.0);
        assert_eq!(desk.week(), Some(98.0), "nobody knows yet which one is newer");
        fake::wait(60);
        desk.session("idle", 98.0);
        desk.session("works", 1.0);
        assert_eq!(desk.week(), Some(1.0));
        fake::wait(60);
        assert_eq!(desk.week(), Some(1.0));
    }

    /// A status line as Claude Code writes it: how long the session runs, the reply time it spent, its conversation.
    fn status(week: u64, used: f64, running_ms: u64, api_ms: u64, transcript: &Path) -> String {
        json!({"transcript_path": transcript, "cost": {"total_duration_ms": running_ms, "total_api_duration_ms": api_ms},
            "rate_limits": {"seven_day": {"used_percentage": used, "resets_at": week}}}).to_string()
    }

    #[test]
    fn a_fresh_start_without_an_answer_takes_the_newest_reading_not_the_highest() {
        let desk = Desk::new();
        fake::answer(None);
        let none = desk.dir.path().join(".claude/projects/p/none.jsonl");
        let write = |slug: &str, text: String| std::fs::write(desk.dir.path().join(format!("state/{slug}.status")), text).unwrap();
        // Started two hours ago and never answered: its number is from then.
        write("idle", status(desk.week, 97.0, 2 * 3_600_000, 0, &none));
        write("new", status(desk.week, 7.0, 60_000, 0, &none));
        assert_eq!(desk.week(), Some(7.0));
    }

    #[test]
    fn the_last_reply_of_a_long_session_dates_its_reading() {
        let desk = Desk::new();
        fake::answer(None);
        let talk = desk.dir.path().join(".claude/projects/p/talk.jsonl");
        std::fs::create_dir_all(talk.parent().unwrap()).unwrap();
        let reply = |ago: u64| json!({"type": "assistant", "timestamp": fake::iso(fake::clock() - ago), "message": {"model": "claude-x"}}).to_string();
        // The line Claude Code writes itself when a limit stops it is no reply.
        let own = json!({"type": "assistant", "timestamp": fake::iso(fake::clock()), "message": {"model": "<synthetic>"}}).to_string();
        std::fs::write(&talk, format!("{}\n{own}\n{{\"type\":\"user\"}}\n", reply(120))).unwrap();
        let write = |slug: &str, text: String| std::fs::write(desk.dir.path().join(format!("state/{slug}.status")), text).unwrap();
        write("long", status(desk.week, 9.0, 40 * 3_600_000, 5000, &talk));
        write("idle", status(desk.week, 97.0, 3_600_000, 0, &desk.dir.path().join(".claude/projects/p/none.jsonl")));
        assert_eq!(desk.week(), Some(9.0));
    }

    #[test]
    fn each_account_reads_only_its_own_sessions() {
        let desk = Desk::new();
        fake::answer(None);
        let home = desk.dir.path().to_path_buf();
        let other = home.join(".claude-two");
        let write = |slug: &str, dir: &Path, used: f64| {
            let text = status(desk.week, used, 60_000, 0, &dir.join("projects/p/a.jsonl"));
            std::fs::write(home.join(format!("state/{slug}.status")), text).unwrap();
        };
        write("main", &home.join(".claude"), 7.0);
        write("two", &other, 100.0);
        assert_eq!(desk.week(), Some(7.0));
        let of_two = usage_for_account("claude", &other, false, &home.join("state"), &home).unwrap();
        assert_eq!(of_two.iter().map(|w| (w.label.as_str(), w.used_percent)).collect::<Vec<_>>(), [("7d", 100.0)]);
    }

    #[test]
    fn the_refresh_button_asks_again_and_a_card_says_why_it_has_no_reading() {
        let desk = Desk::new();
        let (state, home) = (desk.dir.path().join("state"), desk.dir.path());
        let read = |dir: &Path, default: bool| account_usage("claude", dir, default, &state, home);
        desk.account(98.0);
        assert_eq!(desk.week(), Some(98.0));
        desk.account(2.0);
        fake::wait(30);
        forget_answers();
        let before = fake::clock();
        assert_eq!(desk.week(), Some(2.0));
        // The clock may pass a second meanwhile.
        assert!(read(&home.join(".claude"), true).checked_at.is_some_and(|at| (before..=fake::clock()).contains(&at)));
        let out = read(&home.join(".claude-out"), false);
        assert_eq!((out.problem, out.windows.len(), out.checked_at), (Some(Problem::SignedOut), 0, None));
        let old = home.join(".claude-old");
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join(".credentials.json"), r#"{"claudeAiOauth":{"accessToken":"made-up","expiresAt":1}}"#).unwrap();
        assert_eq!(read(&old, false).problem, Some(Problem::Expired));
    }

    #[test]
    fn an_account_signed_in_a_moment_ago_is_not_signed_out_any_more() {
        let desk = Desk::new();
        let (state, home) = (desk.dir.path().join("state"), desk.dir.path());
        let read = |agent: &str, dir: &Path| account_usage(agent, dir, false, &state, home).problem;
        let claude = home.join(".claude-new");
        assert_eq!(read("claude", &claude), Some(Problem::SignedOut));
        fake::login(&claude);
        desk.account(2.0);
        fake::wait(LOGIN_EVERY);
        assert_eq!(read("claude", &claude), None);

        let codex = home.join(".codex-new");
        std::fs::create_dir_all(&codex).unwrap();
        fake::codex_answer_for(&codex, Err(Problem::SignedOut));
        assert_eq!(read("codex", &codex), Some(Problem::SignedOut));
        fake::wait(LOGIN_EVERY);
        // Nothing was signed in: Codex is not started again.
        assert_eq!(read("codex", &codex), Some(Problem::SignedOut));
        assert_eq!(fake::CODEX_ASKED.get(), 1);
        let later = UNIX_EPOCH + std::time::Duration::from_secs(fake::clock() + 5);
        std::fs::File::create(codex.join("auth.json")).unwrap().set_modified(later).unwrap();
        fake::codex_answer_for(&codex, Err(Problem::NoReading));
        assert_eq!(read("codex", &codex), Some(Problem::NoReading));
        assert_eq!(fake::CODEX_ASKED.get(), 2);
    }

    #[test]
    fn another_folder_has_a_keychain_item_of_its_own() {
        assert_eq!(keychain_service(None), "Claude Code-credentials");
        // `printf %s /Users/k/.claude-work | shasum -a 256` starts with 0df09abf.
        assert_eq!(keychain_service(Some(Path::new("/Users/k/.claude-work/"))), "Claude Code-credentials-0df09abf");
    }

    #[test]
    fn antigravity_shows_both_windows_of_both_model_groups() {
        let tmp = tempfile::tempdir().unwrap();
        let bucket = |window: &str, left: f64| json!({"window": window, "remaining_fraction": left, "reset_time": fake::iso(fake::clock() + 3600)});
        fake::AGY.set(Some(json!({"command": {"data": {"groups": [
            {"name": "Gemini Models", "buckets": [bucket("weekly", 0.0), bucket("5h", 0.91)]},
            {"name": "Claude and GPT models", "buckets": [{"window": "weekly", "remaining_fraction": 1}, {"window": "5h", "remaining_fraction": 1}]},
        ]}}})));
        let windows = usage_for_account("agy", tmp.path(), true, tmp.path(), tmp.path()).unwrap();
        let got: Vec<_> = windows.iter().map(|w| format!("{} {:.0}", w.name(), w.used_percent)).collect();
        assert_eq!(got, ["Gemini 7d 100", "Gemini 5h 9", "Claude and GPT 7d 0", "Claude and GPT 5h 0"]);
        // The other group has room, so the account does.
        assert!(deciding(&windows).iter().all(|w| w.used_percent == 0.0 && w.group.as_deref() == Some("Claude and GPT")));
        // Where there is one number per window, the worst group counts.
        let worst = usage(&["agy".into()], tmp.path(), tmp.path()).pop().unwrap().windows;
        assert_eq!(worst.iter().map(|w| (w.name(), w.used_percent.round())).collect::<Vec<_>>(), [("5h".to_string(), 9.0), ("7d".to_string(), 100.0)]);
        fake::AGY.set(None);
        assert_eq!(account_usage("agy", tmp.path(), true, tmp.path(), tmp.path()).problem, Some(Problem::NoCli));
    }

    #[test]
    fn a_session_of_another_account_does_not_pass_for_this_one() {
        let desk = Desk::new();
        desk.account(2.0);
        assert_eq!(desk.week(), Some(2.0));
        fake::wait(60);
        let text = json!({"rate_limits": {"seven_day": {"used_percentage": 90, "resets_at": desk.week + 86_400}}}).to_string();
        std::fs::write(desk.dir.path().join("state/other.status"), text).unwrap();
        assert_eq!(desk.week(), Some(2.0));
    }

    #[test]
    fn reads_the_account_usage_answer() {
        assert_eq!(iso_seconds("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(iso_seconds("2026-10-26T10:09:59.519952+00:00"), Some(1_793_009_399));
        assert_eq!(iso_seconds("2026-10-26T12:09:59+02:00"), Some(1_793_009_399));
        assert_eq!(iso_seconds("nonsense"), None);
        let v = json!({
            "five_hour": {"utilization": 12.0, "resets_at": "2026-10-26T10:09:59.519952+00:00"},
            "seven_day": {"utilization": 84.0, "resets_at": "2026-10-28T02:59:59.519975+00:00"},
            "seven_day_opus": null
        });
        let w = Answer::new(v, 1_792_960_000).unwrap().windows(1_792_960_000);
        assert_eq!((w[0].label.as_str(), w[0].used_percent, w[0].resets_at), ("5h", 12.0, 1_793_009_399));
        assert_eq!((w[1].label.as_str(), w[1].used_percent), ("7d", 84.0));
    }

    #[test]
    fn uses_only_a_valid_login() {
        let creds = |expires_ms: u64| json!({"claudeAiOauth": {"accessToken": "tok", "expiresAt": expires_ms}});
        assert_eq!(token_from(&creds(2_000_000), 1000).as_deref(), Some("tok"));
        assert_eq!(token_from(&creds(1_030_000), 1000), None, "about to expire");
        assert_eq!(token_from(&json!({}), 1000), None);
    }

    /// `cargo test live_usage -- --ignored --nocapture` prints this machine's limits.
    #[test]
    #[ignore]
    fn live_usage() {
        let home = crate::env::home();
        let state = crate::env::support_dir().join("state");
        println!(
            "{:?}",
            usage(&["claude".into(), "codex".into()], &state, &home)
        );
    }

    #[test]
    fn follows_only_the_user_statusline() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        assert_eq!(user_statusline(&home), None);
        std::fs::write(
            home.join(".claude/settings.json"),
            r#"{"statusLine":{"type":"command","command":"~/.claude/statusline.sh"}}"#,
        )
        .unwrap();
        assert_eq!(
            user_statusline(&home).as_deref(),
            Some("~/.claude/statusline.sh")
        );
    }

    #[test]
    fn codex_early_reset_shows_within_five_minutes_without_running_a_session() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        let state = home.join("state");
        std::fs::create_dir_all(&state).unwrap();
        let week = fake::clock() + 4 * 86_400;
        let five = fake::clock() + 5 * 3600;
        let day = home.join(".codex/sessions/2026/12/26");
        std::fs::create_dir_all(&day).unwrap();
        let stale_rollout = json!({"type": "event_msg", "payload": {"type": "token_count", "rate_limits": {
            "secondary": {"used_percent": 100.0, "window_minutes": 10080, "resets_at": week}
        }}});
        std::fs::write(day.join("rollout-a.jsonl"), format!("{stale_rollout}\n")).unwrap();

        let live = |p: Option<u64>, s: u64, reset: Option<u64>| {
            let primary = p.map(|used| json!({"usedPercent": used, "windowDurationMins": 300, "resetsAt": five}));
            json!({
                "ordinaryUsageAllowed": s < 100,
                "rateLimits": {
                    "limitId": "codex",
                    "primary": primary,
                    "secondary": {"usedPercent": s, "windowDurationMins": 10080, "resetsAt": reset}
                }
            })
        };
        let read_both = || {
            let by_agent = usage(&["codex".into()], &state, home).pop().unwrap().windows;
            let by_account = usage_for_account("codex", &home.join(".codex"), true, &state, home).unwrap();
            assert_eq!(by_agent, by_account, "both ways to read Codex limits agree");
            by_agent.into_iter().map(|w| (w.label, w.used_percent)).collect::<Vec<_>>()
        };

        fake::codex_answer(Some(Ok(live(None, 100, Some(week)))));
        assert_eq!(read_both(), [("7d".into(), 100.0)]);
        assert_eq!(fake::CODEX_ASKED.get(), 1);

        // OpenAI resets the limit early; no Codex session runs, so the stale 100% rollout stays on disk.
        fake::codex_answer(Some(Ok(live(Some(12), 2, Some(week)))));
        fake::wait(239);
        assert_eq!(read_both(), [("7d".into(), 100.0)], "not polled before 4 minutes");
        assert_eq!(fake::CODEX_ASKED.get(), 1);

        fake::wait(1);
        assert_eq!(read_both(), [("5h".into(), 12.0), ("7d".into(), 2.0)], "fresh live read wins over stale rollout");
        assert_eq!(fake::CODEX_ASKED.get(), 2);

        // A transient failure keeps the last good live reading rather than reverting to the stale 100% rollout.
        fake::codex_answer(Some(Err(Problem::Unavailable)));
        fake::wait(240);
        assert_eq!(read_both(), [("5h".into(), 12.0), ("7d".into(), 2.0)]);
        assert_eq!(fake::CODEX_ASKED.get(), 3);

        // Manual refresh forces an immediate live read.
        fake::codex_answer(Some(Ok(live(Some(0), 0, None))));
        fake::wait(10);
        forget_answers();
        assert_eq!(read_both(), [("5h".into(), 0.0), ("7d".into(), 0.0)]);
        assert_eq!(fake::CODEX_ASKED.get(), 4);
    }

    #[test]
    fn codex_non_default_account_refreshes_independently() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        let state = home.join("state");
        let default_dir = home.join(".codex");
        let other_dir = home.join("accounts/codex-work");
        let week = fake::clock() + 4 * 86_400;

        for dir in [&default_dir, &other_dir] {
            let day = dir.join("sessions/2026/12/26");
            std::fs::create_dir_all(&day).unwrap();
            let line = json!({"payload": {"rate_limits": {
                "secondary": {"used_percent": 100.0, "window_minutes": 10080, "resets_at": week}
            }}});
            std::fs::write(day.join("rollout-a.jsonl"), format!("{line}\n")).unwrap();
        }
        let snap = |used: u64, reset: Option<u64>| {
            Ok(json!({
                "ordinaryUsageAllowed": used < 100,
                "rateLimits": {
                    "primary": {"usedPercent": used, "windowDurationMins": 300, "resetsAt": reset},
                    "secondary": {"usedPercent": used, "windowDurationMins": 10080, "resetsAt": reset}
                }
            }))
        };

        fake::codex_answer_for(&default_dir, snap(100, Some(week)));
        fake::codex_answer_for(&other_dir, snap(100, Some(week)));
        assert_eq!(usage_for_account("codex", &default_dir, true, &state, home).unwrap()[1].used_percent, 100.0);
        assert_eq!(usage_for_account("codex", &other_dir, false, &state, home).unwrap()[1].used_percent, 100.0);

        // Only the non-default account resets early; the default one stays full.
        fake::codex_answer_for(&other_dir, snap(0, None));
        fake::wait(240);
        let other = usage_for_account("codex", &other_dir, false, &state, home).unwrap();
        let def = usage_for_account("codex", &default_dir, true, &state, home).unwrap();
        assert_eq!(other.iter().map(|w| (w.label.as_str(), w.used_percent)).collect::<Vec<_>>(), [("5h", 0.0), ("7d", 0.0)]);
        assert_eq!(def.iter().map(|w| (w.label.as_str(), w.used_percent)).collect::<Vec<_>>(), [("5h", 100.0), ("7d", 100.0)]);
        fake::CODEX_POLLS.with_borrow(|polls| {
            assert!(polls.iter().any(|(d, is_other)| d == &default_dir && !is_other));
            assert!(polls.iter().any(|(d, is_other)| d == &other_dir && *is_other));
        });
    }

    #[test]
    fn agy_quota_groups_become_windows_and_spent_keys() {
        let v = json!({"command": {"data": {"groups": [
            {"name": "Gemini Models", "buckets": [
                {"window": "weekly", "remaining_fraction": 0.0, "reset_time": "2026-12-26T15:43:31Z"},
                {"window": "5h", "remaining_fraction": 0.64, "reset_time": "2026-12-20T20:22:25Z"}]},
            {"name": "Claude and GPT models", "buckets": [
                {"window": "weekly", "remaining_fraction": 0.5, "reset_time": "2026-12-27T10:32:30Z"},
                {"window": "5h", "remaining_fraction": 1}]}
        ]}}});
        let now = 1_700_000_000;
        let w = agy_windows(&v, now).unwrap();
        assert_eq!(w.len(), 2);
        let weekly = w.iter().find(|x| x.label == "7d").unwrap();
        assert_eq!(weekly.used_percent, 100.0);
        let groups = agy_groups(&v, now);
        let other = groups.iter().find(|(n, _)| n == "Claude and GPT").unwrap();
        assert_eq!(other.1.iter().find(|x| x.label == "5h").unwrap().resets_at, 0, "untouched bucket keeps unknown reset time");
        // Expired non-full bucket must also be dropped.
        let past_now = iso_seconds("2026-12-21T00:00:00Z").unwrap();
        let after = agy_groups(&v, past_now);
        let gemini = after.iter().find(|(n, _)| n == "Gemini").unwrap();
        assert_eq!(gemini.1.iter().map(|x| x.label.as_str()).collect::<Vec<_>>(), ["7d"]);
        let spent = agy_spent(&v, now);
        assert!(spent.contains_key("agy/gemini") && !spent.contains_key("agy/other"));
    }
}
