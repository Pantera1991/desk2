//! Per-conversation persistent history stored as owner-only atomic JSON files in
//! `<support_dir>/chat-history/`. Replaces `localStorage` turn storage so chats
//! (Sesje tiles, Rozmowy, bots, and undo snapshots for closed sessions) keep
//! their full history without the 5 MB WebView quota or 60-turn cap.
//!
//! Security boundary:
//! - Only invoked from Desk's own windows (`main` and `session-*`).
//! - Never exposed via MCP (`mcp.rs`) or the paired phone server (`phone.rs` / `remote.rs`).
//! - Refuses all reads, listings, copies, deletes, stats and transcript recovery while Desk is
//!   locked (`unlocked(&lock)`).
//! - Allows `chat_history_write` and `chat_history_patch_meta` from Desk's own windows even while
//!   Desk is locked, because agents keep answering while the owner is away and must never lose turns.
//! - Temporary conversations (`meta.temporary == true`) are never persisted.
//! - Directory is `0700` and every file is written atomically with `0600` on Unix.

mod recovery;

use crate::accounts::{self, Account, write_atomic};
use crate::chat::unlocked;
use crate::{env, lock};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

const FOLDER: &str = "chat-history";
const INDEX_FILE: &str = "index.json";
const SCHEMA_VERSION: u32 = 1;
const MAX_ID_BYTES: usize = 256;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

fn default_version() -> u32 {
    SCHEMA_VERSION
}

fn deserialize_some<'de, T, D>(deserializer: D) -> Result<Option<T>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

pub(crate) fn allowed_webview(label: &str) -> bool {
    label == "main" || label.starts_with("session-")
}

fn validate_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > MAX_ID_BYTES || id.chars().any(char::is_control) {
        return Err("invalid conversation id".into());
    }
    Ok(())
}

fn sha256_hex(input: &str) -> String {
    Sha256::digest(input.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis().min(i64::MAX as u128) as i64)
}

fn is_temporary_meta(meta: &Value) -> bool {
    meta.get("temporary").and_then(Value::as_bool) == Some(true)
}

fn ensure_dir(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Progress of read-only recovery from an agent's own transcript file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveredState {
    pub session_id: String,
    /// Byte offset in the agent transcript up to which earlier turns have been imported.
    /// `0` together with `complete == true` means the whole transcript has been covered.
    pub byte_offset: u64,
    pub complete: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transcript_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
}

/// Full conversation record stored as one JSON file on disk.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredConversation {
    #[serde(default = "default_version")]
    pub version: u32,
    pub id: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub meta: Value,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub usage: Option<Value>,
    #[serde(default)]
    pub turns: Vec<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub carry_over: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub move_from: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recovered: Option<RecoveredState>,
    #[serde(default)]
    pub updated_at: i64,
}

/// Lightweight metadata entry stored in `index.json` (never holds turn bodies).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatHistoryIndexEntry {
    pub id: String,
    pub kind: String,
    #[serde(default)]
    pub meta: Value,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub usage: Option<Value>,
    pub at: i64,
    pub turn_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_turn_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub carry_over: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub move_from: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default)]
    pub recovered_complete: bool,
    #[serde(default)]
    pub has_more_in_transcript: bool,
    #[serde(default)]
    pub byte_size: u64,
    pub updated_at: i64,
}

/// Windowed slice of one conversation returned to the UI.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatHistoryPage {
    pub id: String,
    pub kind: String,
    pub meta: Value,
    pub session_id: Option<String>,
    pub usage: Option<Value>,
    pub turns: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub carry_over: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub move_from: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    pub start_offset: usize,
    pub total_turns: usize,
    pub has_more: bool,
    pub has_more_in_transcript: bool,
    pub recovered_complete: bool,
    pub updated_at: i64,
}

/// Metadata-only update that preserves existing turns on disk untouched.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetaPatch {
    pub kind: Option<String>,
    pub meta: Option<Value>,
    #[serde(default, deserialize_with = "deserialize_some")]
    pub session_id: Option<Option<String>>,
    pub usage: Option<Value>,
    #[serde(default, deserialize_with = "deserialize_some")]
    pub owner: Option<Option<Value>>,
    pub carry_over: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_some")]
    pub move_from: Option<Option<Value>>,
    pub cwd: Option<String>,
}

