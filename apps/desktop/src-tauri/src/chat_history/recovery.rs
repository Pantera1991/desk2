//! Read-only recovery of earlier conversation turns from agent transcripts
//! (Claude Code, Codex, Gemini CLI, Antigravity) with chunked reverse reading
//! so 80 MB+ transcripts open fast and load older chunks cleanly without
//! boundary duplicates or leaked Desk notes.

use crate::accounts::Account;
use crate::chat::{ChatEvent, CompactionState};
use crate::conversations::{clean_owner_message, folder, is_session_id};
use crate::mirror::{Past, past_chunk_aligned, past_document};
use serde_json::{Value, json};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

/// 4 MB tail chunk gives sub-50 ms initial opens even on 80 MB transcripts.
pub(super) const DEFAULT_CHUNK_BYTES: u64 = 4 * 1024 * 1024;
const MAX_GEMINI_DOC_BYTES: u64 = 32 * 1024 * 1024;
const MAX_TOOL_OUTPUT_CHARS: usize = 4_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum TranscriptKind {
    Jsonl,
    GeminiJson,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct TranscriptSource {
    pub path: PathBuf,
    pub agent: String,
    pub account: String,
    pub kind: TranscriptKind,
}

fn dir_entries(dir: &Path, dirs: bool) -> impl Iterator<Item = PathBuf> + use<> {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(move |entry| {
            let kind = entry.file_type().ok()?;
            (if dirs { kind.is_dir() } else { kind.is_file() }).then(|| entry.path())
        })
}

fn ordered_accounts<'a>(
    accounts: &'a [Account],
    agent: &str,
    preferred: Option<&str>,
) -> Vec<&'a Account> {
    let mut list: Vec<&Account> = accounts.iter().filter(|a| a.agent == agent).collect();
    list.sort_by_key(|a| {
        let exact = preferred.is_some_and(|p| !p.is_empty() && a.id == p);
        (!exact, !a.is_default, !a.builtin)
    });
    list
}

fn find_claude(
    accounts: &[Account],
    account: Option<&str>,
    cwd: Option<&str>,
    session_id: &str,
) -> Option<TranscriptSource> {
    let filename = format!("{session_id}.jsonl");
    for acc in ordered_accounts(accounts, "claude", account) {
        let config = Path::new(&acc.dir);
        if let Some(dir) = cwd.filter(|c| !c.is_empty()) {
            let direct = folder(&config.join("projects"), Path::new(dir)).join(&filename);
            if direct.is_file() {
                return Some(TranscriptSource {
                    path: direct,
                    agent: "claude".into(),
                    account: acc.id.clone(),
                    kind: TranscriptKind::Jsonl,
                });
            }
        }
        if let Some(found) = crate::claude_call::transcript(config, session_id) {
            return Some(TranscriptSource {
                path: found,
                agent: "claude".into(),
                account: acc.id.clone(),
                kind: TranscriptKind::Jsonl,
            });
        }
    }
    None
}

fn find_codex(
    accounts: &[Account],
    account: Option<&str>,
    session_id: &str,
) -> Option<TranscriptSource> {
    let suffix = format!("-{session_id}.jsonl");
    for acc in ordered_accounts(accounts, "codex", account) {
        let root = Path::new(&acc.dir).join("sessions");
        let Ok(root) = root.canonicalize() else { continue };
        let mut dirs = vec![root];
        for _ in 0..3 {
            dirs = dirs.iter().flat_map(|d| dir_entries(d, true)).collect();
        }
        for path in dirs.iter().flat_map(|d| dir_entries(d, false)) {
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else { continue };
            if name.starts_with("rollout-") && name.ends_with(&suffix) {
                return Some(TranscriptSource {
                    path,
                    agent: "codex".into(),
                    account: acc.id.clone(),
                    kind: TranscriptKind::Jsonl,
                });
            }
        }
    }
    None
}

fn gemini_matches(path: &Path, session_id: &str) -> Option<TranscriptKind> {
    let name = path.file_name()?.to_str()?;
    let prefix = session_id.get(..8)?;
    if !name.starts_with("session-") || !name.contains(prefix) {
        return None;
    }
    let ext = path.extension()?.to_str()?;
    let file = File::open(path).ok()?;
    let header: Value = match ext {
        "json" => serde_json::from_reader(BufReader::new(file.take(MAX_GEMINI_DOC_BYTES))).ok()?,
        "jsonl" => {
            let mut line = String::new();
            BufReader::new(file.take(4 * 1024 * 1024))
                .read_line(&mut line)
                .ok()?;
            serde_json::from_str(&line).ok()?
        }
        _ => return None,
    };
    if header["sessionId"].as_str() != Some(session_id) || header["kind"] == "subagent" {
        return None;
    }
    Some(if ext == "json" {
        TranscriptKind::GeminiJson
    } else {
        TranscriptKind::Jsonl
    })
}

