//! Desk-verified proof for "Gotowe" (Done):
//! Desk itself discovers project checks, asks the owner to confirm them once per project,
//! detects any script/config edits in the branch, enforces the safety brake and "Smooth work"
//! heavy-work limits, executes checks on the exact code state without secrets, and persists
//! tamper-proof results. Agents have no tool or write path into this module.

pub mod config;
pub mod discover;
pub mod fingerprint;
pub mod runner;
pub mod test_audit;

use config::{ConfigStore, ConfirmedCheck, ScriptChange, detect_script_changes, resolve_run_dir};
use discover::{DiscoveredCheck, discover_checks};
use fingerprint::{CodeState, snapshot};
use runner::{CheckStatus, DEFAULT_TIMEOUT_SECS, NotRunReason, canonical_key, execute};
use test_audit::{TestAudit, audit_tests};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

pub const EVENT: &str = "proof://changed";
const MAX_STORED_RUNS: usize = 200;
const SLOT_WAIT_POLL: Duration = Duration::from_millis(250);

/// One check entry inside a `ProofRun`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProofCheckRun {
    pub id: String,
    pub name: String,
    pub command: String,
    pub source: String,
    pub cwd: String,
    pub status: CheckStatus,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub duration_ms: u64,
    pub output: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub not_run_reason: Option<NotRunReason>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waiting_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub script_change: Option<ScriptChange>,
    pub finished_at_ms: Option<i64>,
}

/// Complete verification run bound to one exact `code_state`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProofRun {
    pub run_id: String,
    pub project_root: String,
    pub cwd: String,
    pub code_state: CodeState,
    pub started_at_ms: i64,
    pub finished_at_ms: Option<i64>,
    pub checks: Vec<ProofCheckRun>,
}

impl ProofRun {
    pub fn is_active(&self) -> bool {
        self.checks
            .iter()
            .any(|c| matches!(c.status, CheckStatus::Running | CheckStatus::Queued))
    }

    pub fn overall(&self, stale: bool) -> &'static str {
        if self.is_active() {
            return "running";
        }
        if stale {
            return "stale";
        }
        if self.checks.is_empty() {
            return "notRun";
        }
        if self.checks.iter().any(|c| c.status == CheckStatus::Failed) {
            return "failed";
        }
        if self.checks.iter().any(|c| c.status == CheckStatus::Aborted) {
            return "aborted";
        }
        if self.checks.iter().all(|c| c.status == CheckStatus::Passed) {
            return "passed";
        }
        "notRun"
    }
}

/// What the Desk window receives for a folder/project.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProofView {
    pub project_root: String,
    pub cwd: String,
    pub code_state: CodeState,
    pub discovered: Vec<DiscoveredCheck>,
    pub confirmed: Vec<ConfirmedCheck>,
    pub needs_confirmation: bool,
    pub script_changes: BTreeMap<String, ScriptChange>,
    pub run: Option<ProofRun>,
    pub stale: bool,
    /// "passed" | "failed" | "running" | "aborted" | "stale" | "notRun"
    pub overall: &'static str,
    /// Informational audit of existing tests modified, removed, or disabled in git diff. Never blocks `overall`.
    pub test_audit: TestAudit,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct RunsStore {
    runs: Vec<ProofRun>,
}

/// Abstraction over "Smooth work" heavy test slots + window notification, so unit tests run without Tauri.
pub trait Host: Send + Sync + 'static {
    fn try_take_slot(&self, id: &str, owner: &str) -> Result<(), crate::heavy::Reason>;
    fn release_slot(&self, id: &str);
    fn changed(&self, cwd: &str);
}

struct TauriHost {
    app: AppHandle,
}

impl Host for TauriHost {
    fn try_take_slot(&self, id: &str, owner: &str) -> Result<(), crate::heavy::Reason> {
        if let Some(guard) = self.app.try_state::<crate::thermal::Guard>() {
            guard.try_take_desk_test(id, owner)
        } else {
            Ok(())
        }
    }

    fn release_slot(&self, id: &str) {
        if let Some(guard) = self.app.try_state::<crate::thermal::Guard>() {
            guard.release_desk_test(id);
        }
    }

