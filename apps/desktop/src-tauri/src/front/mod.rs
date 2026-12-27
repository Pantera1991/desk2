//! Desk core integration for frontend screen checking (`front-check`).
//!
//! Submodules:
//! - `storage`: 0700/0600 atomic storage in Desk's data folder, same-volume APFS copy placement
//!   via `worktree_disk`, screenshot path validation, 2 GB LRU disk budget, 5 GB min-free check,
//!   worktree map inheritance & removal cleanup.
//! - `consent`: fast discovery cache, owner consent with script/config SHA-256 tamper detection,
//!   safety brake enforcement on start commands, per-project auto-fix preference.
//! - `process`: `process_guard` + pipe-EOF SIGKILL watchdog and startup orphan cleanup.
//! - `sanitize`: untrusted page/log sanitization, `<<<DATA ... DATA>>>` framing, prompt builders.
//! - `engine`: Tauri-free `FrontEngine` with `Host` and `Runner` traits for deterministic testing.

pub mod consent;
pub mod engine;
pub mod process;
pub mod sanitize;
pub mod storage;
#[cfg(test)]
mod tests;

pub use engine::{
    EngineConfig, FrontEngine, Host, PhoneFrontProblem, PhoneFrontState, RealRunner, RunOutput,
    RunRequest, Runner, crop_problem_image,
};

use front_check::{
    FrontEvent, FrontKind, FrontProject, FrontRunScope, FrontSnapshot, FrontText, SandboxKind,
    SandboxStatus, detect_sandbox_status,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager, State};

pub const FRONT_EVENT: &str = "front://event";

/// OS process sandbox availability reported to the UI before the first run.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontSandboxInfo {
    pub kind: SandboxKind,
    pub detail: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warning: Option<FrontText>,
}

impl FrontSandboxInfo {
    pub fn from_status(status: SandboxStatus) -> Self {
        let warning = (status.kind == SandboxKind::Unsupported).then(|| FrontText {
            pl: "Ten system nie ma zapory procesu (sandbox-exec ani bwrap). Desk uruchomi serwer projektu na osobnej kopii bez sekretów, ale bez zapory systemu — potwierdź, czy chcesz uruchomić ten projekt.".into(),
            en: "This system has no process sandbox (sandbox-exec or bwrap). Desk will run the project server on a separate copy without secrets, but without an OS process sandbox — confirm before starting this project.".into(),
        });
        Self {
            kind: status.kind,
            detail: status.detail,
            warning,
        }
    }

    pub fn detect() -> Self {
        Self::from_status(detect_sandbox_status())
    }
}

/// Details shown when consent expired because the start command, package.json scripts,
/// or server configuration changed since the owner approved it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontConsentChange {
    pub files: Vec<String>,
    pub diff: String,
    pub previous_start: String,
    pub current_start: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontAutoFixRecord {
    pub problem_id: String,
    pub title: FrontText,
    pub kind: FrontKind,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontAutoFixSummary {
    pub session_id: String,
    pub rounds: u32,
    pub fixed: Vec<FrontAutoFixRecord>,
    pub remaining: usize,
    pub at_ms: u64,
}

/// Desk-side metadata accompanying a `FrontSnapshot` without modifying `packages/protocol/src/front.ts`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontMeta {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waiting_reason: Option<FrontText>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disk_warning: Option<FrontText>,
    pub sandbox: FrontSandboxInfo,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub consent_changed: Option<FrontConsentChange>,
    pub auto_fix: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_auto_fix: Option<FrontAutoFixSummary>,
    pub unanswered_requests: usize,
    pub has_mock_config: bool,
    pub preexisting_open_problems: usize,
}

/// Initial state returned by `front_state` and mutating commands.
/// Clients apply `FrontEventBatch` packets with `batch.seq > envelope.seq` in order.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontStateEnvelope {
    pub seq: u64,
    pub snapshot: FrontSnapshot,
    pub meta: FrontMeta,
}

/// Ordered ~200 ms event batch emitted on `front://event` to the main window and subscribed phones.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontEventBatch {
    pub root: String,
    pub dir: String,
    pub seq: u64,
    pub events: Vec<FrontEvent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meta: Option<FrontMeta>,
}

/// Result of dispatching a fix or mock-preparation task to a session.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontFixResult {
    pub session_id: String,
    pub opened_new: bool,
    pub problem_ids: Vec<String>,
}