/// Request to recover missing earlier turns from an agent's own transcript (read-only).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoverRequest {
    pub id: String,
    pub agent: String,
    #[serde(default)]
    pub account: Option<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    pub session_id: String,
    #[serde(default)]
    pub older_chunk: bool,
    #[serde(default)]
    pub limit: Option<usize>,
}

/// Outcome of read-only transcript recovery.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoverResult {
    pub prepended_turns: Vec<Value>,
    pub added_total: usize,
    pub total_turns: usize,
    pub start_offset: usize,
    pub has_more_on_disk: bool,
    pub has_more_in_transcript: bool,
    pub complete: bool,
    pub found_transcript: bool,
}

/// Disk-usage summary for optional owner-initiated cleanup (read-only; never deletes anything).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatHistoryStats {
    pub total_conversations: usize,
    pub total_bytes: u64,
    pub oldest_at: Option<i64>,
    pub older_than_30d_count: usize,
    pub older_than_30d_bytes: u64,
    pub older_than_90d_count: usize,
    pub older_than_90d_bytes: u64,
    pub older_than_180d_count: usize,
    pub older_than_180d_bytes: u64,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct DiskIndex {
    #[serde(default = "default_version")]
    version: u32,
    #[serde(default)]
    entries: BTreeMap<String, ChatHistoryIndexEntry>,
}

fn turn_time(turn: &Value) -> Option<i64> {
    turn.get("at").and_then(Value::as_i64)
}

fn index_entry_of(record: &StoredConversation, byte_size: u64) -> ChatHistoryIndexEntry {
    let created_at = record
        .meta
        .get("createdAt")
        .and_then(Value::as_i64)
        .unwrap_or(record.updated_at);
    let first_turn_at = record.turns.first().and_then(turn_time);
    let at = record
        .turns
        .last()
        .and_then(turn_time)
        .unwrap_or(created_at);
    let recovered_complete = record.recovered.as_ref().is_some_and(|r| r.complete);
    let has_more_in_transcript = record
        .recovered
        .as_ref()
        .is_some_and(|r| !r.complete && r.byte_offset > 0);
    ChatHistoryIndexEntry {
        id: record.id.clone(),
        kind: record.kind.clone(),
        meta: record.meta.clone(),
        session_id: record.session_id.clone(),
        usage: record.usage.clone(),
        at,
        turn_count: record.turns.len(),
        first_turn_at,
        owner: record.owner.clone(),
        carry_over: record.carry_over,
        move_from: record.move_from.clone(),
        cwd: record.cwd.clone(),
        recovered_complete,
        has_more_in_transcript,
        byte_size,
        updated_at: record.updated_at,
    }
}

fn apply_patch(record: &mut StoredConversation, patch: MetaPatch) -> Result<(), String> {
    if let Some(meta) = patch.meta {
        if is_temporary_meta(&meta) {
            return Err("temporary conversations are not stored".into());
        }
        record.meta = meta;
    }
    if let Some(kind) = patch.kind {
        record.kind = kind;
    }
    if let Some(session_id) = patch.session_id {
        if record.session_id != session_id {
            // Session changed: any prior transcript cursor belongs to the old session.
            record.recovered = None;
        }
        record.session_id = session_id;
    }
    if let Some(usage) = patch.usage {
        record.usage = Some(usage);
    }
    if let Some(owner) = patch.owner {
        record.owner = owner;
    }
    if let Some(carry_over) = patch.carry_over {
        record.carry_over = if carry_over { Some(true) } else { None };
    }
    if let Some(move_from) = patch.move_from {
        record.move_from = move_from;
    }
    if let Some(cwd) = patch.cwd {
        record.cwd = Some(cwd);
    }
    record.updated_at = now_ms();
    Ok(())
}

/// Thread-safe file store for Desk's conversation history.
pub struct ChatHistory {
    dir: PathBuf,
    lock: Mutex<()>,
}

impl ChatHistory {
    pub fn new(support_dir: &Path) -> Self {
        Self {
            dir: support_dir.join(FOLDER),
            lock: Mutex::new(()),
        }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn file_path(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{}.json", sha256_hex(id)))
    }

    fn index_path(&self) -> PathBuf {
        self.dir.join(INDEX_FILE)
    }

    fn read_file_raw(&self, path: &Path) -> Result<Option<(StoredConversation, u64)>, String> {
        let bytes = match fs::read(path) {
            Ok(b) => b,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.to_string()),
        };
        let len = bytes.len() as u64;
        let record: StoredConversation =
            serde_json::from_slice(&bytes).map_err(|e| format!("corrupt history file: {e}"))?;
        Ok(Some((record, len)))
    }