    fn changed(&self, cwd: &str) {
        let _ = self.app.emit_to("main", EVENT, cwd);
    }
}

struct Inner {
    config: ConfigStore,
    runs: Vec<ProofRun>,
    /// Active cancel tokens keyed by canonical cwd.
    active: HashMap<String, Arc<AtomicBool>>,
}

pub struct ProofEngine {
    support_dir: PathBuf,
    config_path: PathBuf,
    runs_path: PathBuf,
    timeout: Duration,
    host: Arc<dyn Host>,
    inner: Mutex<Inner>,
}

pub struct AppProof(pub Arc<ProofEngine>);

fn reason_label(reason: crate::heavy::Reason) -> String {
    match reason {
        crate::heavy::Reason::Full { used, limit } => tr!(
            format!("Czeka w kolejce „Płynnej pracy” ({used}/{limit} testów w toku)."),
            format!("Waiting in Smooth work queue ({used}/{limit} tests running).")
        ),
        crate::heavy::Reason::Power => tr!(
            "Wstrzymane: włączono „Potrzebuję mocy”.",
            "Paused: \"I need the power\" is on."
        )
        .into(),
        crate::heavy::Reason::Hot => tr!(
            "Wstrzymane: komputer jest za gorący.",
            "Paused: the computer is too hot."
        )
        .into(),
        crate::heavy::Reason::Memory => tr!(
            "Wstrzymane: mało wolnej pamięci RAM.",
            "Paused: low free memory."
        )
        .into(),
    }
}

impl ProofEngine {
    pub fn new(support_dir: PathBuf, host: Arc<dyn Host>) -> Self {
        Self::with_timeout(support_dir, host, Duration::from_secs(DEFAULT_TIMEOUT_SECS))
    }

    pub fn with_timeout(support_dir: PathBuf, host: Arc<dyn Host>, timeout: Duration) -> Self {
        let config_path = support_dir.join("proof-config.json");
        let runs_path = support_dir.join("proof-runs.json");
        let config = ConfigStore::load(&config_path);
        let mut runs: Vec<ProofRun> = std::fs::read(&runs_path)
            .ok()
            .and_then(|b| serde_json::from_slice::<RunsStore>(&b).ok())
            .map(|s| s.runs)
            .unwrap_or_default();
        // Any run that was mid-flight when Desk exited is marked aborted so it never hangs forever.
        for run in &mut runs {
            for check in &mut run.checks {
                if matches!(check.status, CheckStatus::Running | CheckStatus::Queued) {
                    check.status = CheckStatus::Aborted;
                    check.waiting_reason = None;
                }
            }
            if run.finished_at_ms.is_none() {
                run.finished_at_ms = Some(run.started_at_ms);
            }
        }
        Self {
            support_dir,
            config_path,
            runs_path,
            timeout,
            host,
            inner: Mutex::new(Inner { config, runs, active: HashMap::new() }),
        }
    }

    fn save_runs(&self, runs: &[ProofRun]) {
        let store = RunsStore { runs: runs.to_vec() };
        if let Ok(bytes) = serde_json::to_vec(&store) {
            let _ = crate::accounts::write_atomic(&self.runs_path, &bytes);
        }
    }

    fn project_root_key(cwd: &Path) -> String {
        canonical_key(&crate::discovery::project_of(cwd))
    }