/// Deferred "gotowe" notifications held briefly while post-turn auto-fix checks run (Point 16).
static DEFERRED_DONE: OnceLock<Mutex<HashMap<String, crate::owner_events::News>>> = OnceLock::new();

fn deferred_map() -> &'static Mutex<HashMap<String, crate::owner_events::News>> {
    DEFERRED_DONE.get_or_init(|| Mutex::new(HashMap::new()))
}

struct TauriFrontHost {
    app: AppHandle,
}

impl Host for TauriFrontHost {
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

    fn emit(&self, batch: FrontEventBatch) {
        // Point 3: events go ONLY to the main window (never untrusted preview windows).
        // Phones watching this project pull ordered batches via `phone_events_since`.
        let _ = self.app.emit_to("main", FRONT_EVENT, &batch);
    }

    fn dispatch_to_session(
        &self,
        cwd: &Path,
        preferred_session: Option<&str>,
        text: &str,
        open_if_missing: bool,
    ) -> Result<(String, bool), String> {
        if self.app.try_state::<crate::lock::Lock>().is_some_and(|l| l.is_locked()) {
            return Err(tr!(
                "Desk jest zablokowany — odblokuj go przed wysłaniem zadania.",
                "Desk is locked — unlock it before dispatching a task."
            )
            .into());
        }

        let cwd_canon = storage::canonical_path(cwd);

        // 1. Prefer the specified session if it is still open.
        if let Some(slug) = preferred_session {
            if let Ok(_) = crate::phone_host::assign(&self.app, slug, text) {
                return Ok((slug.to_string(), false));
            }
        }

        // 2. Otherwise look for an active non-shell session in `cwd`.
        let matching_slug = self
            .app
            .try_state::<crate::App>()
            .zip(self.app.try_state::<crate::chat::Chats>())
            .and_then(|(app_state, chats)| {
                let mut candidates: Vec<_> = app_state
                    .tiles(&chats)
                    .into_iter()
                    .filter(|t| {
                        t.info.agent != "shell"
                            && t.info.agent != "run"
                            && storage::canonical_path(Path::new(&t.info.path)) == cwd_canon
                    })
                    .collect();
                candidates.sort_by_key(|t| std::cmp::Reverse(t.info.instance));
                candidates.into_iter().next().map(|t| t.info.slug)
            });

        if let Some(slug) = matching_slug {
            crate::phone_host::assign(&self.app, &slug, text)?;
            return Ok((slug, false));
        }

        if !open_if_missing {
            return Err("No active session in this folder".into());
        }

        // 3. Open a new session in `cwd` through Desk's existing session launcher (`phone_host::start_in`).
        let agent = pick_default_agent(&self.app)?;
        let res = crate::phone_host::start_in(
            &self.app,
            cwd_canon.to_string_lossy().into_owned(),
            agent,
            Some(text.to_string()),
            None,
        )?;
        let slug = res["slug"]
            .as_str()
            .unwrap_or("new-session")
            .to_string();
        Ok((slug, true))
    }

    fn ai_limit_exhausted(&self, session_id: &str) -> bool {
        let Some((agent, account)) = crate::phone_host::chat_agent(&self.app, session_id).or_else(|| {
            let app_state = self.app.try_state::<crate::App>()?;
            let chats = self.app.try_state::<crate::chat::Chats>()?;
            app_state
                .tiles(&chats)
                .into_iter()
                .find(|t| t.info.slug == session_id)
                .map(|t| (t.info.agent, Some(t.info.account)))
        }) else {
            return false;
        };
        let agent_key = if agent == "antigravity" {
            "agy"
        } else {
            agent.as_str()
        };
        let avail = crate::routing_runtime::current_availability(&[agent_key]);
        crate::routing_runtime::limited(&avail, agent_key, &account.unwrap_or_default(), "-")
            .is_some()
    }

    fn deliver_deferred_done(&self, session_id: &str, _cwd: &Path) {
        let held = deferred_map()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(session_id);
        if let Some(news) = held {
            crate::owner_events::deliver_deferred(&self.app, news);
        }
    }
}

