//! Crash- and SIGKILL-safe child-process lifetime management for `front-check`
//! dev servers and headless Chrome (Point 9):
//! - Uses `crate::process_guard::ManagedProcess` for the parent-death watchdog (and Windows Job
//!   Objects on Windows).
//! - On Unix (especially macOS, which has no `PR_SET_PDEATHSIG`), spawns a zero-CPU pipe-EOF
//!   reaper holding the read end of a `CLOEXEC` pipe whose write end stays in Desk. If Desk dies
//!   even via `SIGKILL`, the kernel immediately closes the write end -> the reaper gets EOF ->
//!   it kills the entire child process group (`SIGTERM` then `SIGKILL`) and exits.
//! - Also persists active child PIDs and copy directories to `<support_dir>/front/pids.json`
//!   (0600) so on startup Desk cleans up any leftover copies and processes from a previous crash,
//!   strictly verifying each PID still belongs to Desk before sending any signal.

use super::storage::{default_copies_dir, front_root, write_atomic_private};
use crate::process_guard::ManagedProcess;
use front_check::ProcessObserver;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::process::Stdio;
use std::sync::{Arc, Mutex};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackedPid {
    pub pid: u32,
    pub kind: String,
    pub work_dir: String,
    #[serde(default)]
    pub cwd: String,
    pub started_at_ms: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct PidsFile {
    owner_pid: u32,
    entries: Vec<TrackedPid>,
}

/// Active watchdog guarding a child process group against Desk `SIGKILL`.
struct ReaperHandle {
    #[cfg(unix)]
    _keep_alive_write_end: Option<std::process::ChildStdin>,
    watchdog: Option<ManagedProcess>,
}

impl ReaperHandle {
    fn spawn_for_pgid(pgid: u32) -> Self {
        #[cfg(unix)]
        {
            if pgid <= 1 {
                return Self {
                    _keep_alive_write_end: None,
                    watchdog: None,
                };
            }
            // `/bin/sh` blocks on `cat >/dev/null` reading our pipe.
            // If Desk crashes or receives SIGKILL, the OS closes the pipe write end immediately,
            // `cat` hits EOF, and the shell kills `-<pgid>` with SIGTERM then SIGKILL.
            let mut cmd = crate::background::command("/bin/sh");
            cmd.args([
                "-c",
                "cat >/dev/null 2>&1; kill -TERM -$1 2>/dev/null || true; sleep 0.2; kill -KILL -$1 2>/dev/null || true",
                "_",
                &pgid.to_string(),
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null());

            if let Ok(mut mp) = ManagedProcess::spawn(cmd) {
                let write_end = mp.child.stdin.take();
                return Self {
                    _keep_alive_write_end: write_end,
                    watchdog: Some(mp),
                };
            }
            Self {
                _keep_alive_write_end: None,
                watchdog: None,
            }
        }
        #[cfg(not(unix))]
        {
            let _ = pgid;
            Self { watchdog: None }
        }
    }

    fn disarm(&mut self) {
        // Kill the watchdog BEFORE dropping the pipe write end so it does not run its kill sequence
        // on a recycled PID after the child already exited cleanly.
        if let Some(mut mp) = self.watchdog.take() {
            mp.kill_tree();
        }
        #[cfg(unix)]
        {
            self._keep_alive_write_end = None;
        }
    }
}

impl Drop for ReaperHandle {
    fn drop(&mut self) {
        self.disarm();
    }
}

struct GuardInner {
    current_cwd: String,
    entries: HashMap<u32, TrackedPid>,
    reapers: HashMap<u32, ReaperHandle>,
}

/// Process observer registered with `front-check` so every dev server and headless Chrome
/// process is tracked in `pids.json` and protected by a SIGKILL-proof reaper.
pub struct FrontProcessGuard {
    support_dir: PathBuf,
    inner: Mutex<GuardInner>,
}

impl FrontProcessGuard {
    pub fn new(support_dir: PathBuf) -> Arc<Self> {
        Arc::new(Self {
            support_dir,
            inner: Mutex::new(GuardInner {
                current_cwd: String::new(),
                entries: HashMap::new(),
                reapers: HashMap::new(),
            }),
        })
    }

    pub fn set_current_cwd(&self, cwd: &str) {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.current_cwd = cwd.to_string();
    }

    fn persist_locked(&self, entries: &HashMap<u32, TrackedPid>) {
        let file = PidsFile {
            owner_pid: std::process::id(),
            entries: entries.values().cloned().collect(),
        };
        if let Ok(bytes) = serde_json::to_vec_pretty(&file) {
            let _ = write_atomic_private(&pids_path(&self.support_dir), &bytes);
        }
    }

    /// Kill all currently tracked child processes and disarm their reapers (called on Desk exit).
    pub fn shutdown_all(&self) {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let pids: Vec<u32> = g.entries.keys().copied().collect();
        for pid in &pids {
            front_check::resources::kill_process_group(*pid);
        }
        for (_, mut reaper) in g.reapers.drain() {
            reaper.disarm();
        }
        for entry in g.entries.values() {
            remove_copy_dir_safe(&entry.work_dir);
        }
        g.entries.clear();
        self.persist_locked(&g.entries);
    }
}

impl ProcessObserver for FrontProcessGuard {
    fn on_spawn(&self, pid: u32, kind: &'static str, work_dir: &Path) {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let entry = TrackedPid {
            pid,
            kind: kind.to_string(),
            work_dir: work_dir.to_string_lossy().into_owned(),
            cwd: g.current_cwd.clone(),
            started_at_ms: front_check::now_unix_ms(),
        };
        g.entries.insert(pid, entry);
        let reaper = ReaperHandle::spawn_for_pgid(pid);
        g.reapers.insert(pid, reaper);
        self.persist_locked(&g.entries);
    }

    fn on_exit(&self, pid: u32) {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(mut reaper) = g.reapers.remove(&pid) {
            reaper.disarm();
        }
        g.entries.remove(&pid);
        self.persist_locked(&g.entries);
    }
}

pub fn pids_path(support_dir: &Path) -> PathBuf {
    front_root(support_dir).join("pids.json")
}

/// On Desk startup, clean up any orphaned processes and temporary copies left over from a
/// previous crashed Desk instance — strictly verifying each process belongs to Desk first.
pub fn cleanup_orphans_on_startup(support_dir: &Path) -> usize {
    let path = pids_path(support_dir);
    let mut cleaned = 0;

    if let Ok(bytes) = fs::read(&path)
        && let Ok(file) = serde_json::from_slice::<PidsFile>(&bytes)
    {
        // Only clean up entries from an earlier process (never our own live PID).
        if file.owner_pid != std::process::id() {
            for entry in &file.entries {
                if is_our_orphan_process(entry.pid, &entry.kind, &entry.work_dir) {
                    front_check::resources::kill_process_group(entry.pid);
                    cleaned += 1;
                }
                remove_copy_dir_safe(&entry.work_dir);
            }
            let _ = fs::remove_file(&path);
        }
    }

    // Also remove stale temporary copy/chrome folders inside `<support_dir>/front/copies/`.
    let copies = default_copies_dir(support_dir);
    if let Ok(rd) = fs::read_dir(&copies) {
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with("front-check-copy-")
                || name.starts_with("front-check-chrome-")
                || name.starts_with("front-check-env-")
            {
                let _ = fs::remove_dir_all(entry.path());
                cleaned += 1;
            }
        }
    }

    cleaned
}