    /// Read-only view of verification checks, tampering status, and latest run for `cwd`.
    pub fn view(&self, cwd: &Path, base_ref: Option<&str>) -> ProofView {
        let cwd_key = canonical_key(cwd);
        let project_root = Self::project_root_key(cwd);
        let code_state = snapshot(cwd);
        let discovered = discover_checks(cwd);

        let (confirmed, latest_run) = {
            let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let confirmed = g.config.confirmed_for(&project_root);
            // Prefer exact match for current fingerprint, otherwise newest run for this cwd.
            let run = g
                .runs
                .iter()
                .rev()
                .find(|r| r.cwd == cwd_key && r.code_state.fingerprint == code_state.fingerprint)
                .or_else(|| g.runs.iter().rev().find(|r| r.cwd == cwd_key))
                .cloned();
            (confirmed, run)
        };

        let mut script_changes = BTreeMap::new();
        for check in &confirmed {
            if let Some(change) = detect_script_changes(check, cwd, base_ref) {
                script_changes.insert(check.id.clone(), change);
            }
        }

        let needs_confirmation = confirmed.is_empty() && !discovered.is_empty();
        let stale = latest_run
            .as_ref()
            .is_some_and(|r| r.code_state.fingerprint != code_state.fingerprint || !script_changes.is_empty());
        let overall = match &latest_run {
            Some(run) if !run.is_active() && !script_changes.is_empty() => "notRun",
            Some(run) => run.overall(stale),
            None => "notRun",
        };
        let test_audit = audit_tests(cwd, base_ref);

        ProofView {
            project_root,
            cwd: cwd_key,
            code_state,
            discovered,
            confirmed,
            needs_confirmation,
            script_changes,
            run: latest_run,
            stale,
            overall,
            test_audit,
        }
    }

    /// Owner confirms which discovered checks belong to this project.
    /// Captures fresh hashes of all script/config files for tamper detection.
    pub fn confirm(&self, cwd: &Path, check_ids: &[String]) -> Result<ProofView, String> {
        let project_root = Self::project_root_key(cwd);
        let discovered = discover_checks(cwd);
        let selected: Vec<DiscoveredCheck> = discovered
            .into_iter()
            .filter(|c| check_ids.contains(&c.id))
            .collect();
        {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            g.config.confirm(&project_root, cwd, selected);
            g.config.save(&self.config_path)?;
        }
        let cwd_key = canonical_key(cwd);
        self.host.changed(&cwd_key);
        Ok(self.view(cwd, None))
    }

    /// Starts Desk verification of the project's confirmed checks on the exact code in `cwd`.
    /// - Reuses an active or completed run for the exact same code fingerprint (unless `force` is true).
    /// - Never runs unconfirmed checks or checks whose script/config files changed since confirmation.
    pub fn run(self: &Arc<Self>, cwd: &Path, base_ref: Option<&str>, force: bool) -> Result<ProofView, String> {
        let cwd_canon = std::fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf());
        let cwd_key = cwd_canon.display().to_string();
        let project_root = Self::project_root_key(&cwd_canon);
        let code_state = snapshot(&cwd_canon);

        let (already_done, confirmed) = {
            let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            // Deduplication: if a run for this exact code state is already running or completed, return it.
            let reuse = g
                .runs
                .iter()
                .rev()
                .find(|r| r.cwd == cwd_key && r.code_state.fingerprint == code_state.fingerprint)
                .is_some_and(|existing| {
                    existing.is_active() || (!force && matches!(existing.overall(false), "passed" | "failed"))
                });
            (reuse, g.config.confirmed_for(&project_root))
        };

        if already_done || confirmed.is_empty() {
            return Ok(self.view(&cwd_canon, base_ref));
        }

        // Cancel any previous run still active for this cwd (older code).
        self.cancel(&cwd_canon);

        let now = chrono::Utc::now().timestamp_millis();
        let run_id = format!("proof-{now}-{:06x}", rand::random::<u32>() & 0xff_ffff);
        let mut checks_to_run: Vec<ConfirmedCheck> = Vec::new();
        let mut initial_checks: Vec<ProofCheckRun> = Vec::new();

        for check in confirmed {
            if let Some(change) = detect_script_changes(&check, &cwd_canon, base_ref) {
                initial_checks.push(ProofCheckRun {
                    id: check.id,
                    name: check.name,
                    command: check.command,
                    source: check.source,
                    cwd: check.cwd,
                    status: CheckStatus::NotRun,
                    exit_code: None,
                    timed_out: false,
                    duration_ms: 0,
                    output: tr!(
                        "Skrypt albo konfiguracja sprawdzenia zmieniły się od ostatniego potwierdzenia. Sprawdź zmianę i potwierdź ponownie.",
                        "The check script or config changed since confirmation. Review the change and confirm again."
                    )
                    .into(),
                    not_run_reason: Some(NotRunReason::ScriptChanged),
                    waiting_reason: None,
                    script_change: Some(change),
                    finished_at_ms: Some(now),
                });
            } else {
                initial_checks.push(ProofCheckRun {
                    id: check.id.clone(),
                    name: check.name.clone(),
                    command: check.command.clone(),
                    source: check.source.clone(),
                    cwd: check.cwd.clone(),
                    status: CheckStatus::Queued,
                    exit_code: None,
                    timed_out: false,
                    duration_ms: 0,
                    output: String::new(),
                    not_run_reason: None,
                    waiting_reason: None,
                    script_change: None,
                    finished_at_ms: None,
                });
                checks_to_run.push(check);
            }
        }

