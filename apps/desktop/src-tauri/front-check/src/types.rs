//! Protocol types matching `packages/protocol/src/front.ts` plus engine map/config structures.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FrontSize {
    Phone,
    Tablet,
    Desktop,
}

impl FrontSize {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Phone => "phone",
            Self::Tablet => "tablet",
            Self::Desktop => "desktop",
        }
    }

    pub fn viewport(self) -> (u32, u32, bool) {
        match self {
            Self::Phone => (390, 844, true),
            Self::Tablet => (820, 1180, true),
            Self::Desktop => (1280, 820, false),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum FrontDataMode {
    #[default]
    Normal,
    Empty,
    Error,
    Long,
}

impl FrontDataMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Normal => "normal",
            Self::Empty => "empty",
            Self::Error => "error",
            Self::Long => "long",
        }
    }

    pub fn all() -> Vec<Self> {
        vec![Self::Normal, Self::Empty, Self::Error, Self::Long]
    }
}

/// What Desk recognised in a folder before it started anything.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontProject {
    pub root: String,
    pub dir: String,
    pub label: String,
    pub start: String,
    pub screens: usize,
    pub sizes: Vec<FrontSize>,
    pub themes: Vec<String>,
    pub languages: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub data_modes: Vec<FrontDataMode>,
    pub allowed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FrontStepAct {
    Open,
    Click,
    Type,
    Key,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontStep {
    pub act: FrontStepAct,
    pub target: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontState {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    pub screen: String,
    pub name: String,
    pub steps: Vec<FrontStep>,
    pub files: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FrontViewStatus {
    Waiting,
    Checking,
    Ok,
    Problem,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontView {
    pub id: String,
    pub state: String,
    pub size: FrontSize,
    pub theme: String,
    pub language: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<FrontDataMode>,
    pub status: FrontViewStatus,
    pub changed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FrontPhase {
    Starting,
    Mapping,
    Checking,
    Done,
    Stopped,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SkipWhy {
    Login,
    Server,
    Time,
    Unreachable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontSkipped {
    pub what: String,
    pub why: SkipWhy,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontRun {
    pub id: String,
    pub phase: FrontPhase,
    pub started_at: u64,
    pub ms: u64,
    pub states: usize,
    pub views: usize,
    pub checked: usize,
    pub changed: usize,
    pub problems: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub skipped: Vec<FrontSkipped>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontProblemPlace {
    pub view: String,
    pub rects: Vec<FrontRect>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FrontSeverity {
    High,
    Medium,
    Low,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FrontProblemStatus {
    New,
    Fixing,
    Checking,
    Fixed,
    Back,
    Kept,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontProblem {
    pub id: String,
    pub kind: String,
    pub severity: FrontSeverity,
    pub title: String,
    pub why: String,
    pub places: Vec<FrontProblemPlace>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steps: Option<Vec<FrontStep>>,
    pub status: FrontProblemStatus,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum FrontEvent {
    Run { run: FrontRun },
    States { run: String, states: Vec<FrontState> },
    Views { run: String, views: Vec<FrontView> },
    Problems { run: String, problems: Vec<FrontProblem> },
}

/// Engine-internal cached baseline for a single view (snapshot hash + screenshot hash).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewBaseline {
    pub snapshot_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub screenshot_hash: Option<String>,
}

/// Engine-internal metadata for a discovered state (stored alongside `FrontState` in map.json).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StateMeta {
    pub fingerprint: String,
    pub url: String,
    /// Concrete CSS/selector hints parallel to `FrontState::steps` for reliable replay.
    #[serde(default)]
    pub selectors: Vec<String>,
}

/// Persisted project state map written by `map` and consumed by `check`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontMap {
    pub version: u32,
    pub project: FrontProject,
    pub states: Vec<FrontState>,
    pub meta: BTreeMap<String, StateMeta>,
    pub baselines: BTreeMap<String, ViewBaseline>,
    pub skipped: Vec<FrontSkipped>,
    #[serde(default)]
    pub shared_files: Vec<String>,
    pub mapped_at: u64,
    pub timing_ms: MapTiming,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MapTiming {
    pub discover_ms: u64,
    pub copy_ms: u64,
    pub server_start_ms: u64,
    pub browser_start_ms: u64,
    pub crawl_ms: u64,
    pub coverage_ms: u64,
    pub snapshot_ms: u64,
    pub screenshot_ms: u64,
    pub probe_ms: u64,
    pub total_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckTiming {
    pub impact_ms: u64,
    pub replay_ms: u64,
    pub snapshot_ms: u64,
    pub screenshot_ms: u64,
    pub probe_ms: u64,
    pub total_ms: u64,
    pub states_total: usize,
    pub states_selected: usize,
    pub views_checked: usize,
    pub views_changed: usize,
    pub screenshots_taken: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VariantSpec {
    pub size: FrontSize,
    pub theme: String,
    pub language: String,
    pub data: FrontDataMode,
}

impl VariantSpec {
    pub fn key(&self) -> String {
        format!(
            "{}-{}-{}-{}",
            self.size.as_str(),
            self.theme,
            self.language,
            self.data.as_str()
        )
    }

    pub fn default_desktop() -> Self {
        Self {
            size: FrontSize::Desktop,
            theme: "light".into(),
            language: "en".into(),
            data: FrontDataMode::Normal,
        }
    }
}

pub fn now_unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