    fn load_or_rebuild_index(&self) -> Result<DiskIndex, String> {
        let path = self.index_path();
        if let Ok(bytes) = fs::read(&path)
            && let Ok(index) = serde_json::from_slice::<DiskIndex>(&bytes)
        {
            return Ok(index);
        }
        let mut index = DiskIndex {
            version: SCHEMA_VERSION,
            entries: BTreeMap::new(),
        };
        let Ok(entries) = fs::read_dir(&self.dir) else {
            return Ok(index);
        };
        for entry in entries.flatten() {
            let p = entry.path();
            if p.file_name().and_then(|n| n.to_str()) == Some(INDEX_FILE) {
                continue;
            }
            if p.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            if let Ok(Some((rec, len))) = self.read_file_raw(&p)
                && !rec.id.is_empty()
                && !is_temporary_meta(&rec.meta)
            {
                index.entries.insert(rec.id.clone(), index_entry_of(&rec, len));
            }
        }
        if !index.entries.is_empty() {
            let _ = self.save_index(&index);
        }
        Ok(index)
    }

    fn save_index(&self, index: &DiskIndex) -> Result<(), String> {
        ensure_dir(&self.dir)?;
        let bytes = serde_json::to_vec(index).map_err(|e| e.to_string())?;
        write_atomic(&self.index_path(), &bytes)
    }