fn find_gemini(
    accounts: &[Account],
    home: &Path,
    account: Option<&str>,
    session_id: &str,
) -> Option<TranscriptSource> {
    let mut roots: Vec<(String, PathBuf)> = ordered_accounts(accounts, "gemini", account)
        .into_iter()
        .map(|acc| {
            let base = if acc.dir.is_empty() {
                home.to_path_buf()
            } else {
                PathBuf::from(&acc.dir)
            };
            (acc.id.clone(), base.join(".gemini/tmp"))
        })
        .collect();
    if roots.is_empty() {
        roots.push(("gemini-default".into(), home.join(".gemini/tmp")));
    }
    for (acc_id, root) in roots {
        for proj in dir_entries(&root, true) {
            for path in dir_entries(&proj.join("chats"), false) {
                if let Some(kind) = gemini_matches(&path, session_id) {
                    return Some(TranscriptSource {
                        path,
                        agent: "gemini".into(),
                        account: acc_id,
                        kind,
                    });
                }
            }
        }
    }
    None
}

fn find_agy(home: &Path, session_id: &str) -> Option<TranscriptSource> {
    let root = home.join(".gemini/antigravity-cli/brain");
    let logs = root.join(session_id).join(".system_generated/logs");
    let base = root.canonicalize().ok()?;
    let expected = base.join(session_id);
    for name in ["transcript_full.jsonl", "transcript.jsonl"] {
        let candidate = logs.join(name);
        if candidate.symlink_metadata().is_ok_and(|m| m.is_file())
            && candidate.canonicalize().is_ok_and(|p| p.starts_with(&expected))
        {
            return Some(TranscriptSource {
                path: candidate,
                agent: "agy".into(),
                account: "agy-default".into(),
                kind: TranscriptKind::Jsonl,
            });
        }
    }
    None
}

/// Locates an agent's transcript strictly read-only. Returns `None` when missing.
pub(super) fn find_transcript(
    accounts: &[Account],
    home: &Path,
    agent: &str,
    account: Option<&str>,
    cwd: Option<&str>,
    session_id: &str,
) -> Option<TranscriptSource> {
    if !is_session_id(session_id) {
        return None;
    }
    match agent {
        "claude" => find_claude(accounts, account, cwd, session_id),
        "codex" => find_codex(accounts, account, session_id),
        "gemini" => find_gemini(accounts, home, account, session_id)
            .or_else(|| find_agy(home, session_id)),
        "agy" | "antigravity" => find_agy(home, session_id),
        "" | "auto" => find_claude(accounts, account, cwd, session_id)
            .or_else(|| find_codex(accounts, account, session_id))
            .or_else(|| find_gemini(accounts, home, account, session_id))
            .or_else(|| find_agy(home, session_id)),
        _ => None,
    }
}

/// Reads one chunk of the agent's transcript ending at `end_byte` (`None` = EOF) and aligns
/// its start to an exact `UserMessage` byte boundary. Returns `(events, next_end_byte, file_len)`.
pub(super) fn read_chunk(
    source: &TranscriptSource,
    session_id: &str,
    end_byte: Option<u64>,
    chunk_bytes: u64,
) -> Result<(Vec<Past>, u64, u64), String> {
    let mut file = File::open(&source.path).map_err(|e| e.to_string())?;
    let file_len = file.metadata().map_err(|e| e.to_string())?.len();
    if file_len == 0 {
        return Ok((Vec::new(), 0, 0));
    }
    if source.kind == TranscriptKind::GeminiJson {
        if end_byte == Some(0) {
            return Ok((Vec::new(), 0, file_len));
        }
        let mut text = String::new();
        file.take(MAX_GEMINI_DOC_BYTES)
            .read_to_string(&mut text)
            .map_err(|e| e.to_string())?;
        return Ok((past_document(&source.agent, session_id, &text), 0, file_len));
    }

    let end = end_byte.map_or(file_len, |b| b.min(file_len));
    if end == 0 {
        return Ok((Vec::new(), 0, file_len));
    }
    let mut window = chunk_bytes.max(64 * 1024);
    loop {
        let start = end.saturating_sub(window);
        let to_read = (end - start) as usize;
        file.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
        let mut buf = Vec::with_capacity(to_read);
        file.by_ref()
            .take(to_read as u64)
            .read_to_end(&mut buf)
            .map_err(|e| e.to_string())?;
        let (events, aligned_start) = past_chunk_aligned(&source.agent, session_id, &buf, start);
        if !events.is_empty() || start == 0 {
            return Ok((events, aligned_start, file_len));
        }
        window = window.saturating_mul(2).min(end);
    }
}