        let all_blocked = checks_to_run.is_empty();
        let fingerprint = code_state.fingerprint.clone();
        let proof_run = ProofRun {
            run_id: run_id.clone(),
            project_root: project_root.clone(),
            cwd: cwd_key.clone(),
            code_state,
            started_at_ms: now,
            finished_at_ms: all_blocked.then_some(now),
            checks: initial_checks,
        };

        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            g.runs.push(proof_run);
            if g.runs.len() > MAX_STORED_RUNS {
                let extra = g.runs.len() - MAX_STORED_RUNS;
                g.runs.drain(..extra);
            }
            if !all_blocked {
                g.active.insert(cwd_key.clone(), cancel.clone());
            }
            self.save_runs(&g.runs);
        }
        self.host.changed(&cwd_key);

        if !all_blocked {
            let engine = Arc::clone(self);
            let cwd_bg = cwd_canon.clone();
            let root_bg = PathBuf::from(&project_root);
            let _ = std::thread::Builder::new()
                .name("desk-proof".into())
                .spawn(move || {
                    engine.worker(&run_id, &cwd_key, &root_bg, &cwd_bg, &fingerprint, checks_to_run, cancel);
                });
        }

        Ok(self.view(&cwd_canon, base_ref))
    }

    fn worker(
        &self,
        run_id: &str,
        cwd_key: &str,
        project_root: &Path,
        cwd: &Path,
        fingerprint: &str,
        checks: Vec<ConfirmedCheck>,
        cancel: Arc<AtomicBool>,
    ) {
        for check in checks {
            let slot_id = format!("{run_id}:{}", check.id);

            // Wait for "Smooth work" heavy test slot, unless cancelled.
            let mut acquired = false;
            loop {
                if cancel.load(Ordering::SeqCst) {
                    break;
                }
                match self.host.try_take_slot(&slot_id, cwd_key) {
                    Ok(()) => {
                        acquired = true;
                        break;
                    }
                    Err(reason) => {
                        self.update_check(run_id, &check.id, |c| {
                            c.status = CheckStatus::Queued;
                            c.waiting_reason = Some(reason_label(reason));
                        });
                        self.host.changed(cwd_key);
                        std::thread::sleep(SLOT_WAIT_POLL);
                    }
                }
            }

            if !acquired {
                self.update_check(run_id, &check.id, |c| {
                    c.status = CheckStatus::Aborted;
                    c.waiting_reason = None;
                    c.finished_at_ms = Some(chrono::Utc::now().timestamp_millis());
                });
                self.host.changed(cwd_key);
                continue;
            }

            self.update_check(run_id, &check.id, |c| {
                c.status = CheckStatus::Running;
                c.waiting_reason = None;
            });
            self.host.changed(cwd_key);

            let run_dir = resolve_run_dir(cwd, &check.cwd);
            let mut change = None;
            let mut res = execute(
                project_root,
                &run_dir,
                &self.support_dir,
                &check.command,
                self.timeout,
                cancel.clone(),
                || {
                    let same_code = snapshot(cwd).fingerprint == fingerprint;
                    change = detect_script_changes(&check, cwd, None);
                    same_code && change.is_none()
                },
            );
            self.host.release_slot(&slot_id);

            // Never cache success for the original version if the test ran across an edit.
            if res.status == CheckStatus::Passed
                && (snapshot(cwd).fingerprint != fingerprint || detect_script_changes(&check, cwd, None).is_some())
            {
                res.status = CheckStatus::Aborted;
            }

            let done_at = chrono::Utc::now().timestamp_millis();
            self.update_check(run_id, &check.id, |c| {
                if let Some(change) = change {
                    c.status = CheckStatus::NotRun;
                    c.not_run_reason = Some(NotRunReason::ScriptChanged);
                    c.script_change = Some(change);
                    c.waiting_reason = None;
                    c.finished_at_ms = Some(done_at);
                    return;
                }
                c.status = res.status;
                c.exit_code = res.exit_code;
                c.timed_out = res.timed_out;
                c.duration_ms = res.duration_ms;
                c.output = res.output;
                c.not_run_reason = res.not_run_reason;
                c.waiting_reason = None;
                c.finished_at_ms = Some(done_at);
            });
            self.host.changed(cwd_key);
        }

        let finished_at = chrono::Utc::now().timestamp_millis();
        {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(run) = g.runs.iter_mut().find(|r| r.run_id == run_id) {
                run.finished_at_ms = Some(finished_at);
            }
            if g.active.get(cwd_key).is_some_and(|tok| Arc::ptr_eq(tok, &cancel)) {
                g.active.remove(cwd_key);
            }
            self.save_runs(&g.runs);
        }
        self.host.changed(cwd_key);
    }

    fn update_check(&self, run_id: &str, check_id: &str, f: impl FnOnce(&mut ProofCheckRun)) {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(run) = g.runs.iter_mut().find(|r| r.run_id == run_id)
            && let Some(check) = run.checks.iter_mut().find(|c| c.id == check_id)
        {
            f(check);
            self.save_runs(&g.runs);
        }
    }

    /// Cancels an active verification run in `cwd`.
    pub fn cancel(&self, cwd: &Path) -> bool {
        let cwd_key = canonical_key(cwd);
        let token = self
            .inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .active
            .get(&cwd_key)
            .cloned();
        if let Some(tok) = token {
            tok.store(true, Ordering::SeqCst);
            true
        } else {
            false
        }
    }

    /// Cancels all active runs when Desk shuts down.
    pub fn shutdown(&self) {
        let tokens: Vec<Arc<AtomicBool>> = self
            .inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .active
            .values()
            .cloned()
            .collect();
        for tok in tokens {
            tok.store(true, Ordering::SeqCst);
        }
    }
}