    pub fn list(&self) -> Result<Vec<ChatHistoryIndexEntry>, String> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let index = self.load_or_rebuild_index()?;
        let mut out: Vec<ChatHistoryIndexEntry> = index.entries.into_values().collect();
        out.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| a.id.cmp(&b.id)));
        Ok(out)
    }

    pub fn read_page(
        &self,
        id: &str,
        limit: Option<usize>,
        before: Option<usize>,
    ) -> Result<Option<ChatHistoryPage>, String> {
        validate_id(id)?;
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let Some((record, _)) = self.read_file_raw(&self.file_path(id))? else {
            return Ok(None);
        };
        let total = record.turns.len();
        let end = before.map_or(total, |b| b.min(total));
        let start = match limit {
            Some(n) => end.saturating_sub(n),
            None => 0,
        };
        let turns = record.turns[start..end].to_vec();
        let recovered_complete = record.recovered.as_ref().is_some_and(|r| r.complete);
        let has_more_in_transcript = record
            .recovered
            .as_ref()
            .is_some_and(|r| !r.complete && r.byte_offset > 0);
        Ok(Some(ChatHistoryPage {
            id: record.id,
            kind: record.kind,
            meta: record.meta,
            session_id: record.session_id,
            usage: record.usage,
            turns,
            owner: record.owner,
            carry_over: record.carry_over,
            move_from: record.move_from,
            cwd: record.cwd,
            start_offset: start,
            total_turns: total,
            has_more: start > 0,
            has_more_in_transcript,
            recovered_complete,
            updated_at: record.updated_at,
        }))
    }

    pub fn write(
        &self,
        mut record: StoredConversation,
        keep_prefix: usize,
        verify: bool,
        only_if_longer: bool,
    ) -> Result<ChatHistoryIndexEntry, String> {
        validate_id(&record.id)?;
        if is_temporary_meta(&record.meta) {
            return Err("temporary conversations are not stored".into());
        }
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        ensure_dir(&self.dir)?;
        let path = self.file_path(&record.id);

        if let Ok(Some((existing, existing_len))) = self.read_file_raw(&path) {
            if only_if_longer
                && existing.turns.len() >= record.turns.len()
                && (!existing.turns.is_empty() || record.turns.is_empty())
                && (existing.session_id.is_some() || record.session_id.is_none())
            {
                let entry = index_entry_of(&existing, existing_len);
                let mut index = self.load_or_rebuild_index()?;
                if index.entries.get(&existing.id) != Some(&entry) {
                    index.entries.insert(existing.id.clone(), entry.clone());
                    self.save_index(&index)?;
                }
                return Ok(entry);
            }
            if keep_prefix > 0 {
                let take = keep_prefix.min(existing.turns.len());
                let mut merged = Vec::with_capacity(take + record.turns.len());
                merged.extend_from_slice(&existing.turns[..take]);
                merged.extend(record.turns);
                record.turns = merged;
            }
            if record.recovered.is_none()
                && existing.session_id == record.session_id
                && existing.session_id.is_some()
            {
                record.recovered = existing.recovered;
            }
        }

        record.version = SCHEMA_VERSION;
        if record.updated_at == 0 {
            record.updated_at = now_ms();
        }
        let bytes = serde_json::to_vec(&record).map_err(|e| e.to_string())?;
        write_atomic(&path, &bytes)?;

        if verify {
            let Some((back, _)) = self.read_file_raw(&path)? else {
                return Err("verification failed: written history file missing".into());
            };
            if back.id != record.id
                || back.turns.len() != record.turns.len()
                || back.session_id != record.session_id
            {
                return Err("verification failed: written history file content mismatch".into());
            }
        }

        let entry = index_entry_of(&record, bytes.len() as u64);
        let mut index = self.load_or_rebuild_index()?;
        index.entries.insert(record.id.clone(), entry.clone());
        self.save_index(&index)?;
        Ok(entry)
    }

    pub fn patch_meta(
        &self,
        id: &str,
        patch: MetaPatch,
    ) -> Result<Option<ChatHistoryIndexEntry>, String> {
        validate_id(id)?;
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let path = self.file_path(id);
        let Some((mut record, _)) = self.read_file_raw(&path)? else {
            return Ok(None);
        };
        apply_patch(&mut record, patch)?;
        let bytes = serde_json::to_vec(&record).map_err(|e| e.to_string())?;
        write_atomic(&path, &bytes)?;
        let entry = index_entry_of(&record, bytes.len() as u64);
        let mut index = self.load_or_rebuild_index()?;
        index.entries.insert(record.id.clone(), entry.clone());
        self.save_index(&index)?;
        Ok(Some(entry))
    }

    pub fn copy(
        &self,
        from_id: &str,
        to_id: &str,
        to_kind: &str,
        patch: Option<MetaPatch>,
    ) -> Result<Option<ChatHistoryIndexEntry>, String> {
        validate_id(from_id)?;
        validate_id(to_id)?;
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let Some((mut record, _)) = self.read_file_raw(&self.file_path(from_id))? else {
            return Ok(None);
        };
        record.id = to_id.to_string();
        if !to_kind.is_empty() {
            record.kind = to_kind.to_string();
        }
        if let Some(p) = patch {
            apply_patch(&mut record, p)?;
        } else {
            record.updated_at = now_ms();
        }
        if is_temporary_meta(&record.meta) {
            return Err("temporary conversations are not stored".into());
        }
        ensure_dir(&self.dir)?;
        let bytes = serde_json::to_vec(&record).map_err(|e| e.to_string())?;
        write_atomic(&self.file_path(to_id), &bytes)?;
        let entry = index_entry_of(&record, bytes.len() as u64);
        let mut index = self.load_or_rebuild_index()?;
        index.entries.insert(record.id.clone(), entry.clone());
        self.save_index(&index)?;
        Ok(Some(entry))
    }

    pub fn delete(&self, id: &str) -> Result<bool, String> {
        validate_id(id)?;
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let path = self.file_path(id);
        let removed_file = match fs::remove_file(&path) {
            Ok(()) => true,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
            Err(e) => return Err(e.to_string()),
        };
        let mut index = self.load_or_rebuild_index()?;
        let removed_idx = index.entries.remove(id).is_some();
        if removed_idx {
            self.save_index(&index)?;
        }
        Ok(removed_file || removed_idx)
    }

    pub fn stats(&self, now: i64) -> Result<ChatHistoryStats, String> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let index = self.load_or_rebuild_index()?;
        let mut out = ChatHistoryStats::default();
        for entry in index.entries.values() {
            out.total_conversations += 1;
            out.total_bytes = out.total_bytes.saturating_add(entry.byte_size);
            if entry.at > 0 {
                out.oldest_at = Some(out.oldest_at.map_or(entry.at, |o| o.min(entry.at)));
            }
            let age = now.saturating_sub(entry.at);
            if age > 30 * DAY_MS {
                out.older_than_30d_count += 1;
                out.older_than_30d_bytes = out.older_than_30d_bytes.saturating_add(entry.byte_size);
            }
            if age > 90 * DAY_MS {
                out.older_than_90d_count += 1;
                out.older_than_90d_bytes = out.older_than_90d_bytes.saturating_add(entry.byte_size);
            }
            if age > 180 * DAY_MS {
                out.older_than_180d_count += 1;
                out.older_than_180d_bytes =
                    out.older_than_180d_bytes.saturating_add(entry.byte_size);
            }
        }
        Ok(out)
    }

    pub fn recover(
        &self,
        accounts_list: &[Account],
        home: &Path,
        req: RecoverRequest,
    ) -> Result<RecoverResult, String> {
        validate_id(&req.id)?;
        if !crate::conversations::is_session_id(&req.session_id) {
            return Ok(RecoverResult {
                prepended_turns: Vec::new(),
                added_total: 0,
                total_turns: 0,
                start_offset: 0,
                has_more_on_disk: false,
                has_more_in_transcript: false,
                complete: true,
                found_transcript: false,
            });
        }

        let (existing_len, end_byte) = {
            let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
            let existing = self.read_file_raw(&self.file_path(&req.id))?.map(|(r, _)| r);
            let len = existing.as_ref().map_or(0, |r| r.turns.len());
            if let Some(rec) = existing.as_ref().and_then(|r| r.recovered.as_ref())
                && rec.session_id == req.session_id
            {
                if rec.complete {
                    return Ok(RecoverResult {
                        prepended_turns: Vec::new(),
                        added_total: 0,
                        total_turns: len,
                        start_offset: 0,
                        has_more_on_disk: false,
                        has_more_in_transcript: false,
                        complete: true,
                        found_transcript: rec.transcript_path.is_some(),
                    });
                }
                if req.older_chunk {
                    if rec.byte_offset == 0 {
                        return Ok(RecoverResult {
                            prepended_turns: Vec::new(),
                            added_total: 0,
                            total_turns: len,
                            start_offset: 0,
                            has_more_on_disk: false,
                            has_more_in_transcript: false,
                            complete: true,
                            found_transcript: true,
                        });
                    }
                    (len, Some(rec.byte_offset))
                } else {
                    // Initial recovery already ran once for this session_id; older chunks wait for scroll-up.
                    return Ok(RecoverResult {
                        prepended_turns: Vec::new(),
                        added_total: 0,
                        total_turns: len,
                        start_offset: 0,
                        has_more_on_disk: false,
                        has_more_in_transcript: rec.byte_offset > 0,
                        complete: false,
                        found_transcript: true,
                    });
                }
            } else if req.older_chunk {
                return Ok(RecoverResult {
                    prepended_turns: Vec::new(),
                    added_total: 0,
                    total_turns: len,
                    start_offset: 0,
                    has_more_on_disk: false,
                    has_more_in_transcript: false,
                    complete: true,
                    found_transcript: false,
                });
            } else {
                (len, None)
            }
        };

        let Some(source) = recovery::find_transcript(
            accounts_list,
            home,
            &req.agent,
            req.account.as_deref(),
            req.cwd.as_deref(),
            &req.session_id,
        ) else {
            return Ok(RecoverResult {
                prepended_turns: Vec::new(),
                added_total: 0,
                total_turns: existing_len,
                start_offset: 0,
                has_more_on_disk: false,
                has_more_in_transcript: false,
                complete: true,
                found_transcript: false,
            });
        };

        let (past, next_byte, _) =
            recovery::read_chunk(&source, &req.session_id, end_byte, recovery::DEFAULT_CHUNK_BYTES)?;
        let id_prefix = format!("rec-{:x}-", next_byte);
        let chunk_turns = recovery::past_to_turns(past, &source.agent, &source.account, &id_prefix);

        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        ensure_dir(&self.dir)?;
        let path = self.file_path(&req.id);
        let mut record = match self.read_file_raw(&path)? {
            Some((r, _)) => r,
            None => StoredConversation {
                version: SCHEMA_VERSION,
                id: req.id.clone(),
                kind: if req.id.starts_with("bot:") {
                    "bot".into()
                } else if req.id.starts_with("seschat:") {
                    "tile".into()
                } else {
                    "loose".into()
                },
                meta: Value::Object(Default::default()),
                session_id: Some(req.session_id.clone()),
                usage: None,
                turns: Vec::new(),
                owner: None,
                carry_over: None,
                move_from: None,
                cwd: req.cwd.clone(),
                recovered: None,
                updated_at: now_ms(),
            },
        };
        if is_temporary_meta(&record.meta) {
            return Err("temporary conversations are not stored".into());
        }

        let added = if req.older_chunk {
            let n = chunk_turns.len();
            let mut merged = Vec::with_capacity(n + record.turns.len());
            merged.extend(chunk_turns);
            merged.extend(record.turns);
            record.turns = merged;
            n
        } else {
            let (merged, n) = recovery::merge_recovered_turns(chunk_turns, record.turns);
            record.turns = merged;
            n
        };

        record.recovered = Some(RecoveredState {
            session_id: req.session_id,
            byte_offset: next_byte,
            complete: next_byte == 0,
            transcript_path: Some(source.path.display().to_string()),
            agent: Some(source.agent),
        });
        record.updated_at = now_ms();

        let bytes = serde_json::to_vec(&record).map_err(|e| e.to_string())?;
        write_atomic(&path, &bytes)?;
        let entry = index_entry_of(&record, bytes.len() as u64);
        let mut index = self.load_or_rebuild_index()?;
        index.entries.insert(record.id.clone(), entry);
        self.save_index(&index)?;

        let limit = req.limit.unwrap_or(60).max(1);
        let slice_start = added.saturating_sub(limit);
        let prepended_turns = record.turns[slice_start..added].to_vec();
        Ok(RecoverResult {
            prepended_turns,
            added_total: added,
            total_turns: record.turns.len(),
            start_offset: slice_start,
            has_more_on_disk: slice_start > 0,
            has_more_in_transcript: next_byte > 0,
            complete: next_byte == 0,
            found_transcript: true,
        })
    }
}