fn pick_default_agent(app: &AppHandle) -> Result<String, String> {
    let layout = app
        .try_state::<crate::App>()
        .map(|s| crate::layout::load(&s.layout_path))
        .unwrap_or_default();
    let available = crate::agents::list_available(&layout.agents);
    if !layout.leader_agent.is_empty()
        && available.iter().any(|a| a.id == layout.leader_agent && a.installed)
    {
        return Ok(layout.leader_agent);
    }
    for pref in ["claude", "codex", "gemini", "opencode"] {
        if available.iter().any(|a| a.id == pref && a.installed) {
            return Ok(pref.to_string());
        }
    }
    available
        .into_iter()
        .find(|a| a.installed && a.id != "shell")
        .map(|a| a.id)
        .ok_or_else(|| {
            tr!(
                "Brak zainstalowanego agenta do naprawy.",
                "No installed agent is available to fix the issues."
            )
            .into()
        })
}

pub struct AppFront(pub Arc<FrontEngine>);

pub fn setup(app: &AppHandle, support: &Path) {
    let host = Arc::new(TauriFrontHost { app: app.clone() });
    app.manage(AppFront(Arc::new(FrontEngine::new(
        support.to_path_buf(),
        host,
    ))));
}

// --------------------------------------------------------- Lifecycle hooks ----

/// Resolve the folder of a chat or terminal session by its id/slug.
fn session_cwd<R: tauri::Runtime>(app: &AppHandle<R>, session_or_chat_id: &str) -> Option<(String, PathBuf)> {
    let slug = ["tile:", crate::chat::TILE_CHAT]
        .iter()
        .find_map(|p| session_or_chat_id.strip_prefix(p))
        .unwrap_or(session_or_chat_id);
    let app_state = app.try_state::<crate::App>()?;
    let chats = app.try_state::<crate::chat::Chats>()?;
    let tile = app_state
        .tiles(&chats)
        .into_iter()
        .find(|t| t.info.slug == slug)?;
    if tile.info.path.is_empty() {
        return None;
    }
    Some((slug.to_string(), PathBuf::from(tile.info.path)))
}

/// Human sent a message in a chat tile — resets auto-fix round budget and stops any active check.
pub fn on_human_chat_message<R: tauri::Runtime>(app: &AppHandle<R>, chat_id: &str) {
    let Some(front) = app.try_state::<AppFront>() else {
        return;
    };
    if let Some((slug, cwd)) = session_cwd(app, chat_id) {
        front.0.on_human_turn(&cwd, &slug);
    }
}

/// Terminal hook event observed in `state_watch.rs`.
pub fn on_terminal_hook(app: &AppHandle, state: &crate::hooks::SessionState) {
    let Some(front) = app.try_state::<AppFront>() else {
        return;
    };
    let Some((slug, cwd)) = session_cwd(app, &state.slug) else {
        return;
    };
    if state.event == "UserPromptSubmit" {
        front.0.on_human_turn(&cwd, &slug);
    } else if state.state == crate::hooks::State::Working {
        front.0.on_agent_turn_start(&cwd);
    }
}

/// Chat backend emitted `TurnStart` — interrupts any running check in that folder (Point 10).
pub fn on_chat_turn_start<R: tauri::Runtime>(app: &AppHandle<R>, chat_id: &str) {
    let Some(front) = app.try_state::<AppFront>() else {
        return;
    };
    if let Some((_, cwd)) = session_cwd(app, chat_id) {
        front.0.on_agent_turn_start(&cwd);
    }
}

/// Chat backend emitted `TurnEnd` (works even if the Desk window is closed — Point 10).
pub fn on_chat_turn_end<R: tauri::Runtime>(app: &AppHandle<R>, chat_id: &str, interrupted: bool, errored: bool) {
    if interrupted || errored {
        return;
    }
    let Some(front) = app.try_state::<AppFront>() else {
        return;
    };
    if let Some((slug, cwd)) = session_cwd(app, chat_id) {
        let _ = front.0.on_agent_turn_end(&cwd, &slug);
    }
}

/// Intercepts a `What::Finished` ("gotowe") notification in `owner_events::tell` (Points 10 & 16).
/// Returns `Some(news)` to deliver immediately, or `None` if held while post-turn check +
/// auto-fix evaluates (in which case `deliver_deferred_done` will release it).
pub fn intercept_finished(
    app: &AppHandle,
    news: crate::owner_events::News,
) -> Option<crate::owner_events::News> {
    let Some(front) = app.try_state::<AppFront>() else {
        return Some(news);
    };
    let chat_id = news.entry.chat.clone();
    let cwd = session_cwd(app, &chat_id)
        .map(|(_, p)| p)
        .or_else(|| {
            (!news.entry.project.is_empty()).then(|| PathBuf::from(&news.entry.project))
        });
    let Some(cwd) = cwd else {
        return Some(news);
    };

    // Store before triggering so a synchronous/fast completion always finds the held entry.
    {
        let mut map = deferred_map().lock().unwrap_or_else(|e| e.into_inner());
        map.insert(chat_id.clone(), news);
    }
    let deferred = front.0.on_agent_turn_end(&cwd, &chat_id);
    if deferred {
        None
    } else {
        deferred_map()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&chat_id)
    }
}

