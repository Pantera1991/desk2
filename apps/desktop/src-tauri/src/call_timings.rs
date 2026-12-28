//! Local-only latency log for voice calls.
//! Stores ONLY stage durations (ms) and route/agent/model identifiers — never speech text or audio.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

pub const MAX_CALL_TIMINGS: usize = 50;
pub const CALL_TIMING_KIND_BARGE_IN: &str = "barge_in";
const FILE_NAME: &str = "call-timings.json";

/// One completed voice-call reply timing or cut-in silence trace (metadata and ms only).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CallTimingEntry {
    /// Unix timestamp in seconds when the reply started speaking or cut-in was detected.
    pub ts: u64,
    /// Path identifier: `"codex"`, `"codex_stt"`, `"phone"`, or `"whisper"`.
    pub route: String,
    /// Agent identifier (e.g. `"claude"`, `"codex"`, `"gemini"`), empty if none.
    pub agent: String,
    /// Model identifier if configured, empty for default.
    pub model: String,
    /// Milliseconds from end of user speech to recognized text (STT paths only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stt_ms: Option<u32>,
    /// Milliseconds from recognized text (or handoff start) to first agent reply chunk.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_ms: Option<u32>,
    /// Milliseconds from first agent reply chunk to first outgoing audio frame.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tts_ms: Option<u32>,
    /// Milliseconds from end of user speech to first outgoing audio frame, or cut-in to quiet.
    pub total_ms: u32,
    /// Optional record kind: omitted for normal reply timings, `"barge_in"` for cut-in traces.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

static FILE_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

fn path_in(support_dir: &Path) -> PathBuf {
    support_dir.join(FILE_NAME)
}

fn load_unlocked(support_dir: &Path) -> Vec<CallTimingEntry> {
    let Ok(raw) = fs::read_to_string(path_in(support_dir)) else {
        return Vec::new();
    };
    let mut entries: Vec<CallTimingEntry> = serde_json::from_str(&raw).unwrap_or_default();
    if entries.len() > MAX_CALL_TIMINGS {
        let drop_count = entries.len() - MAX_CALL_TIMINGS;
        entries.drain(..drop_count);
    }
    entries
}

/// Reads up to the last `MAX_CALL_TIMINGS` (50) timing records from disk.
pub fn list(support_dir: &Path) -> Vec<CallTimingEntry> {
    let _guard = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    load_unlocked(support_dir)
}

/// Appends one timing entry and keeps only the latest `MAX_CALL_TIMINGS` (50) entries.
pub fn record(support_dir: &Path, entry: CallTimingEntry) {
    let _guard = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut entries = load_unlocked(support_dir);
    entries.push(entry);
    if entries.len() > MAX_CALL_TIMINGS {
        let drop_count = entries.len() - MAX_CALL_TIMINGS;
        entries.drain(..drop_count);
    }
    let _ = fs::create_dir_all(support_dir);
    let target = path_in(support_dir);
    let tmp = support_dir.join(format!("{FILE_NAME}.tmp"));
    if let Ok(json) = serde_json::to_string(&entries)
        && fs::write(&tmp, json).is_ok()
    {
        let _ = fs::rename(&tmp, &target);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "desk-call-timings-{name}-{}-{}",
            std::process::id(),
            crate::remote::now()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn keeps_only_last_50_entries_without_any_content_fields() {
        let dir = temp_dir("cap50");
        for i in 0..60u32 {
            record(
                &dir,
                CallTimingEntry {
                    ts: 1_700_000_000 + u64::from(i),
                    route: "whisper".into(),
                    agent: "claude".into(),
                    model: "sonnet".into(),
                    stt_ms: Some(400),
                    agent_ms: Some(1200 + i),
                    tts_ms: Some(350),
                    total_ms: 1950 + i,
                    kind: None,
                },
            );
        }
        record(
            &dir,
            CallTimingEntry {
                ts: 1_700_000_060,
                route: "codex".into(),
                agent: "claude".into(),
                model: "sonnet".into(),
                stt_ms: None,
                agent_ms: None,
                tts_ms: None,
                total_ms: 215,
                kind: Some(CALL_TIMING_KIND_BARGE_IN.into()),
            },
        );
        let entries = list(&dir);
        assert_eq!(entries.len(), MAX_CALL_TIMINGS);
        assert_eq!(entries.first().unwrap().ts, 1_700_000_011);
        assert_eq!(entries.last().unwrap().ts, 1_700_000_060);
        assert_eq!(entries.last().unwrap().kind.as_deref(), Some(CALL_TIMING_KIND_BARGE_IN));
        assert_eq!(entries.last().unwrap().total_ms, 215);

        let raw = fs::read_to_string(path_in(&dir)).unwrap();
        assert!(!raw.contains("text"));
        assert!(!raw.contains("transcript"));
        assert!(!raw.contains("audio"));
        let _ = fs::remove_dir_all(&dir);
    }
}
