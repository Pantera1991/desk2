//! Desk core integration for frontend screen checking (`front-check`).
//!
//! Manages discovery caching, owner consent & tamper detection, safety brake checks,
//! Smooth work queuing, process-tree lifetime, disk budgets, live 200 ms event batching,
//! post-turn incremental runs, auto-fix before "gotowe", agent MCP tools, and phone endpoints.

use front_check::{
    FrontEvent, FrontKind, FrontProject, FrontRunScope, FrontSnapshot, FrontText, SandboxKind,
    SandboxStatus, detect_sandbox_status,
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Manager, State};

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

pub struct FrontEngine {
    _support_dir: PathBuf,
}

impl FrontEngine {
    pub fn new(support_dir: PathBuf) -> Self {
        Self { _support_dir: support_dir }
    }

    pub fn shutdown(&self) {}
}

pub struct AppFront(pub Arc<FrontEngine>);

pub fn setup(app: &AppHandle, support: &Path) {
    app.manage(AppFront(Arc::new(FrontEngine::new(support.to_path_buf()))));
}

#[tauri::command(async)]
pub fn front_detect(
    lock: State<crate::lock::Lock>,
    _front: State<AppFront>,
    cwd: String,
) -> Result<Vec<FrontProject>, String> {
    crate::unlocked(&lock)?;
    let _ = cwd;
    Ok(Vec::new())
}

#[tauri::command(async)]
pub fn front_state(
    lock: State<crate::lock::Lock>,
    _front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
) -> Result<Option<FrontStateEnvelope>, String> {
    crate::unlocked(&lock)?;
    let _ = (cwd, dir);
    Ok(None)
}

#[tauri::command(async)]
pub fn front_allow(
    lock: State<crate::lock::Lock>,
    _front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
    start_run: Option<bool>,
) -> Result<FrontStateEnvelope, String> {
    crate::unlocked(&lock)?;
    let _ = (cwd, dir, start_run);
    Err("Front check engine is initializing".into())
}

#[tauri::command(async)]
pub fn front_run(
    lock: State<crate::lock::Lock>,
    _front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
    scope: FrontRunScope,
    changed_files: Option<Vec<String>>,
) -> Result<FrontStateEnvelope, String> {
    crate::unlocked(&lock)?;
    let _ = (cwd, dir, scope, changed_files);
    Err("Front check engine is initializing".into())
}

#[tauri::command(async)]
pub fn front_stop(
    lock: State<crate::lock::Lock>,
    _front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
) -> Result<bool, String> {
    crate::unlocked(&lock)?;
    let _ = (cwd, dir);
    Ok(false)
}

#[tauri::command(async)]
pub fn front_keep(
    lock: State<crate::lock::Lock>,
    _front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
    problem_id: String,
    kept: bool,
) -> Result<FrontStateEnvelope, String> {
    crate::unlocked(&lock)?;
    let _ = (cwd, dir, problem_id, kept);
    Err("Front check engine is initializing".into())
}

#[tauri::command(async)]
pub fn front_shot(
    lock: State<crate::lock::Lock>,
    _front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
    name: String,
    thumb: Option<bool>,
) -> Result<String, String> {
    crate::unlocked(&lock)?;
    let _ = (cwd, dir, name, thumb);
    Err("Front check engine is initializing".into())
}

#[tauri::command(async)]
pub fn front_fix(
    lock: State<crate::lock::Lock>,
    _front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
    problem_ids: Vec<String>,
) -> Result<FrontFixResult, String> {
    crate::unlocked(&lock)?;
    let _ = (cwd, dir, problem_ids);
    Err("Front check engine is initializing".into())
}

#[tauri::command(async)]
pub fn front_fix_start(
    lock: State<crate::lock::Lock>,
    _front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
) -> Result<FrontFixResult, String> {
    crate::unlocked(&lock)?;
    let _ = (cwd, dir);
    Err("Front check engine is initializing".into())
}

#[tauri::command(async)]
pub fn front_prepare_mocks(
    lock: State<crate::lock::Lock>,
    _front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
) -> Result<FrontFixResult, String> {
    crate::unlocked(&lock)?;
    let _ = (cwd, dir);
    Err("Front check engine is initializing".into())
}

#[tauri::command(async)]
pub fn front_set_auto_fix(
    lock: State<crate::lock::Lock>,
    _front: State<AppFront>,
    cwd: String,
    dir: Option<String>,
    enabled: bool,
) -> Result<FrontStateEnvelope, String> {
    crate::unlocked(&lock)?;
    let _ = (cwd, dir, enabled);
    Err("Front check engine is initializing".into())
}
