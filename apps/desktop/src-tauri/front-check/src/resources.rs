//! Resource politeness: yield to the human user via low process priority,
//! adaptive page concurrency from system load, and cooperative cancellation.

use crate::types::FrontReason;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::sync::Notify;

/// Lifecycle hook invoked whenever `front-check` spawns or stops a child process (dev server or Chrome).
/// Desk uses this to attach crash/SIGKILL process guards and persist active PIDs for startup cleanup.
pub trait ProcessObserver: Send + Sync {
    fn on_spawn(&self, pid: u32, kind: &'static str, work_dir: &Path);
    fn on_exit(&self, pid: u32);
}

static PROCESS_OBSERVER: OnceLock<Mutex<Option<Arc<dyn ProcessObserver>>>> = OnceLock::new();

pub fn set_process_observer(observer: Option<Arc<dyn ProcessObserver>>) {
    let slot = PROCESS_OBSERVER.get_or_init(|| Mutex::new(None));
    if let Ok(mut g) = slot.lock() {
        *g = observer;
    }
}

pub(crate) fn notify_process_spawned(pid: u32, kind: &'static str, work_dir: &Path) {
    if let Some(obs) = PROCESS_OBSERVER
        .get()
        .and_then(|m| m.lock().ok())
        .and_then(|g| g.clone())
    {
        obs.on_spawn(pid, kind, work_dir);
    }
}

pub(crate) fn notify_process_exited(pid: u32) {
    if let Some(obs) = PROCESS_OBSERVER
        .get()
        .and_then(|m| m.lock().ok())
        .and_then(|g| g.clone())
    {
        obs.on_exit(pid);
    }
}

/// Optional process-wide temporary base directory override (e.g. same volume as worktree).
static TEMP_BASE_OVERRIDE: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();

pub fn set_temp_base_override(dir: Option<PathBuf>) {
    let slot = TEMP_BASE_OVERRIDE.get_or_init(|| Mutex::new(None));
    if let Ok(mut g) = slot.lock() {
        *g = dir;
    }
}

pub(crate) fn temp_base_override() -> Option<PathBuf> {
    TEMP_BASE_OVERRIDE
        .get()
        .and_then(|m| m.lock().ok())
        .and_then(|g| g.clone())
}

#[derive(Debug, Clone, Default)]
pub struct CancelToken {
    flag: Arc<AtomicBool>,
    notify: Arc<Notify>,
    reason: Arc<OnceLock<FrontReason>>,
}

impl CancelToken {
    pub fn new() -> Self {
        Self::default()
    }

    /// The person stopped it.
    pub fn cancel(&self) {
        self.cancel_for(FrontReason::Person);
    }

    /// The first reason stays: what comes later finds the run stopped already.
    pub fn cancel_for(&self, reason: FrontReason) {
        let _ = self.reason.set(reason);
        self.flag.store(true, Ordering::SeqCst);
        self.notify.notify_waiters();
    }

    pub fn is_cancelled(&self) -> bool {
        self.flag.load(Ordering::SeqCst)
    }

    /// Why it was cancelled.
    pub fn reason(&self) -> FrontReason {
        self.reason.get().copied().unwrap_or(FrontReason::Person)
    }

    pub async fn cancelled(&self) {
        if self.is_cancelled() {
            return;
        }
        self.notify.notified().await;
    }
}

/// Number of available CPU cores (minimum 1).
pub fn cpu_count() -> usize {
    std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(2)
}

/// 1-minute system load average on Unix, or `None` on non-Unix.
pub fn load_average_1m() -> Option<f64> {
    #[cfg(unix)]
    {
        let mut avg = [0.0f64; 3];
        // SAFETY: `getloadavg` writes up to `nelem` doubles into `avg`.
        let n = unsafe { libc::getloadavg(avg.as_mut_ptr(), 3) };
        if n >= 1 {
            return Some(avg[0]);
        }
    }
    None
}

/// Pick how many browser pages to run concurrently based on free CPU headroom.
/// Yields to the human when the machine is busy (high load average).
pub fn adaptive_page_concurrency(requested: Option<usize>) -> usize {
    if let Some(n) = requested {
        return n.clamp(1, 8);
    }
    let cores = cpu_count();
    let base = (cores / 4).clamp(1, 4);
    let Some(load) = load_average_1m() else {
        return base;
    };
    let ratio = load / (cores as f64);
    if ratio >= 1.2 {
        1
    } else if ratio >= 0.7 {
        base.min(2)
    } else {
        base
    }
}

/// Configure a child process to start in its own process group and run at lower
/// scheduling priority (`nice`) so it yields CPU to interactive user work and
/// can be torn down cleanly as a whole group with zero orphans.
#[cfg(unix)]
pub fn configure_low_priority_group(cmd: &mut std::process::Command) {
    use std::os::unix::process::CommandExt;
    // SAFETY: `setpgid`, `setpriority`, and `prctl` are async-signal-safe syscalls.
    unsafe {
        cmd.pre_exec(|| {
            let _ = libc::setpgid(0, 0);
            let _ = libc::setpriority(libc::PRIO_PROCESS, 0, 10);
            #[cfg(target_os = "linux")]
            {
                let _ = libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL);
            }
            Ok(())
        });
    }
}

#[cfg(windows)]
pub fn configure_low_priority_group(cmd: &mut std::process::Command) {
    // CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS
    crate::background::configure(cmd, 0x0000_4000);
}

#[cfg(not(any(unix, windows)))]
pub fn configure_low_priority_group(_cmd: &mut std::process::Command) {}

/// Terminate an entire process group gracefully (`SIGTERM`) and then forcefully (`SIGKILL`).
#[cfg(unix)]
pub fn kill_process_group(pid: u32) {
    let Ok(pgid) = i32::try_from(pid) else {
        return;
    };
    if pgid <= 1 {
        return;
    }
    // SAFETY: `pgid` is a child process group created via `setpgid(0, 0)`.
    unsafe {
        let _ = libc::kill(-pgid, libc::SIGTERM);
    }
    let start = std::time::Instant::now();
    while start.elapsed() < std::time::Duration::from_millis(800) {
        // SAFETY: signal 0 probes whether any process remains in the group.
        let rc = unsafe { libc::kill(-pgid, 0) };
        if rc != 0 && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH) {
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
    // SAFETY: escalate to SIGKILL on our own child process group so nothing leaks.
    unsafe {
        let _ = libc::kill(-pgid, libc::SIGKILL);
    }
}

#[cfg(not(unix))]
pub fn kill_process_group(_pid: u32) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn concurrency_respects_bounds_and_explicit_override() {
        assert_eq!(adaptive_page_concurrency(Some(0)), 1);
        assert_eq!(adaptive_page_concurrency(Some(3)), 3);
        assert_eq!(adaptive_page_concurrency(Some(99)), 8);
        let auto = adaptive_page_concurrency(None);
        assert!((1..=4).contains(&auto));
    }
}