pub fn setup(app: &AppHandle, support: &Path) {
    let host = Arc::new(TauriHost { app: app.clone() });
    app.manage(AppProof(Arc::new(ProofEngine::new(support.to_path_buf(), host))));
}

#[tauri::command(async)]
pub fn proof_view(
    lock: State<crate::lock::Lock>,
    proof: State<AppProof>,
    cwd: String,
    base_ref: Option<String>,
) -> Result<ProofView, String> {
    crate::unlocked(&lock)?;
    Ok(proof.0.view(Path::new(&cwd), base_ref.as_deref()))
}

#[tauri::command(async)]
pub fn proof_confirm(
    lock: State<crate::lock::Lock>,
    proof: State<AppProof>,
    cwd: String,
    check_ids: Vec<String>,
) -> Result<ProofView, String> {
    crate::unlocked(&lock)?;
    proof.0.confirm(Path::new(&cwd), &check_ids)
}

#[tauri::command(async)]
pub fn proof_run(
    lock: State<crate::lock::Lock>,
    proof: State<AppProof>,
    cwd: String,
    base_ref: Option<String>,
    force: Option<bool>,
) -> Result<ProofView, String> {
    crate::unlocked(&lock)?;
    proof.0.run(Path::new(&cwd), base_ref.as_deref(), force.unwrap_or(false))
}