/// Called whenever Desk removes a git worktree so its front cache, shots, and copies are deleted.
pub fn cleanup_removed_worktree(support_dir: &Path, worktree_cwd: &Path) {
    let _ = storage::cleanup_worktree(support_dir, worktree_cwd);
}

// --------------------------------------------------------- Tauri commands ----

#[tauri::command(async)]
pub fn front_detect(
    lock: State<crate::lock::Lock>,
    front: State<AppFront>,
    cwd: String,
) -> Result<Vec<FrontProject>, String> {
    crate::unlocked(&lock)?;
    Ok(front.0.detect(Path::new(&cwd)))
}

#[tauri::command(async)]
pub fn front_state(
    lock: State<crate::lock::Lock>,
    front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
) -> Result<Option<FrontStateEnvelope>, String> {
    crate::unlocked(&lock)?;
    Ok(front.0.state(Path::new(&cwd), dir.as_deref()))
}

#[tauri::command(async)]
pub fn front_allow(
    lock: State<crate::lock::Lock>,
    front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
    start_run: Option<bool>,
) -> Result<FrontStateEnvelope, String> {
    crate::unlocked(&lock)?;
    front
        .0
        .allow(Path::new(&cwd), dir.as_deref(), start_run.unwrap_or(true))
}

#[tauri::command(async)]
pub fn front_run(
    lock: State<crate::lock::Lock>,
    front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
    scope: FrontRunScope,
    changed_files: Option<Vec<String>>,
) -> Result<FrontStateEnvelope, String> {
    crate::unlocked(&lock)?;
    front.0.run(
        Path::new(&cwd),
        dir.as_deref(),
        scope,
        changed_files.unwrap_or_default(),
    )
}

#[tauri::command(async)]
pub fn front_stop(
    lock: State<crate::lock::Lock>,
    front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
) -> Result<bool, String> {
    crate::unlocked(&lock)?;
    Ok(front.0.stop(Path::new(&cwd), dir.as_deref()))
}

#[tauri::command(async)]
pub fn front_keep(
    lock: State<crate::lock::Lock>,
    front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
    problem_id: String,
    kept: bool,
) -> Result<FrontStateEnvelope, String> {
    crate::unlocked(&lock)?;
    front
        .0
        .set_kept(Path::new(&cwd), dir.as_deref(), &problem_id, kept)
}

#[tauri::command(async)]
pub fn front_shot(
    lock: State<crate::lock::Lock>,
    front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
    name: String,
    thumb: Option<bool>,
) -> Result<String, String> {
    crate::unlocked(&lock)?;
    front
        .0
        .shot(Path::new(&cwd), dir.as_deref(), &name, thumb.unwrap_or(false))
}

#[tauri::command(async)]
pub fn front_fix(
    lock: State<crate::lock::Lock>,
    front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
    problem_ids: Vec<String>,
) -> Result<FrontFixResult, String> {
    crate::unlocked(&lock)?;
    front
        .0
        .fix_problems(Path::new(&cwd), dir.as_deref(), &problem_ids)
}

#[tauri::command(async)]
pub fn front_fix_start(
    lock: State<crate::lock::Lock>,
    front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
) -> Result<FrontFixResult, String> {
    crate::unlocked(&lock)?;
    front.0.fix_start(Path::new(&cwd), dir.as_deref())
}

#[tauri::command(async)]
pub fn front_prepare_mocks(
    lock: State<crate::lock::Lock>,
    front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
) -> Result<FrontFixResult, String> {
    crate::unlocked(&lock)?;
    front.0.prepare_mocks(Path::new(&cwd), dir.as_deref())
}

#[tauri::command(async)]
pub fn front_set_auto_fix(
    lock: State<crate::lock::Lock>,
    front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
    enabled: bool,
) -> Result<FrontStateEnvelope, String> {
    crate::unlocked(&lock)?;
    front
        .0
        .set_auto_fix(Path::new(&cwd), dir.as_deref(), enabled)
}