fn clip_output(text: &str) -> String {
    match text.char_indices().nth(MAX_TOOL_OUTPUT_CHARS) {
        Some((end, _)) => format!("{}\n…", &text[..end]),
        None => text.to_string(),
    }
}

fn settle_blocks(blocks: &mut [Value]) {
    for b in blocks.iter_mut() {
        match b.get("kind").and_then(Value::as_str) {
            Some("tool") if b.get("status").and_then(Value::as_str) == Some("running") => {
                b["status"] = json!("error");
            }
            Some("compaction") if b.get("state").and_then(Value::as_str) == Some("running") => {
                b["state"] = json!("failed");
            }
            Some("subagent") => {
                b["status"] = json!("done");
                if let Some(children) = b.get_mut("children").and_then(Value::as_array_mut) {
                    settle_blocks(children);
                }
            }
            _ => {}
        }
    }
}

fn update_tool_in(blocks: &mut [Value], id: &str, ok: bool, output: &str, file_paths: &[String], changes: &[Value], ms: Option<u64>) -> bool {
    for b in blocks.iter_mut().rev() {
        if b.get("kind").and_then(Value::as_str) == Some("tool")
            && b.get("id").and_then(Value::as_str) == Some(id)
        {
            b["status"] = json!(if ok { "ok" } else { "error" });
            b["output"] = json!(clip_output(output));
            if !file_paths.is_empty() {
                b["filePaths"] = json!(file_paths);
            }
            if ok && !changes.is_empty() {
                b["changes"] = json!(changes);
            } else if !ok {
                if let Some(obj) = b.as_object_mut() {
                    obj.remove("changes");
                }
            }
            if let Some(ms) = ms {
                b["ms"] = json!(ms);
            }
            return true;
        }
        if b.get("kind").and_then(Value::as_str) == Some("subagent")
            && let Some(children) = b.get_mut("children").and_then(Value::as_array_mut)
            && update_tool_in(children, id, ok, output, file_paths, changes, ms)
        {
            return true;
        }
    }
    false
}

fn push_into_subagent(blocks: &mut [Value], parent_id: &str, child: Value) -> bool {
    for b in blocks.iter_mut().rev() {
        if b.get("kind").and_then(Value::as_str) == Some("subagent") {
            if b.get("id").and_then(Value::as_str) == Some(parent_id) {
                if let Some(children) = b.get_mut("children").and_then(Value::as_array_mut) {
                    children.push(child);
                }
                return true;
            }
            if let Some(children) = b.get_mut("children").and_then(Value::as_array_mut)
                && push_into_subagent(children, parent_id, child.clone())
            {
                return true;
            }
        }
    }
    false
}

fn end_subagent(blocks: &mut [Value], parent_id: &str) -> bool {
    for b in blocks.iter_mut().rev() {
        if b.get("kind").and_then(Value::as_str) == Some("subagent") {
            if b.get("id").and_then(Value::as_str) == Some(parent_id) {
                b["status"] = json!("done");
                if let Some(children) = b.get_mut("children").and_then(Value::as_array_mut) {
                    settle_blocks(children);
                }
                return true;
            }
            if let Some(children) = b.get_mut("children").and_then(Value::as_array_mut)
                && end_subagent(children, parent_id)
            {
                return true;
            }
        }
    }
    false
}