fn check_write_access(label: &str) -> Result<(), String> {
    if !allowed_webview(label) {
        return Err("not allowed".into());
    }
    Ok(())
}

fn check_read_access(label: &str, lock: &lock::Lock) -> Result<(), String> {
    unlocked(lock)?;
    check_write_access(label)
}

fn guard_webview(webview: &tauri::Webview) -> Result<(), String> {
    check_write_access(webview.label())
}

fn guard_window_and_lock(webview: &tauri::Webview, lock: &lock::Lock) -> Result<(), String> {
    check_read_access(webview.label(), lock)
}

#[tauri::command(async)]
pub fn chat_history_list(
    webview: tauri::Webview,
    lock: State<lock::Lock>,
    history: State<ChatHistory>,
) -> Result<Vec<ChatHistoryIndexEntry>, String> {
    guard_window_and_lock(&webview, &lock)?;
    history.list()
}

#[tauri::command(async)]
pub fn chat_history_read(
    webview: tauri::Webview,
    lock: State<lock::Lock>,
    history: State<ChatHistory>,
    id: String,
    limit: Option<usize>,
    before: Option<usize>,
) -> Result<Option<ChatHistoryPage>, String> {
    guard_window_and_lock(&webview, &lock)?;
    history.read_page(&id, limit, before)
}