#[tauri::command(async)]
pub fn proof_cancel(
    lock: State<crate::lock::Lock>,
    proof: State<AppProof>,
    cwd: String,
) -> Result<bool, String> {
    crate::unlocked(&lock)?;
    Ok(proof.0.cancel(Path::new(&cwd)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    struct FakeHost {
        held: AtomicBool,
        slots_taken: AtomicUsize,
        slots_released: AtomicUsize,
    }

    impl FakeHost {
        fn new() -> Self {
            Self {
                held: AtomicBool::new(false),
                slots_taken: AtomicUsize::new(0),
                slots_released: AtomicUsize::new(0),
            }
        }
    }

    impl Host for FakeHost {
        fn try_take_slot(&self, _id: &str, _owner: &str) -> Result<(), crate::heavy::Reason> {
            if self.held.load(Ordering::SeqCst) {
                Err(crate::heavy::Reason::Full { used: 1, limit: 1 })
            } else {
                self.slots_taken.fetch_add(1, Ordering::SeqCst);
                Ok(())
            }
        }
        fn release_slot(&self, _id: &str) {
            self.slots_released.fetch_add(1, Ordering::SeqCst);
        }
        fn changed(&self, _cwd: &str) {}
    }

    fn wait_done(engine: &ProofEngine, cwd: &Path) -> ProofView {
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        loop {
            let v = engine.view(cwd, None);
            if v.overall != "running" {
                return v;
            }
            assert!(std::time::Instant::now() < deadline, "proof run did not finish");
            std::thread::sleep(Duration::from_millis(25));
        }
    }

    fn make_project(dir: &Path, test_script: &str) {
        std::fs::write(
            dir.join("package.json"),
            serde_json::json!({
                "name": "sample",
                "scripts": { "test": test_script }
            })
            .to_string(),
        )
        .unwrap();
        std::fs::write(dir.join("index.js"), "console.log('hi');\n").unwrap();
    }

    #[test]
    fn unconfirmed_or_empty_checks_never_look_like_passed_and_code_edits_mark_stale() {
        let proj = tempfile::tempdir().unwrap();
        let support = tempfile::tempdir().unwrap();
        let host = Arc::new(FakeHost::new());
        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), host.clone()));

        // Empty project: never looks like passed.
        let empty = engine.view(proj.path(), None);
        assert_eq!(empty.overall, "notRun");
        assert!(!empty.needs_confirmation);

        // Project with test script: needs confirmation first; run does nothing before confirmation.
        make_project(proj.path(), "echo all-green");
        let before = engine.view(proj.path(), None);
        assert_eq!(before.overall, "notRun");
        assert!(before.needs_confirmation);
        assert_eq!(before.discovered.len(), 1);
        let unconfirmed_run = engine.run(proj.path(), None, false).unwrap();
        assert_eq!(unconfirmed_run.overall, "notRun");
        assert!(unconfirmed_run.run.is_none());

        // Owner confirms check -> Desk runs it -> passed!
        let id = before.discovered[0].id.clone();
        engine.confirm(proj.path(), &[id]).unwrap();
        engine.run(proj.path(), None, false).unwrap();
        let passed = wait_done(&engine, proj.path());
        assert_eq!(passed.overall, "passed");
        assert!(!passed.stale);
        assert_eq!(host.slots_taken.load(Ordering::SeqCst), 1);
        assert_eq!(host.slots_released.load(Ordering::SeqCst), 1);

        // Deduplication: running again on the exact same code does not re-run.
        engine.run(proj.path(), None, false).unwrap();
        assert_eq!(host.slots_taken.load(Ordering::SeqCst), 1);

        // Any edit to project code immediately makes the proof stale (never green!).
        std::fs::write(proj.path().join("index.js"), "console.log('changed');\n").unwrap();
        let stale = engine.view(proj.path(), None);
        assert!(stale.stale);
        assert_eq!(stale.overall, "stale");
    }

    #[test]
    fn tampered_test_script_is_not_executed_without_reconfirmation() {
        let proj = tempfile::tempdir().unwrap();
        let support = tempfile::tempdir().unwrap();
        let host = Arc::new(FakeHost::new());
        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), host.clone()));

        make_project(proj.path(), "echo real-tests");
        let id = engine.view(proj.path(), None).discovered[0].id.clone();
        engine.confirm(proj.path(), &[id.clone()]).unwrap();

        // Agent tampers with package.json test script!
        make_project(proj.path(), "echo fake-pass > pwned.txt");
        let v = engine.run(proj.path(), None, false).unwrap();
        assert_eq!(v.overall, "notRun");
        assert!(!proj.path().join("pwned.txt").exists(), "tampered script must never execute");
        let run = v.run.unwrap();
        assert_eq!(run.checks[0].status, CheckStatus::NotRun);
        assert_eq!(run.checks[0].not_run_reason, Some(NotRunReason::ScriptChanged));
        assert!(run.checks[0].script_change.is_some());
        assert_eq!(host.slots_taken.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn regression_queue_edit() {
        queue_edit(false);
        queue_edit(true);
    }

    fn queue_edit(config_only: bool) {
        let proj = tempfile::tempdir().unwrap();
        let cwd = proj.path();
        let support = tempfile::tempdir().unwrap();
        let host = Arc::new(FakeHost::new());
        host.held.store(true, Ordering::SeqCst);
        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), host.clone()));
        make_project(cwd, "echo ok > ran.txt");
        std::fs::write(cwd.join("vitest.config.ts"), "export default {}").unwrap();
        let id = engine.view(cwd, None).discovered[0].id.clone();
        engine.confirm(cwd, &[id]).unwrap();
        engine.run(cwd, None, false).unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while engine.view(cwd, None).run.unwrap().checks[0].waiting_reason.is_none() {
            assert!(std::time::Instant::now() < deadline);
            std::thread::yield_now();
        }
        let edited = if config_only {
            std::fs::write(cwd.join("vitest.config.ts"), "export default { test: {} }").unwrap();
            "vitest.config.ts"
        } else {
            make_project(cwd, "echo changed > ran.txt");
            "package.json"
        };
        host.held.store(false, Ordering::SeqCst);
        let view = wait_done(&engine, cwd);
        assert!(!cwd.join("ran.txt").exists());
        assert_ne!(view.overall, "passed");
        let check = &view.run.unwrap().checks[0];
        assert_eq!(check.not_run_reason, Some(NotRunReason::ScriptChanged));
        assert_eq!(check.script_change.as_ref().unwrap().files, [edited]);
        assert!(view.script_changes.contains_key(&check.id));
        assert_eq!(host.slots_released.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn regression_changed_during_test() {
        let proj = tempfile::tempdir().unwrap();
        let cwd = proj.path();
        let support = tempfile::tempdir().unwrap();
        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), Arc::new(FakeHost::new())));
        make_project(cwd, "echo changed > index.js");
        let id = engine.view(cwd, None).discovered[0].id.clone();
        engine.confirm(cwd, &[id]).unwrap();
        engine.run(cwd, None, false).unwrap();
        let view = wait_done(&engine, cwd);
        assert!(view.stale);
        std::fs::write(cwd.join("index.js"), "console.log('hi');\n").unwrap();
        assert_ne!(engine.view(cwd, None).overall, "passed");
    }

    #[test]
    fn respects_smooth_work_queue_and_can_abort_while_waiting() {
        let proj = tempfile::tempdir().unwrap();
        let support = tempfile::tempdir().unwrap();
        let host = Arc::new(FakeHost::new());
        host.held.store(true, Ordering::SeqCst);
        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), host.clone()));

        make_project(proj.path(), "echo ok");
        let id = engine.view(proj.path(), None).discovered[0].id.clone();
        engine.confirm(proj.path(), &[id]).unwrap();
        engine.run(proj.path(), None, false).unwrap();

        // Should be queued waiting for slot.
        std::thread::sleep(Duration::from_millis(80));
        let queued = engine.view(proj.path(), None);
        assert_eq!(queued.overall, "running");
        assert_eq!(queued.run.as_ref().unwrap().checks[0].status, CheckStatus::Queued);

        // Cancel while queued -> aborted cleanly.
        assert!(engine.cancel(proj.path()));
        let aborted = wait_done(&engine, proj.path());
        assert_eq!(aborted.overall, "aborted");
        assert_eq!(aborted.run.as_ref().unwrap().checks[0].status, CheckStatus::Aborted);
    }

    #[test]
    fn confirming_one_long_command_does_not_confirm_sibling_with_same_prefix() {
        let proj = tempfile::tempdir().unwrap();
        let support = tempfile::tempdir().unwrap();
        let host = Arc::new(FakeHost::new());
        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), host));
        let prefix = "test:very-long-script-name-exceeding-sixty-four-characters-for-collision-check";
        let a = format!("{prefix}-first");
        let b = format!("{prefix}-second");
        std::fs::write(
            proj.path().join("package.json"),
            serde_json::json!({
                "name": "sample",
                "scripts": { &a: "echo first", &b: "echo second" }
            })
            .to_string(),
        )
        .unwrap();

        let before = engine.view(proj.path(), None);
        assert_eq!(before.discovered.len(), 2);
        assert_ne!(before.discovered[0].id, before.discovered[1].id);

        let chosen_id = before.discovered[0].id.clone();
        let after = engine.confirm(proj.path(), &[chosen_id.clone()]).unwrap();
        assert_eq!(after.confirmed.len(), 1);
        assert_eq!(after.confirmed[0].id, chosen_id);
    }

    #[test]
    fn timeout_marks_run_as_aborted_timed_out_not_failed() {
        let proj = tempfile::tempdir().unwrap();
        let support = tempfile::tempdir().unwrap();
        let host = Arc::new(FakeHost::new());
        let engine = Arc::new(ProofEngine::with_timeout(
            support.path().to_path_buf(),
            host,
            Duration::from_millis(150),
        ));
        make_project(proj.path(), "sleep 5");
        let id = engine.view(proj.path(), None).discovered[0].id.clone();
        engine.confirm(proj.path(), &[id]).unwrap();
        engine.run(proj.path(), None, false).unwrap();
        let done = wait_done(&engine, proj.path());
        assert_eq!(done.overall, "aborted");
        let check = &done.run.as_ref().unwrap().checks[0];
        assert_eq!(check.status, CheckStatus::Aborted);
        assert!(check.timed_out);
    }

    #[test]
    fn reentrant_host_and_concurrent_run_view_never_deadlock() {
        struct ReentrantHost {
            engine: Mutex<Option<Arc<ProofEngine>>>,
            views_from_callbacks: AtomicUsize,
        }
        impl Host for ReentrantHost {
            fn try_take_slot(&self, _id: &str, owner: &str) -> Result<(), crate::heavy::Reason> {
                if let Some(e) = self.engine.lock().unwrap().clone() {
                    let _ = e.view(Path::new(owner), None);
                    self.views_from_callbacks.fetch_add(1, Ordering::SeqCst);
                }
                Ok(())
            }
            fn release_slot(&self, _id: &str) {}
            fn changed(&self, cwd: &str) {
                // Calling `view` directly inside `host.changed` would deadlock if any method held `self.inner`.
                if let Some(e) = self.engine.lock().unwrap().clone() {
                    let _ = e.view(Path::new(cwd), None);
                    self.views_from_callbacks.fetch_add(1, Ordering::SeqCst);
                }
            }
        }

        let proj = tempfile::tempdir().unwrap();
        let support = tempfile::tempdir().unwrap();
        make_project(proj.path(), "echo ok");

        let host = Arc::new(ReentrantHost {
            engine: Mutex::new(None),
            views_from_callbacks: AtomicUsize::new(0),
        });
        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), host.clone()));
        *host.engine.lock().unwrap() = Some(Arc::clone(&engine));

        // 1. Unconfirmed `run()` calling `view()` (this exact path previously deadlocked).
        let unconfirmed = engine.run(proj.path(), None, false).unwrap();
        assert_eq!(unconfirmed.overall, "notRun");

        // 2. `confirm()` invokes `host.changed()` (which calls `view()`) and then `view()`.
        let id = unconfirmed.discovered[0].id.clone();
        let confirmed = engine.confirm(proj.path(), &[id]).unwrap();
        assert_eq!(confirmed.confirmed.len(), 1);

        // 3. Concurrent `run()` + `view()` + `cancel()` while callbacks also invoke `view()`.
        let e1 = Arc::clone(&engine);
        let p1 = proj.path().to_path_buf();
        let viewer = std::thread::spawn(move || {
            for _ in 0..15 {
                let _ = e1.view(&p1, None);
            }
        });
        let _ = engine.run(proj.path(), None, false).unwrap();
        // Deduplicated `run()` hitting `already_done` -> calls `view()`.
        let _ = engine.run(proj.path(), None, false).unwrap();
        viewer.join().unwrap();

        let done = wait_done(&engine, proj.path());
        assert_eq!(done.overall, "passed");
        assert!(host.views_from_callbacks.load(Ordering::SeqCst) > 0);
        // Break reference cycle before drop.
        *host.engine.lock().unwrap() = None;
    }
}