/// Folds replayed `Past` events into Desk `Turn` JSON values (`UserTurn` and `AgentTurn`).
pub(super) fn past_to_turns(
    past: Vec<Past>,
    agent: &str,
    account: &str,
    id_prefix: &str,
) -> Vec<Value> {
    let mut turns: Vec<Value> = Vec::new();
    let mut current_agent: Option<Value> = None;
    let mut active_model: Option<String> = None;
    let mut seq = 0usize;

    let finish_agent = |turns: &mut Vec<Value>, current: &mut Option<Value>, at: i64, interrupted: bool| {
        if let Some(mut turn) = current.take() {
            if let Some(blocks) = turn.get_mut("blocks").and_then(Value::as_array_mut) {
                settle_blocks(blocks);
            }
            let has_blocks = turn
                .get("blocks")
                .and_then(Value::as_array)
                .is_some_and(|b| !b.is_empty());
            let has_error = turn.get("error").is_some_and(|e| !e.is_null());
            if has_blocks || has_error {
                turn["running"] = json!(false);
                turn["interrupted"] = json!(interrupted);
                if turn["endedAt"].is_null() {
                    turn["endedAt"] = json!(if at > 0 { at } else { turn["at"].as_i64().unwrap_or(0) });
                }
                turns.push(turn);
            }
        }
    };

    let ensure_agent = |current: &mut Option<Value>, seq: &mut usize, at: i64, active_model: &Option<String>| {
        if current.is_none() {
            *seq += 1;
            let mut obj = json!({
                "id": format!("{id_prefix}a-{seq}"),
                "role": "agent",
                "blocks": [],
                "running": false,
                "interrupted": false,
                "at": at,
                "endedAt": Value::Null,
                "error": Value::Null,
                "agent": agent,
                "account": account,
            });
            if let Some(m) = active_model {
                obj["model"] = json!(m);
            }
            *current = Some(obj);
        }
    };

    for Past { at, event } in past {
        match event {
            ChatEvent::Configuration { model, .. } => {
                if let Some(m) = model {
                    active_model = Some(m);
                }
            }
            ChatEvent::UserMessage { text } => {
                let (cleaned, attachments) = clean_owner_message(&text);
                if cleaned.is_empty() && attachments.is_empty() {
                    continue;
                }
                finish_agent(&mut turns, &mut current_agent, at, false);
                seq += 1;
                turns.push(json!({
                    "id": format!("{id_prefix}u-{seq}"),
                    "role": "user",
                    "text": cleaned,
                    "attachments": attachments,
                    "at": at,
                }));
            }
            ChatEvent::TurnStart => {
                if current_agent.is_some() {
                    finish_agent(&mut turns, &mut current_agent, at, false);
                }
                ensure_agent(&mut current_agent, &mut seq, at, &active_model);
            }
            ChatEvent::TextDelta { text } => {
                ensure_agent(&mut current_agent, &mut seq, at, &active_model);
                let blocks = current_agent.as_mut().unwrap()["blocks"].as_array_mut().unwrap();
                if let Some(last) = blocks.last_mut()
                    && last.get("kind").and_then(Value::as_str) == Some("text")
                    && let Some(prev) = last.get("text").and_then(Value::as_str)
                {
                    let combined = format!("{prev}{text}");
                    last["text"] = json!(combined);
                } else {
                    blocks.push(json!({ "kind": "text", "text": text }));
                }
            }
            ChatEvent::ThinkingDelta { text } => {
                ensure_agent(&mut current_agent, &mut seq, at, &active_model);
                let blocks = current_agent.as_mut().unwrap()["blocks"].as_array_mut().unwrap();
                if let Some(last) = blocks.last_mut()
                    && last.get("kind").and_then(Value::as_str) == Some("thinking")
                {
                    let prev = last.get("text").and_then(Value::as_str).unwrap_or_default();
                    let marked = last.get("marked").and_then(Value::as_bool).unwrap_or(false);
                    let gap = if marked && !prev.is_empty() && !text.is_empty() { "\n\n" } else { "" };
                    let next_text = format!("{prev}{gap}{text}");
                    last["text"] = json!(next_text);
                    last["to"] = json!(at);
                    last["marked"] = json!(text.is_empty());
                } else {
                    blocks.push(json!({
                        "kind": "thinking",
                        "text": text,
                        "from": at,
                        "to": at,
                        "marked": text.is_empty(),
                    }));
                }
            }
            ChatEvent::ToolCall { id, name, input, file_paths, recorded_at, parent, changes } => {
                ensure_agent(&mut current_agent, &mut seq, at, &active_model);
                let mut block = json!({
                    "kind": "tool",
                    "id": id,
                    "name": name,
                    "input": input,
                    "status": "running",
                    "at": at,
                });
                if !file_paths.is_empty() {
                    block["filePaths"] = json!(file_paths);
                }
                if let Some(r) = recorded_at {
                    block["recordedAt"] = json!(r);
                }
                if !changes.is_empty() {
                    block["changes"] = json!(changes);
                }
                let blocks = current_agent.as_mut().unwrap()["blocks"].as_array_mut().unwrap();
                if let Some(parent_id) = parent {
                    if !push_into_subagent(blocks, &parent_id, block.clone()) {
                        blocks.push(block);
                    }
                } else {
                    blocks.push(block);
                }
            }
            ChatEvent::ToolResult { id, ok, output, file_paths, changes, ms } => {
                let changes_val: Vec<Value> = changes
                    .into_iter()
                    .filter_map(|c| serde_json::to_value(c).ok())
                    .collect();
                let mut applied = false;
                if let Some(cur) = current_agent.as_mut()
                    && let Some(blocks) = cur["blocks"].as_array_mut()
                {
                    applied = update_tool_in(blocks, &id, ok, &output, &file_paths, &changes_val, ms);
                }
                if !applied {
                    for prev in turns.iter_mut().rev() {
                        if prev.get("role").and_then(Value::as_str) == Some("agent")
                            && let Some(blocks) = prev.get_mut("blocks").and_then(Value::as_array_mut)
                            && update_tool_in(blocks, &id, ok, &output, &file_paths, &changes_val, ms)
                        {
                            break;
                        }
                    }
                }
            }
            ChatEvent::SubagentStart { parent_tool_id, agent: sub_agent } => {
                ensure_agent(&mut current_agent, &mut seq, at, &active_model);
                let blocks = current_agent.as_mut().unwrap()["blocks"].as_array_mut().unwrap();
                let card = json!({
                    "kind": "subagent",
                    "id": parent_tool_id,
                    "agent": sub_agent,
                    "status": "running",
                    "children": [],
                });
                if let Some(pos) = blocks.iter().position(|b| {
                    b.get("kind").and_then(Value::as_str) == Some("tool")
                        && b.get("id").and_then(Value::as_str) == Some(parent_tool_id.as_str())
                }) {
                    blocks.insert(pos + 1, card);
                } else {
                    blocks.push(card);
                }
            }
            ChatEvent::SubagentText { parent_tool_id, text } => {
                if let Some(cur) = current_agent.as_mut()
                    && let Some(blocks) = cur["blocks"].as_array_mut()
                {
                    push_into_subagent(blocks, &parent_tool_id, json!({ "kind": "text", "text": text }));
                }
            }
            ChatEvent::SubagentEnd { parent_tool_id, .. } => {
                if let Some(cur) = current_agent.as_mut()
                    && let Some(blocks) = cur["blocks"].as_array_mut()
                {
                    end_subagent(blocks, &parent_tool_id);
                }
            }
            ChatEvent::PeerMessage { from, address, text } => {
                ensure_agent(&mut current_agent, &mut seq, at, &active_model);
                let blocks = current_agent.as_mut().unwrap()["blocks"].as_array_mut().unwrap();
                blocks.push(json!({ "kind": "peer", "from": from, "address": address, "text": text }));
            }
            ChatEvent::Plan { steps } => {
                ensure_agent(&mut current_agent, &mut seq, at, &active_model);
                let blocks = current_agent.as_mut().unwrap()["blocks"].as_array_mut().unwrap();
                let plan = json!({ "kind": "plan", "steps": steps });
                if let Some(existing) = blocks.iter_mut().find(|b| b.get("kind").and_then(Value::as_str) == Some("plan")) {
                    *existing = plan;
                } else {
                    blocks.push(plan);
                }
            }
            ChatEvent::Compaction { state, before, after } => {
                let state_str = match state {
                    CompactionState::Running => "running",
                    CompactionState::Done => "done",
                    CompactionState::Failed => "failed",
                };
                if let Some(cur) = current_agent.as_mut() {
                    let blocks = cur["blocks"].as_array_mut().unwrap();
                    let mut block = json!({ "kind": "compaction", "state": state_str });
                    if let Some(b) = before { block["before"] = json!(b); }
                    if let Some(a) = after { block["after"] = json!(a); }
                    blocks.push(block);
                }
            }
            ChatEvent::Usage { input_tokens, output_tokens, context_used, context_limit, cost_usd } => {
                if let Some(cur) = current_agent.as_mut() {
                    let mut u = json!({
                        "inputTokens": input_tokens,
                        "outputTokens": output_tokens,
                        "contextUsed": context_used,
                        "contextLimit": context_limit,
                    });
                    if let Some(cost) = cost_usd {
                        u["costUsd"] = json!(cost);
                    }
                    cur["usage"] = u;
                }
            }
            ChatEvent::Error { message } => {
                ensure_agent(&mut current_agent, &mut seq, at, &active_model);
                current_agent.as_mut().unwrap()["error"] = json!(message);
            }
            ChatEvent::TurnEnd { interrupted, .. } => {
                finish_agent(&mut turns, &mut current_agent, at, interrupted);
            }
            _ => {}
        }
    }
    finish_agent(&mut turns, &mut current_agent, 0, true);
    turns
}