/// Allowed while Desk is locked (only from `main` / `session-*`): agents keep working when the owner
/// steps away, so persisting new turns must never be rejected by the lock screen.
#[tauri::command(async)]
pub fn chat_history_write(
    webview: tauri::Webview,
    history: State<ChatHistory>,
    record: StoredConversation,
    keep_prefix: Option<usize>,
    verify: Option<bool>,
    only_if_longer: Option<bool>,
) -> Result<ChatHistoryIndexEntry, String> {
    guard_webview(&webview)?;
    history.write(
        record,
        keep_prefix.unwrap_or(0),
        verify.unwrap_or(false),
        only_if_longer.unwrap_or(false),
    )
}

/// Allowed while Desk is locked (only from `main` / `session-*`) so live agent session metadata updates persist.
#[tauri::command(async)]
pub fn chat_history_patch_meta(
    webview: tauri::Webview,
    history: State<ChatHistory>,
    id: String,
    patch: MetaPatch,
) -> Result<Option<ChatHistoryIndexEntry>, String> {
    guard_webview(&webview)?;
    history.patch_meta(&id, patch)
}

#[tauri::command(async)]
pub fn chat_history_copy(
    webview: tauri::Webview,
    lock: State<lock::Lock>,
    history: State<ChatHistory>,
    from_id: String,
    to_id: String,
    to_kind: String,
    patch: Option<MetaPatch>,
) -> Result<Option<ChatHistoryIndexEntry>, String> {
    guard_window_and_lock(&webview, &lock)?;
    history.copy(&from_id, &to_id, &to_kind, patch)
}