/// Remove any recorded leftover copy folders associated with a deleted worktree.
pub fn cleanup_copies_for_cwd(support_dir: &Path, cwd_canon: &str) {
    let path = pids_path(support_dir);
    let Ok(bytes) = fs::read(&path) else {
        return;
    };
    let Ok(file) = serde_json::from_slice::<PidsFile>(&bytes) else {
        return;
    };
    for entry in file.entries {
        if entry.cwd == cwd_canon {
            remove_copy_dir_safe(&entry.work_dir);
        }
    }
}

fn remove_copy_dir_safe(work_dir: &str) {
    if work_dir.is_empty() {
        return;
    }
    let p = Path::new(work_dir);
    // Only delete directories that match our own temp prefix (never touch user folders).
    let target = if p.file_name().and_then(|n| n.to_str()) == Some("repo") {
        p.parent().unwrap_or(p)
    } else {
        p
    };
    let Some(name) = target.file_name().and_then(|n| n.to_str()) else {
        return;
    };
    if name.starts_with("front-check-copy-")
        || name.starts_with("front-check-chrome-")
        || name.starts_with("front-check-env-")
    {
        let _ = fs::remove_dir_all(target);
    }
}

/// Verify via OS process inspection that `pid` is still alive AND its command line matches
/// our own `front-check` copy or Chrome profile directory before sending any signal.
#[cfg(unix)]
fn is_our_orphan_process(pid: u32, kind: &str, work_dir: &str) -> bool {
    if pid <= 1 || work_dir.is_empty() {
        return false;
    }
    let Ok(out) = crate::background::command("/bin/ps")
        .args(["-o", "command=", "-p", &pid.to_string()])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
    else {
        return false;
    };
    if !out.status.success() {
        return false;
    }
    let cmdline = String::from_utf8_lossy(&out.stdout);
    let trimmed = cmdline.trim();
    if trimmed.is_empty() {
        return false;
    }
    if kind == "front-chrome" {
        return trimmed.contains(work_dir) || trimmed.contains("front-check-chrome-");
    }
    // For dev servers wrapped in sandbox-exec / bwrap or running from our copy dir:
    trimmed.contains(work_dir)
        || trimmed.contains("front-check-copy-")
        || trimmed.contains("front-check-env-")
}

#[cfg(not(unix))]
fn is_our_orphan_process(_pid: u32, _kind: &str, _work_dir: &str) -> bool {
    // On Windows, Job Objects (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) terminate children automatically.
    false
}