fn normalize_ws(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn turn_role(turn: &Value) -> &str {
    turn.get("role").and_then(Value::as_str).unwrap_or_default()
}

fn turn_at(turn: &Value) -> i64 {
    turn.get("at").and_then(Value::as_i64).unwrap_or(0)
}

fn turn_text_sig(turn: &Value) -> String {
    match turn_role(turn) {
        "user" => {
            let raw = turn.get("text").and_then(Value::as_str).unwrap_or_default();
            let (cleaned, _) = clean_owner_message(raw);
            normalize_ws(&cleaned)
        }
        "agent" => {
            let texts: Vec<&str> = turn
                .get("blocks")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter(|b| b.get("kind").and_then(Value::as_str) == Some("text"))
                .filter_map(|b| b.get("text").and_then(Value::as_str))
                .collect();
            normalize_ws(&texts.join(" "))
        }
        _ => String::new(),
    }
}

fn turns_similar(a: &Value, b: &Value) -> bool {
    if turn_role(a) != turn_role(b) {
        return false;
    }
    let sa = turn_text_sig(a);
    let sb = turn_text_sig(b);
    if !sa.is_empty() && sa == sb {
        return true;
    }
    // Fallback for minor truncation/formatting differences at the exact same timestamp.
    let (ta, tb) = (turn_at(a), turn_at(b));
    if ta > 0 && tb > 0 && ta.abs_diff(tb) <= 5_000 {
        let min_len = sa.len().min(sb.len());
        if min_len >= 40 && sa.chars().take(40).eq(sb.chars().take(40)) {
            return true;
        }
    }
    false
}

/// Merges recovered earlier turns (`recovered`) before Desk's already-kept turns (`existing`)
/// without duplicates and in chronological order, handling mid-pair truncation from `keepRoom.ts`.
/// Returns `(merged_turns, prepended_count)`.
pub(super) fn merge_recovered_turns(recovered: Vec<Value>, existing: Vec<Value>) -> (Vec<Value>, usize) {
    if existing.is_empty() {
        let n = recovered.len();
        return (recovered, n);
    }
    if recovered.is_empty() {
        return (existing, 0);
    }

    // Prefer anchoring on the first user turn in `existing`.
    if let Some(e_user_idx) = existing.iter().position(|t| turn_role(t) == "user") {
        let e_user = &existing[e_user_idx];
        let e_at = turn_at(e_user);
        let candidates: Vec<usize> = recovered
            .iter()
            .enumerate()
            .filter(|(_, r)| turns_similar(r, e_user))
            .map(|(i, _)| i)
            .collect();

        if !candidates.is_empty() {
            // Score by how many consecutive non-shell turns match after the anchor,
            // breaking ties by timestamp closeness.
            let best_r = candidates
                .into_iter()
                .max_by_key(|&r_idx| {
                    let mut matches = 0usize;
                    let mut ri = r_idx;
                    let mut ei = e_user_idx;
                    while ri < recovered.len() && ei < existing.len() {
                        if turn_role(&existing[ei]) == "shell" {
                            ei += 1;
                            continue;
                        }
                        if turns_similar(&recovered[ri], &existing[ei]) {
                            matches += 1;
                            ri += 1;
                            ei += 1;
                        } else {
                            break;
                        }
                    }
                    let dist = if e_at > 0 && turn_at(&recovered[r_idx]) > 0 {
                        turn_at(&recovered[r_idx]).abs_diff(e_at)
                    } else {
                        u64::MAX
                    };
                    (matches, std::cmp::Reverse(dist), r_idx)
                })
                .unwrap();

            // Walk backwards to absorb any leading orphan agent turn left by `keepRoom.ts` halving.
            let mut r_cut = best_r;
            let mut e_cur = e_user_idx;
            while e_cur > 0 && r_cut > 0 {
                if turn_role(&existing[e_cur - 1]) == "shell" {
                    e_cur -= 1;
                    continue;
                }
                if turn_role(&existing[e_cur - 1]) == turn_role(&recovered[r_cut - 1]) {
                    e_cur -= 1;
                    r_cut -= 1;
                } else {
                    break;
                }
            }
            let mut merged = Vec::with_capacity(r_cut + existing.len());
            merged.extend(recovered.into_iter().take(r_cut));
            merged.extend(existing);
            return (merged, r_cut);
        }
    } else if let Some(e_agent_idx) = existing.iter().position(|t| turn_role(t) == "agent") {
        // `existing` contains only agent turn(s) (e.g. cut right before the last answer).
        let e_agent = &existing[e_agent_idx];
        if let Some(r_idx) = recovered.iter().rposition(|r| turns_similar(r, e_agent)) {
            let mut merged = Vec::with_capacity(r_idx + existing.len());
            merged.extend(recovered.into_iter().take(r_idx));
            merged.extend(existing);
            return (merged, r_idx);
        }
    }

    // No text anchor matched (e.g. `existing` only has turns strictly newer than this chunk):
    // prepend only recovered turns strictly older than `existing`'s first timestamped turn.
    let first_existing_at = existing
        .iter()
        .filter(|t| turn_role(t) != "shell")
        .map(turn_at)
        .find(|&at| at > 0)
        .unwrap_or(0);
    if first_existing_at > 0 {
        let cut = recovered
            .iter()
            .take_while(|t| {
                let at = turn_at(t);
                at == 0 || at < first_existing_at
            })
            .count();
        let mut merged = Vec::with_capacity(cut + existing.len());
        merged.extend(recovered.into_iter().take(cut));
        merged.extend(existing);
        return (merged, cut);
    }

    (existing, 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    const SID: &str = "0f096eef-0a11-4750-93d4-7f09562dc824";

    fn claude_user(n: u32, text: &str) -> Value {
        json!({
            "type": "user",
            "uuid": format!("u{n}"),
            "sessionId": SID,
            "timestamp": format!("2026-12-22T10:00:{:02}Z", n % 60),
            "message": { "role": "user", "content": text }
        })
    }

    fn claude_assistant(n: u32, text: &str) -> Value {
        json!({
            "type": "assistant",
            "uuid": format!("a{n}"),
            "sessionId": SID,
            "timestamp": format!("2026-12-22T10:00:{:02}Z", n % 60),
            "message": {
                "model": "claude-opus-5-6",
                "stop_reason": "end_turn",
                "content": [{ "type": "text", "text": text }]
            }
        })
    }

    #[test]
    fn desk_notes_and_system_blocks_never_appear_as_owner_messages() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(format!("{SID}.jsonl"));
        let lines = [
            claude_user(1, "<desk-note>\n[Tryb Kierownika]\n</desk-note>"),
            claude_user(2, "<system-reminder>hidden</system-reminder>"),
            claude_user(3, "<desk-note>\nPamięć projektu\n</desk-note>\n\nNapraw kolejkę\n\nAttached file paths: [\"/p/q.ts\"]"),
            claude_assistant(4, "Naprawiłem kolejkę."),
        ];
        let mut f = File::create(&path).unwrap();
        for l in &lines {
            writeln!(f, "{l}").unwrap();
        }
        let src = TranscriptSource {
            path,
            agent: "claude".into(),
            account: "claude-default".into(),
            kind: TranscriptKind::Jsonl,
        };
        let (past, next_byte, _) = read_chunk(&src, SID, None, DEFAULT_CHUNK_BYTES).unwrap();
        assert_eq!(next_byte, 0);
        let turns = past_to_turns(past, "claude", "claude-default", "r-");
        assert_eq!(turns.len(), 2);
        assert_eq!(turns[0]["role"], "user");
        assert_eq!(turns[0]["text"], "Napraw kolejkę");
        assert_eq!(turns[0]["attachments"], json!(["/p/q.ts"]));
        assert_eq!(turns[1]["role"], "agent");
    }

    #[test]
    fn merge_deduplicates_cleanly_including_mid_pair_truncation_from_keep_room() {
        let recovered = vec![
            json!({ "id": "r0", "role": "user", "text": "Pierwsze", "attachments": [], "at": 1000 }),
            json!({ "id": "r1", "role": "agent", "blocks": [{ "kind": "text", "text": "Odp 1" }], "at": 1001 }),
            json!({ "id": "r2", "role": "user", "text": "Drugie", "attachments": [], "at": 2000 }),
            json!({ "id": "r3", "role": "agent", "blocks": [{ "kind": "text", "text": "Odp 2" }], "at": 2001 }),
            json!({ "id": "r4", "role": "user", "text": "Trzecie", "attachments": [], "at": 3000 }),
            json!({ "id": "r5", "role": "agent", "blocks": [{ "kind": "text", "text": "Odp 3" }], "at": 3001 }),
        ];
        // Simulates `keepRoom.ts` halving a 6-turn list -> leaves `[A1, U2, A2]` starting with an agent turn!
        let existing = vec![
            json!({ "id": "e3", "role": "agent", "blocks": [{ "kind": "text", "text": "Odp 2" }], "at": 2001 }),
            json!({ "id": "e4", "role": "user", "text": "Trzecie", "attachments": [], "at": 3000 }),
            json!({ "id": "e5", "role": "agent", "blocks": [{ "kind": "text", "text": "Odp 3" }], "at": 3001 }),
        ];

        let (merged, added) = merge_recovered_turns(recovered, existing);
        assert_eq!(added, 3);
        assert_eq!(merged.len(), 6);
        let ids: Vec<&str> = merged.iter().map(|t| t["id"].as_str().unwrap()).collect();
        assert_eq!(ids, vec!["r0", "r1", "r2", "e3", "e4", "e5"]);
    }

    #[test]
    fn chunked_reverse_read_walks_entire_file_with_zero_boundary_duplicates() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(format!("{SID}.jsonl"));
        let mut f = File::create(&path).unwrap();
        // Write 120 user/assistant pairs padded so the file spans multiple small chunks (~300 KB).
        let pad = "a".repeat(1200);
        for i in 0..120u32 {
            writeln!(f, "{}", claude_user(i * 2, &format!("Pytanie #{i} {pad}"))).unwrap();
            writeln!(f, "{}", claude_assistant(i * 2 + 1, &format!("Odpowiedź #{i} {pad}"))).unwrap();
        }
        let src = TranscriptSource {
            path,
            agent: "claude".into(),
            account: "claude-default".into(),
            kind: TranscriptKind::Jsonl,
        };

        let mut all_turns: Vec<Value> = Vec::new();
        let mut end: Option<u64> = None;
        let mut chunks = 0;
        loop {
            let (past, next_end, _) = read_chunk(&src, SID, end, 64 * 1024).unwrap();
            chunks += 1;
            let turns = past_to_turns(past, "claude", "claude-default", &format!("c{chunks}-"));
            all_turns.splice(0..0, turns);
            if next_end == 0 {
                break;
            }
            end = Some(next_end);
        }
        assert!(chunks >= 3, "expected multiple reverse chunks, got {chunks}");
        let users: Vec<String> = all_turns
            .iter()
            .filter(|t| t["role"] == "user")
            .map(|t| t["text"].as_str().unwrap().split_whitespace().nth(1).unwrap().to_string())
            .collect();
        let expected: Vec<String> = (0..120).map(|i| format!("#{i}")).collect();
        assert_eq!(users, expected);
    }

    #[test]
    fn finds_claude_on_exact_account_config_dir_and_codex_rollout() {
        let dir = tempfile::tempdir().unwrap();
        let acc1_dir = dir.path().join("claude-work");
        let cwd = dir.path().join("my-proj");
        fs::create_dir_all(&cwd).unwrap();
        let p1 = folder(&acc1_dir.join("projects"), &cwd).join(format!("{SID}.jsonl"));
        fs::create_dir_all(p1.parent().unwrap()).unwrap();
        fs::write(&p1, format!("{}\n", claude_user(1, "hej"))).unwrap();

        let codex_dir = dir.path().join("codex-home");
        let rollout = codex_dir.join("sessions/2026/12/28").join(format!("rollout-2026-12-28T10-00-00-{SID}.jsonl"));
        fs::create_dir_all(rollout.parent().unwrap()).unwrap();
        fs::write(&rollout, "{}\n").unwrap();

        let accounts = vec![
            Account {
                id: "claude-default".into(), agent: "claude".into(), name: "Claude".into(),
                dir: dir.path().join("empty").display().to_string(), builtin: true, is_default: true,
                api_provider: None, api_model: None,
            },
            Account {
                id: "claude-work".into(), agent: "claude".into(), name: "Work".into(),
                dir: acc1_dir.display().to_string(), builtin: false, is_default: false,
                api_provider: None, api_model: None,
            },
            Account {
                id: "codex-default".into(), agent: "codex".into(), name: "Codex".into(),
                dir: codex_dir.display().to_string(), builtin: true, is_default: true,
                api_provider: None, api_model: None,
            },
        ];

        let found_claude = find_transcript(&accounts, dir.path(), "claude", Some("claude-work"), Some(&cwd.display().to_string()), SID).unwrap();
        assert_eq!(found_claude.path, p1);
        assert_eq!(found_claude.account, "claude-work");

        let found_codex = find_transcript(&accounts, dir.path(), "codex", Some("codex-default"), None, SID).unwrap();
        assert_eq!(found_codex.path, rollout.canonicalize().unwrap());

        assert!(find_transcript(&accounts, dir.path(), "claude", Some("claude-work"), None, "11111111-2222-3333-4444-555555555555").is_none());
    }
}