#[tauri::command(async)]
pub fn chat_history_delete(
    webview: tauri::Webview,
    lock: State<lock::Lock>,
    history: State<ChatHistory>,
    id: String,
) -> Result<bool, String> {
    guard_window_and_lock(&webview, &lock)?;
    history.delete(&id)
}

#[tauri::command(async)]
pub fn chat_history_stats(
    webview: tauri::Webview,
    lock: State<lock::Lock>,
    history: State<ChatHistory>,
) -> Result<ChatHistoryStats, String> {
    guard_window_and_lock(&webview, &lock)?;
    history.stats(now_ms())
}

#[tauri::command(async)]
pub fn chat_history_recover(
    webview: tauri::Webview,
    lock: State<lock::Lock>,
    history: State<ChatHistory>,
    request: RecoverRequest,
) -> Result<RecoverResult, String> {
    guard_window_and_lock(&webview, &lock)?;
    let home = env::home();
    let all_accounts = accounts::list(&env::support_dir(), &home);
    history.recover(&all_accounts, &home, request)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample(id: &str, count: usize) -> StoredConversation {
        let turns = (0..count)
            .map(|i| json!({ "id": format!("t{i}"), "role": if i % 2 == 0 { "user" } else { "agent" }, "text": format!("msg {i}"), "at": 1000 + i as i64 }))
            .collect();
        StoredConversation {
            version: SCHEMA_VERSION,
            id: id.into(),
            kind: "loose".into(),
            meta: json!({ "title": format!("Chat {id}"), "createdAt": 1000 }),
            session_id: Some("0f096eef-0a11-4750-93d4-7f09562dc824".into()),
            usage: None,
            turns,
            owner: None,
            carry_over: None,
            move_from: None,
            cwd: None,
            recovered: None,
            updated_at: 2000,
        }
    }

    #[test]
    fn writes_atomically_with_owner_only_permissions_and_paginates_without_turn_limit() {
        let dir = tempfile::tempdir().unwrap();
        let store = ChatHistory::new(dir.path());
        let entry = store.write(sample("c1", 200), 0, true, false).unwrap();
        assert_eq!(entry.turn_count, 200);
        assert!(entry.byte_size > 0);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let dmode = fs::metadata(store.dir()).unwrap().permissions().mode() & 0o777;
            let fmode = fs::metadata(store.file_path("c1")).unwrap().permissions().mode() & 0o777;
            assert_eq!(dmode, 0o700);
            assert_eq!(fmode, 0o600);
        }

        let tail = store.read_page("c1", Some(30), None).unwrap().unwrap();
        assert_eq!((tail.start_offset, tail.turns.len(), tail.total_turns, tail.has_more), (170, 30, 200, true));
        assert_eq!(tail.turns[0]["id"], "t170");
        assert_eq!(tail.turns[29]["id"], "t199");

        let older = store.read_page("c1", Some(30), Some(tail.start_offset)).unwrap().unwrap();
        assert_eq!((older.start_offset, older.turns.len(), older.has_more), (140, 30, true));
        assert_eq!(older.turns[0]["id"], "t140");
        assert_eq!(older.turns[29]["id"], "t169");
    }

    #[test]
    fn keep_prefix_preserves_unloaded_earlier_turns_on_save() {
        let dir = tempfile::tempdir().unwrap();
        let store = ChatHistory::new(dir.path());
        store.write(sample("c1", 100), 0, false, false).unwrap();

        let mut tail_only = sample("c1", 0);
        tail_only.turns = (80..102)
            .map(|i| json!({ "id": format!("t{i}"), "role": "user", "text": format!("msg {i}"), "at": 1000 + i as i64 }))
            .collect();
        let updated = store.write(tail_only, 80, true, false).unwrap();
        assert_eq!(updated.turn_count, 102);

        let full = store.read_page("c1", None, None).unwrap().unwrap();
        assert_eq!(full.turns.len(), 102);
        assert_eq!(full.turns[0]["id"], "t0");
        assert_eq!(full.turns[79]["id"], "t79");
        assert_eq!(full.turns[101]["id"], "t101");
    }

    #[test]
    fn temporary_chats_are_rejected_and_delete_removes_file() {
        let dir = tempfile::tempdir().unwrap();
        let store = ChatHistory::new(dir.path());
        let mut temp = sample("tmp-1", 4);
        temp.meta = json!({ "title": "Temp", "temporary": true });
        assert!(store.write(temp, 0, false, false).is_err());
        assert!(!store.file_path("tmp-1").exists());

        store.write(sample("c1", 4), 0, false, false).unwrap();
        assert!(store.file_path("c1").exists());
        assert!(store.delete("c1").unwrap());
        assert!(!store.file_path("c1").exists());
        assert!(store.list().unwrap().is_empty());
    }

    #[test]
    fn copy_and_patch_meta_preserve_full_turns_without_loading_them_in_js() {
        let dir = tempfile::tempdir().unwrap();
        let store = ChatHistory::new(dir.path());
        store.write(sample("seschat:a", 120), 0, false, false).unwrap();
        store
            .patch_meta(
                "seschat:a",
                MetaPatch {
                    session_id: Some(Some("18f4a809-bf1a-49c3-b7a3-ccbc13fbcd9f".into())),
                    ..MetaPatch::default()
                },
            )
            .unwrap();
        store
            .copy("seschat:a", "closed:r1:a", "closed", None)
            .unwrap();
        store.delete("seschat:a").unwrap();
        store
            .copy("closed:r1:a", "seschat:b", "tile", None)
            .unwrap();
        let restored = store.read_page("seschat:b", None, None).unwrap().unwrap();
        assert_eq!(restored.turns.len(), 120);
        assert_eq!(
            restored.session_id.as_deref(),
            Some("18f4a809-bf1a-49c3-b7a3-ccbc13fbcd9f")
        );
    }

    #[test]
    fn only_if_longer_never_downgrades_already_migrated_file() {
        let dir = tempfile::tempdir().unwrap();
        let store = ChatHistory::new(dir.path());
        store.write(sample("c1", 50), 0, false, false).unwrap();
        let entry = store.write(sample("c1", 10), 0, true, true).unwrap();
        assert_eq!(entry.turn_count, 50);
    }

    #[test]
    fn allowed_webview_restricts_to_desk_windows() {
        assert!(allowed_webview("main"));
        assert!(allowed_webview("session-project-demo"));
        assert!(!allowed_webview("preview"));
        assert!(!allowed_webview("freefall"));
        assert!(!allowed_webview("freefall-marks"));
    }

    #[test]
    fn locked_desk_allows_writes_from_desk_windows_but_blocks_reads_and_untrusted_webviews() {
        let lock = lock::Lock::default();
        assert!(check_write_access("main").is_ok());
        assert!(check_write_access("session-a").is_ok());
        assert!(check_write_access("preview").is_err());
        assert!(check_read_access("main", &lock).is_ok());

        lock.lock();
        // Active agents keep writing while Desk is locked.
        assert!(check_write_access("main").is_ok());
        assert!(check_write_access("session-a").is_ok());
        assert!(check_write_access("preview").is_err());
        // Reads, listings, recovery and deletes stay blocked while locked.
        assert!(check_read_access("main", &lock).is_err());
        assert!(check_read_access("session-a", &lock).is_err());
        assert!(check_read_access("preview", &lock).is_err());
    }

    #[test]
    fn stats_reports_age_buckets_without_deleting_anything() {
        let dir = tempfile::tempdir().unwrap();
        let store = ChatHistory::new(dir.path());
        let now = 200 * DAY_MS;
        let mut old = sample("old", 2);
        old.turns[1]["at"] = json!(5 * DAY_MS);
        store.write(old, 0, false, false).unwrap();
        let mut fresh = sample("fresh", 2);
        fresh.turns[1]["at"] = json!(now - DAY_MS);
        store.write(fresh, 0, false, false).unwrap();

        let st = store.stats(now).unwrap();
        assert_eq!(st.total_conversations, 2);
        assert_eq!(st.older_than_180d_count, 1);
        assert_eq!(st.older_than_30d_count, 1);
        assert!(store.file_path("old").exists());
    }
}
