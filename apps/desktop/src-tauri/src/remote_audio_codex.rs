//! ChatGPT Realtime voice engine for phone calls via `codex app-server` over WebRTC.
//!
//! Bridges the phone's encrypted iroh `CallAudio` stream (20 ms 16 kHz mono IMA ADPCM)
//! directly to OpenAI Realtime v3 over pure-Rust WebRTC (`str0m`) + pure-Rust Opus (`rusty-opus`).
//! Works with Desk's window hidden or closed to the tray, on macOS, Linux, and Windows.
//!
//! Privacy & safety invariants:
//! - Audio never goes to OpenAI until the owner explicitly answers the one-time consent prompt
//!   ("Rozmawiaj przez ChatGPT") or manually selects "ChatGPT przez Codexa" in settings.
//! - Audio and spoken transcripts are never written to disk or logged.
//! - `codex app-server` runs in an empty temporary directory with `sandbox: "read-only"` and
//!   `approvalPolicy: "never"`, and every Codex approval `ServerRequest` is unconditionally denied.
//! - Work/project/bot/session questions (`handoff_request` / `delegation.created`) are routed to
//!   Desk's configured call agent via `core.bridge().call_say`, while any internal Codex backing
//!   turn is immediately interrupted with `turn/interrupt`.

use crate::remote::{Core, now};
use crate::remote_audio::{
    FRAME_SAMPLES, IDLE_TIMEOUT, MAX_INBOUND_FRAME, MAX_STREAM_DURATION, RateLimiter, SAMPLE_RATE,
    TAG_AUDIO_DOWN, TAG_AUDIO_UP, TAG_BARGE_IN, TAG_EVENT, TAG_MUTE, TAG_PING, TAG_PONG,
    TAG_SPEECH_END, decode_adpcm_f32, encode_adpcm, f32_to_i16, should_remote_barge_in,
    validate_inbound_frame, write_binary_frame,
};
use rusty_opus::{Application, OpusDecoder, OpusEncoder};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket as StdUdpSocket};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{
    Arc, LazyLock,
    atomic::{AtomicBool, AtomicU32, Ordering},
};
use std::time::{Duration, Instant};
use str0m::change::SdpAnswer;
use str0m::format::Codec;
use str0m::media::{Direction, Frequency, MediaKind, MediaTime, Mid, Pt};
use str0m::net::{Protocol, Receive};
use str0m::{Candidate, Event, IceConnectionState, Input, Output, Rtc, RtcConfig};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::UdpSocket;
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{mpsc, oneshot};

pub const CALL_VOICE_AUTO: &str = "auto";
pub const CALL_VOICE_LOCAL: &str = "local";
pub const CALL_VOICE_CODEX: &str = "codex";
/// Intermediate fallback: ChatGPT listens via Codex transcription, Desk's call agent answers, Reverb speaks.
pub const CALL_VOICE_CODEX_STT: &str = "codex_stt";

pub const CALL_VOICE_CONSENT_UNSET: &str = "";
pub const CALL_VOICE_CONSENT_ALLOW: &str = "allow";
pub const CALL_VOICE_CONSENT_DENY: &str = "deny";

const PROBE_CACHE_TTL: Duration = Duration::from_secs(60);
const PROBE_TIMEOUT: Duration = Duration::from_secs(6);

/// Maximum Opus decoded samples per 16 kHz mono frame (120 ms = 1920 samples).
const MAX_OPUS_FRAME_16K: usize = 1920;
/// RTP timestamp increment per 20 ms Opus packet (always 48 kHz RTP clock per RFC 7587).
const OPUS_RTP_STEP_20MS: u64 = 960;
/// RMS threshold distinguishing audible speech from near-silence on OpenAI downlink.
const DOWNLINK_SPEECH_RMS: f32 = 0.004;
/// Silence tail after the last audible downlink frame before announcing `listening`.
const DOWNLINK_END_SILENCE: Duration = Duration::from_millis(850);
/// How long stale assistant RTP is suppressed after barge-in if no new assistant turn arrives first.
const BARGE_IN_SUPPRESS: Duration = Duration::from_millis(450);
/// Handshake timeouts so a broken/unreachable Codex falls back quickly instead of staying silent.
const RPC_TIMEOUT: Duration = Duration::from_secs(12);
const SDP_TIMEOUT: Duration = Duration::from_secs(15);
const WEBRTC_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

pub fn normalize_call_voice(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "codex" => CALL_VOICE_CODEX,
        "local" => CALL_VOICE_LOCAL,
        _ => CALL_VOICE_AUTO,
    }
}

pub fn normalize_call_voice_consent(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "allow" => CALL_VOICE_CONSENT_ALLOW,
        "deny" => CALL_VOICE_CONSENT_DENY,
        _ => CALL_VOICE_CONSENT_UNSET,
    }
}

/// True ONLY when call audio is allowed to go to OpenAI (either live WebRTC voice OR Codex STT fallback).
pub fn call_voice_allows_openai(choice: &str, consent: &str) -> bool {
    normalize_call_voice(choice) != CALL_VOICE_LOCAL
        && normalize_call_voice_consent(consent) == CALL_VOICE_CONSENT_ALLOW
}

/// Snapshot of whether Codex is ready for ChatGPT realtime voice calls on this machine.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CodexProbe {
    pub installed: bool,
    pub chatgpt_plan: bool,
    pub has_free_limit: bool,
    pub realtime_supported: bool,
    pub probe_error: bool,
}

impl CodexProbe {
    /// Ready for full live WebRTC voice (ChatGPT listens and speaks).
    pub fn ready(&self) -> bool {
        self.stt_ready() && self.realtime_supported
    }

    /// Ready for the Codex transcription fallback (ChatGPT listens, Desk agent answers, Reverb speaks).
    pub fn stt_ready(&self) -> bool {
        self.installed && self.chatgpt_plan && self.has_free_limit && !self.probe_error
    }
}

/// Live call voice decision exposed to settings UI and the one-time OpenAI consent prompt.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CallVoiceStatus {
    pub choice: String,
    pub consent: String,
    pub effective: String,
    pub reason: String,
    pub needs_consent: bool,
    pub codex_ready: bool,
}

/// Pure decision function combining user choice (`auto` | `codex` | `local`), remembered OpenAI
/// consent (`""` | `allow` | `deny`), and the Codex capability probe.
///
/// Guarantees:
/// - `effective` is NEVER `"codex"` or `"codex_stt"` when `choice == "local"` or `consent != "allow"`.
/// - When Codex is signed in with a ChatGPT plan and has free quota, but lacks live realtime voice,
///   falls back to `"codex_stt"` (ChatGPT listens via Codex, call agent answers, Reverb speaks) —
///   still gated by the exact same one-time OpenAI consent prompt.
/// - Local Whisper is used only after both live Codex voice and Codex STT are unavailable/disallowed.
pub fn decide_call_voice(choice: &str, consent: &str, probe: &CodexProbe) -> CallVoiceStatus {
    let choice = normalize_call_voice(choice);
    let consent = normalize_call_voice_consent(consent);
    let codex_ready = probe.ready();

    let stt_blocker = if !probe.installed {
        Some("codex_missing")
    } else if probe.probe_error {
        Some("probe_failed")
    } else if !probe.chatgpt_plan {
        Some("not_chatgpt_plan")
    } else if !probe.has_free_limit {
        Some("rate_limited")
    } else {
        None
    };

    if choice == CALL_VOICE_LOCAL {
        return CallVoiceStatus {
            choice: choice.into(),
            consent: consent.into(),
            effective: CALL_VOICE_LOCAL.into(),
            reason: "choice_local".into(),
            needs_consent: false,
            codex_ready,
        };
    }

    if choice == CALL_VOICE_CODEX {
        if consent != CALL_VOICE_CONSENT_ALLOW {
            return CallVoiceStatus {
                choice: choice.into(),
                consent: consent.into(),
                effective: CALL_VOICE_LOCAL.into(),
                reason: if consent == CALL_VOICE_CONSENT_DENY {
                    "consent_denied"
                } else {
                    "waiting_consent"
                }
                .into(),
                needs_consent: consent == CALL_VOICE_CONSENT_UNSET,
                codex_ready,
            };
        }
        if let Some(reason) = stt_blocker {
            return CallVoiceStatus {
                choice: choice.into(),
                consent: consent.into(),
                effective: CALL_VOICE_LOCAL.into(),
                reason: reason.into(),
                needs_consent: false,
                codex_ready: false,
            };
        }
        if !probe.realtime_supported {
            return CallVoiceStatus {
                choice: choice.into(),
                consent: consent.into(),
                effective: CALL_VOICE_CODEX_STT.into(),
                reason: "codex_stt_fallback".into(),
                needs_consent: false,
                codex_ready: false,
            };
        }
        return CallVoiceStatus {
            choice: choice.into(),
            consent: consent.into(),
            effective: CALL_VOICE_CODEX.into(),
            reason: "codex_active".into(),
            needs_consent: false,
            codex_ready: true,
        };
    }

    // choice == CALL_VOICE_AUTO
    if let Some(reason) = stt_blocker {
        return CallVoiceStatus {
            choice: choice.into(),
            consent: consent.into(),
            effective: CALL_VOICE_LOCAL.into(),
            reason: reason.into(),
            needs_consent: false,
            codex_ready: false,
        };
    }

    // Codex is signed in with a ChatGPT plan and has free quota (either full realtime or STT fallback).
    // Both paths send call audio to OpenAI, so both wait for the one-time consent prompt.
    match consent {
        CALL_VOICE_CONSENT_ALLOW => {
            if probe.realtime_supported {
                CallVoiceStatus {
                    choice: choice.into(),
                    consent: consent.into(),
                    effective: CALL_VOICE_CODEX.into(),
                    reason: "codex_active".into(),
                    needs_consent: false,
                    codex_ready: true,
                }
            } else {
                CallVoiceStatus {
                    choice: choice.into(),
                    consent: consent.into(),
                    effective: CALL_VOICE_CODEX_STT.into(),
                    reason: "codex_stt_fallback".into(),
                    needs_consent: false,
                    codex_ready: false,
                }
            }
        }
        CALL_VOICE_CONSENT_DENY => CallVoiceStatus {
            choice: choice.into(),
            consent: consent.into(),
            effective: CALL_VOICE_LOCAL.into(),
            reason: "consent_denied".into(),
            needs_consent: false,
            codex_ready,
        },
        _ => CallVoiceStatus {
            choice: choice.into(),
            consent: consent.into(),
            effective: CALL_VOICE_LOCAL.into(),
            reason: "waiting_consent".into(),
            needs_consent: true,
            codex_ready,
        },
    }
}

/// Returns `true` when `account/read` reports a ChatGPT subscription account (not API key / null).
pub fn parse_account_is_chatgpt(account_resp: &Value) -> bool {
    account_resp
        .pointer("/account/type")
        .and_then(Value::as_str)
        .is_some_and(|t| t.eq_ignore_ascii_case("chatgpt"))
}

/// Returns `true` when `experimentalFeature/list` indicates realtime conversation is supported.
pub fn parse_realtime_supported(features_resp: &Value) -> Option<bool> {
    let data = features_resp.get("data").and_then(Value::as_array)?;
    for feat in data {
        if feat.get("name").and_then(Value::as_str) == Some("realtime_conversation") {
            let enabled = feat.get("enabled").and_then(Value::as_bool).unwrap_or(false);
            let default_enabled = feat
                .get("defaultEnabled")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            return Some(enabled || default_enabled);
        }
    }
    None
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CodexFailureKind {
    MissingBinary,
    NotLoggedIn,
    RateLimited,
    ConnectionFailed,
    Disconnected,
}

impl CodexFailureKind {
    pub fn notice_pl(self) -> &'static str {
        match self {
            Self::MissingBinary => {
                "Nie znaleziono Codexa na komputerze — przechodzę na głos lokalny."
            }
            Self::NotLoggedIn => {
                "Codex nie jest zalogowany — przechodzę na głos lokalny."
            }
            Self::RateLimited => {
                "Limit Codexa został zużyty — przechodzę na głos lokalny."
            }
            Self::ConnectionFailed => {
                "Nie udało się połączyć z ChatGPT przez Codexa — przechodzę na głos lokalny."
            }
            Self::Disconnected => {
                "Połączenie z ChatGPT zostało przerwane — przechodzę na głos lokalny."
            }
        }
    }
}

/// Classifies a Codex error/reason string into a user-facing fallback category without leaking raw internals.
pub fn classify_codex_error(msg: &str) -> CodexFailureKind {
    let low = msg.to_ascii_lowercase();
    if low.contains("not found") || low.contains("no such file") || low.contains("missing binary") {
        return CodexFailureKind::MissingBinary;
    }
    if low.contains("rate limit")
        || low.contains("ratelimit")
        || low.contains("quota")
        || low.contains("limit reached")
        || low.contains("usage limit")
        || low.contains("429")
        || low.contains("too many requests")
        || low.contains("credits")
        || low.contains("exhausted")
    {
        return CodexFailureKind::RateLimited;
    }
    if low.contains("unauthorized")
        || low.contains("not logged in")
        || low.contains("login required")
        || low.contains("authentication")
        || low.contains("unauthenticated")
        || low.contains("sign in")
        || low.contains("api key")
        || low.contains("401")
        || low.contains("403")
        || low.contains("auth")
    {
        return CodexFailureKind::NotLoggedIn;
    }
    CodexFailureKind::ConnectionFailed
}

/// Returns `true` when `account/rateLimits/read` reports exhausted quota or spend cap.
pub fn rate_limits_exhausted(limits: &Value) -> bool {
    if limits.get("ordinaryUsageAllowed").and_then(Value::as_bool) == Some(false) {
        return true;
    }
    let root = limits
        .get("rateLimits")
        .filter(|v| v.is_object())
        .or_else(|| {
            limits
                .pointer("/rateLimitsByLimitId/codex")
                .filter(|v| v.is_object())
        })
        .unwrap_or(limits);
    if root.get("spendControlReached").and_then(Value::as_bool) == Some(true) {
        return true;
    }
    for key in ["primary", "secondary"] {
        if let Some(pct) = root
            .get(key)
            .and_then(|w| w.get("usedPercent"))
            .and_then(Value::as_f64)
            && pct >= 100.0
        {
            return true;
        }
    }
    false
}

type ProbeCacheEntry = (Instant, PathBuf, Vec<(String, String)>, CodexProbe);
static PROBE_CACHE: LazyLock<std::sync::Mutex<Option<ProbeCacheEntry>>> =
    LazyLock::new(|| std::sync::Mutex::new(None));

/// Lightweight live check via `codex app-server` (never reads `~/.codex`, starts no session,
/// consumes no quota). Cached in memory for 60 seconds unless `force` is `true`.
pub async fn probe_codex_cached(
    program: Option<PathBuf>,
    env_vars: Vec<(String, String)>,
    force: bool,
) -> CodexProbe {
    let Some(program) = program else {
        return CodexProbe {
            installed: false,
            ..Default::default()
        };
    };
    if !force
        && let Some((at, cached_prog, cached_env, cached_probe)) =
            PROBE_CACHE.lock().unwrap_or_else(|e| e.into_inner()).clone()
        && at.elapsed() < PROBE_CACHE_TTL
        && cached_prog == program
        && cached_env == env_vars
    {
        return cached_probe;
    }

    let probe = match tokio::time::timeout(PROBE_TIMEOUT, probe_codex_live(&program, &env_vars)).await
    {
        Ok(p) => p,
        Err(_) => CodexProbe {
            installed: true,
            probe_error: true,
            ..Default::default()
        },
    };
    *PROBE_CACHE.lock().unwrap_or_else(|e| e.into_inner()) =
        Some((Instant::now(), program, env_vars, probe.clone()));
    probe
}

/// Returns the last cached Codex probe if still fresh (`None` if never probed yet).
pub fn cached_codex_probe(program: Option<&Path>, env_vars: &[(String, String)]) -> Option<CodexProbe> {
    let program = program?;
    let guard = PROBE_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    let (at, cached_prog, cached_env, cached_probe) = guard.as_ref()?;
    if at.elapsed() < PROBE_CACHE_TTL && cached_prog == program && cached_env == env_vars {
        Some(cached_probe.clone())
    } else {
        None
    }
}

async fn probe_codex_live(program: &Path, env_vars: &[(String, String)]) -> CodexProbe {
    let rpc = match CodexRpc::spawn(program, env_vars).await {
        Ok(r) => r,
        Err(CodexFailureKind::MissingBinary) => {
            return CodexProbe {
                installed: false,
                ..Default::default()
            };
        }
        Err(_) => {
            return CodexProbe {
                installed: true,
                probe_error: true,
                ..Default::default()
            };
        }
    };

    if rpc
        .call(
            "initialize",
            json!({
                "clientInfo": { "name": "desk", "version": "2" },
                "capabilities": { "experimentalApi": true },
            }),
        )
        .await
        .is_err()
    {
        rpc.shutdown().await;
        return CodexProbe {
            installed: true,
            realtime_supported: false,
            probe_error: true,
            ..Default::default()
        };
    }
    rpc.send_notification("initialized", json!({}));

    let (account_res, limits_res, features_res) = tokio::join!(
        rpc.call("account/read", json!({})),
        rpc.call("account/rateLimits/read", json!({})),
        rpc.call("experimentalFeature/list", json!({})),
    );

    let chatgpt_plan = account_res.as_ref().is_ok_and(parse_account_is_chatgpt);
    let has_free_limit = match &limits_res {
        Ok(limits) => !rate_limits_exhausted(limits),
        Err(err) => !matches!(classify_codex_error(err), CodexFailureKind::RateLimited),
    };
    let realtime_supported = match features_res.as_ref().ok().and_then(parse_realtime_supported) {
        Some(supported) => supported,
        None => {
            // Fallback for future versions if the experimental feature entry is removed once built-in.
            rpc.call("thread/realtime/listVoices", json!({})).await.is_ok()
        }
    };

    let probe_error = account_res.is_err() && limits_res.is_err() && features_res.is_err();
    rpc.shutdown().await;

    CodexProbe {
        installed: true,
        chatgpt_plan,
        has_free_limit,
        realtime_supported,
        probe_error,
    }
}

/// Builds the system prompt for ChatGPT Realtime so it acts strictly as the live voice layer
/// and delegates project/code/bot/session work to Desk's real call agent.
pub fn build_realtime_prompt(context: Option<&str>) -> String {
    let mut prompt = String::from(
        "Jesteś głosem rozmowy telefonicznej w aplikacji Desk. Rozmawiasz naturalnie i krótko po polsku. \
         Nie udawaj, że sam czytasz pliki, uruchamiasz polecenia lub zmieniasz kod. \
         Każde pytanie lub polecenie dotyczące projektu, kodu, plików, testów, statusu bota, sesji lub wykonania zadania \
         zawsze przekazuj do delegacji agenta (handoff), zamiast zgadywać. \
         Głosem nigdy nie zatwierdzaj zgód ani wrażliwych operacji (wysyłki, płatności, publikacji, usuwania) — \
         powiedz wtedy, że zgodę można potwierdzić tylko w oknie Deska lub powiadomieniu.",
    );
    if let Some(ctx) = context.map(str::trim).filter(|s| !s.is_empty()) {
        prompt.push(' ');
        prompt.push_str("Kontekst rozmowy: ");
        prompt.push_str(ctx);
        if !ctx.ends_with(['.', '!', '?']) {
            prompt.push('.');
        }
    }
    prompt
}

/// Wraps the real Desk agent's reply for `thread/realtime/appendText` (`role: "developer"`).
pub fn format_handoff_reply(result: Result<&str, &str>) -> String {
    match result {
        Ok(reply) => {
            let trimmed = reply.trim();
            if trimmed.is_empty() {
                "Agent zakończył pracę bez dodatkowego tekstu. Poinformuj krótko użytkownika po polsku.".into()
            } else {
                format!(
                    "Wynik od agenta rozmowy. Przekaż go użytkownikowi krótko i naturalnie po polsku, bez zmyślania i bez czytania znaczników Markdown:\n{trimmed}"
                )
            }
        }
        Err(err) => {
            let trimmed = err.trim();
            format!(
                "Agent rozmowy nie mógł wykonać tego polecenia ({trimmed}). Przekaż to krótko użytkownikowi po polsku i niczego nie zatwierdzaj głosem."
            )
        }
    }
}

/// Builds the denial payload for any Codex JSON-RPC `ServerRequest` so voice can never approve
/// commands, file changes, permissions, or tool prompts inside Codex.
pub fn deny_codex_server_request(method: &str) -> Value {
    match method {
        "item/commandExecution/requestApproval"
        | "item/fileChange/requestApproval"
        | "applyPatchApproval"
        | "execCommandApproval" => json!({ "decision": "decline" }),
        "item/permissions/requestApproval" => json!({ "permissions": {}, "scope": "turn" }),
        "mcpServer/elicitation/request" => json!({ "action": "decline", "content": null }),
        "item/tool/requestUserInput" => json!({ "answers": {} }),
        "item/tool/call" => json!({
            "success": false,
            "errorMessage": "Tools are handled by the Desk call agent, not Codex."
        }),
        _ => json!({ "decision": "decline", "approved": false }),
    }
}

/// Outcome of `serve_codex_stream`: either the call ended cleanly or fell back to local voice.
pub enum CodexOutcome {
    Ended,
    Fallback {
        kind: CodexFailureKind,
        reason: String,
        greeting_spoken: bool,
        rx_buf: Vec<u8>,
        muted: bool,
    },
}

/// Generation and suppression state keeping Desktop and Phone (`CallAudioEngine`) strictly in sync
/// across both user-initiated and server/VAD-detected barge-in events.
#[derive(Debug, Clone)]
pub struct BargeInState {
    pub speech_gen: u32,
    pub assistant_speaking: bool,
    pub assistant_speaking_since: Option<Instant>,
    pub last_audible_at: Option<Instant>,
    pub suppressed_until: Option<Instant>,
    pub barge_hot: u8,
}

impl BargeInState {
    pub fn new(initial_gen: u32) -> Self {
        Self {
            speech_gen: initial_gen.max(1),
            assistant_speaking: false,
            assistant_speaking_since: None,
            last_audible_at: None,
            suppressed_until: None,
            barge_hot: 0,
        }
    }

    /// Triggers barge-in: bumps `speech_gen` by 2 so the next reply is guaranteed `>=` the phone's
    /// `activeGen` even when both sides increment on `TAG_BARGE_IN` + `{"kind":"barge_in"}`.
    pub fn trigger_barge_in(&mut self, now: Instant) -> u32 {
        self.speech_gen = self.speech_gen.wrapping_add(2);
        self.assistant_speaking = false;
        self.assistant_speaking_since = None;
        self.last_audible_at = None;
        self.suppressed_until = Some(now + BARGE_IN_SUPPRESS);
        self.barge_hot = 0;
        self.speech_gen
    }

    /// Called when OpenAI explicitly starts a new assistant turn over `oai-events`.
    pub fn on_assistant_turn_started(&mut self) {
        self.suppressed_until = None;
    }

    /// Returns whether an incoming downlink frame should be dropped due to active barge-in suppression.
    pub fn is_suppressed(&mut self, now: Instant) -> bool {
        if let Some(until) = self.suppressed_until {
            if now < until {
                return true;
            }
            self.suppressed_until = None;
        }
        false
    }

    /// Notes an audible downlink frame; returns `true` when transitioning from idle -> speaking.
    pub fn note_audible_downlink(&mut self, now: Instant) -> bool {
        self.last_audible_at = Some(now);
        if !self.assistant_speaking {
            self.assistant_speaking = true;
            self.assistant_speaking_since = Some(now);
            return true;
        }
        false
    }

    /// Returns `true` when the assistant finished speaking after `DOWNLINK_END_SILENCE`.
    pub fn check_speech_ended(&mut self, now: Instant) -> bool {
        if self.assistant_speaking
            && self
                .last_audible_at
                .is_some_and(|t| now.saturating_duration_since(t) >= DOWNLINK_END_SILENCE)
        {
            self.assistant_speaking = false;
            self.assistant_speaking_since = None;
            self.last_audible_at = None;
            self.barge_hot = 0;
            return true;
        }
        false
    }
}

/// Discovers a local non-loopback IPv4 address for the WebRTC host ICE candidate.
fn discover_local_ip() -> IpAddr {
    if let Ok(sock) = StdUdpSocket::bind("0.0.0.0:0")
        && sock.connect("1.1.1.1:80").is_ok()
        && let Ok(addr) = sock.local_addr()
        && !addr.ip().is_unspecified()
        && !addr.ip().is_loopback()
    {
        return addr.ip();
    }
    IpAddr::V4(Ipv4Addr::LOCALHOST)
}

/// Parsed event from `codex app-server` JSON-RPC stdout.
#[derive(Debug)]
enum CodexNotif {
    Sdp(String),
    TurnStarted { turn_id: String },
    HandoffRequest { id: String, text: String },
    TranscriptDone { role: String, text: String },
    Error(String),
    Closed(Option<String>),
    Eof,
}

/// Parsed event from the WebRTC `oai-events` DataChannel.
#[derive(Debug, PartialEq, Eq)]
pub enum OaiDataEvent {
    SessionStarted,
    UserTurnStarted,
    AssistantTurnStarted,
    UserTranscriptDelta(String),
    UserTurnDone(String),
    AssistantTurnDone(String),
    DelegationCreated { id: String, text: String },
    Other,
}

/// Pure parser for OpenAI Realtime v3 `oai-events` DataChannel JSON payloads.
pub fn parse_oai_data_event(raw: &str) -> OaiDataEvent {
    let Ok(v) = serde_json::from_str::<Value>(raw) else {
        return OaiDataEvent::Other;
    };
    let kind = v.get("type").and_then(Value::as_str).unwrap_or("");
    match kind {
        "session.started" => OaiDataEvent::SessionStarted,
        "input_transcript.added" => v
            .pointer("/item/text")
            .and_then(Value::as_str)
            .map(|s| OaiDataEvent::UserTranscriptDelta(s.to_string()))
            .unwrap_or(OaiDataEvent::Other),
        "turn.created" => match v.pointer("/turn/role").and_then(Value::as_str) {
            Some("user") => OaiDataEvent::UserTurnStarted,
            Some("assistant") => OaiDataEvent::AssistantTurnStarted,
            _ => OaiDataEvent::Other,
        },
        "turn.done" => {
            let role = v.pointer("/turn/role").and_then(Value::as_str).unwrap_or("");
            let text = v
                .pointer("/turn/transcript")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            match role {
                "user" if !text.is_empty() => OaiDataEvent::UserTurnDone(text),
                "assistant" if !text.is_empty() => OaiDataEvent::AssistantTurnDone(text),
                _ => OaiDataEvent::Other,
            }
        }
        "delegation.created" => {
            let id = v
                .pointer("/item/id")
                .or_else(|| v.pointer("/item/handoff_id"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let text = v
                .pointer("/item/content")
                .and_then(Value::as_array)
                .and_then(|arr| {
                    arr.iter()
                        .find_map(|c| c.get("text").and_then(Value::as_str))
                })
                .unwrap_or("")
                .trim()
                .to_string();
            if !text.is_empty() {
                OaiDataEvent::DelegationCreated { id, text }
            } else {
                OaiDataEvent::Other
            }
        }
        _ => OaiDataEvent::Other,
    }
}

/// Pure parser for a Codex JSON-RPC notification (`method`, `params`).
fn parse_codex_notification(method: &str, params: &Value) -> Option<CodexNotif> {
    match method {
        "thread/realtime/sdp" => params
            .get("sdp")
            .and_then(Value::as_str)
            .map(|s| CodexNotif::Sdp(s.to_string())),
        "turn/started" => params
            .pointer("/turn/id")
            .and_then(Value::as_str)
            .map(|id| CodexNotif::TurnStarted {
                turn_id: id.to_string(),
            }),
        "thread/realtime/itemAdded" => {
            let item = params.get("item")?;
            if item.get("type").and_then(Value::as_str) == Some("handoff_request") {
                let id = item
                    .get("handoff_id")
                    .or_else(|| item.get("item_id"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let text = item
                    .get("input_transcript")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if !text.is_empty() {
                    return Some(CodexNotif::HandoffRequest { id, text });
                }
            }
            None
        }
        "thread/realtime/transcript/done" => {
            let role = params.get("role").and_then(Value::as_str)?.to_string();
            let text = params
                .get("text")
                .and_then(Value::as_str)?
                .trim()
                .to_string();
            (!text.is_empty()).then_some(CodexNotif::TranscriptDone { role, text })
        }
        "thread/realtime/error" => {
            let msg = params
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("realtime error")
                .to_string();
            Some(CodexNotif::Error(msg))
        }
        "thread/realtime/closed" => {
            let reason = params
                .get("reason")
                .and_then(Value::as_str)
                .map(|s| s.to_string());
            Some(CodexNotif::Closed(reason))
        }
        _ => None,
    }
}

/// Manages the spawned `codex app-server` child process and JSON-RPC 2.0 channel.
struct CodexRpc {
    child: Child,
    _empty_dir: tempfile::TempDir,
    stdin_tx: mpsc::UnboundedSender<String>,
    pending: Arc<std::sync::Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>,
    next_id: AtomicU32,
    notif_rx: mpsc::UnboundedReceiver<CodexNotif>,
}

impl CodexRpc {
    async fn spawn(program: &Path, env_vars: &[(String, String)]) -> Result<Self, CodexFailureKind> {
        let empty_dir = tempfile::Builder::new()
            .prefix("desk-codex-call-")
            .tempdir()
            .map_err(|_| CodexFailureKind::ConnectionFailed)?;

        let mut cmd = Command::new(program);
        cmd.args([
            "app-server",
            "--enable",
            "realtime_conversation",
            "-c",
            "mcp_servers={}",
        ])
        .current_dir(empty_dir.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
        for (k, v) in env_vars {
            cmd.env(k, v);
        }
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd.spawn().map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                CodexFailureKind::MissingBinary
            } else {
                CodexFailureKind::ConnectionFailed
            }
        })?;

        let stdin = child
            .stdin
            .take()
            .ok_or(CodexFailureKind::ConnectionFailed)?;
        let stdout = child
            .stdout
            .take()
            .ok_or(CodexFailureKind::ConnectionFailed)?;

        let (stdin_tx, mut stdin_rx) = mpsc::unbounded_channel::<String>();
        let (notif_tx, notif_rx) = mpsc::unbounded_channel::<CodexNotif>();
        let pending: Arc<std::sync::Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>> =
            Arc::new(std::sync::Mutex::new(HashMap::new()));

        // Writer task for stdin.
        tokio::spawn(async move {
            let mut stdin: ChildStdin = stdin;
            while let Some(line) = stdin_rx.recv().await {
                if stdin.write_all(line.as_bytes()).await.is_err() {
                    break;
                }
                if stdin.write_all(b"\n").await.is_err() {
                    break;
                }
                let _ = stdin.flush().await;
            }
        });

        // Reader task for stdout JSON-RPC messages.
        let pending_reader = pending.clone();
        let reply_tx = stdin_tx.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let Ok(msg) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                let has_id = msg.get("id").is_some();
                let method = msg.get("method").and_then(Value::as_str);

                // JSON-RPC response to our outgoing request.
                if has_id && method.is_none() {
                    if let Some(id) = msg.get("id").and_then(Value::as_u64)
                        && let Some(tx) = pending_reader.lock().unwrap().remove(&id)
                    {
                        if let Some(err) = msg.get("error") {
                            let emsg = err
                                .get("message")
                                .and_then(Value::as_str)
                                .unwrap_or("rpc error")
                                .to_string();
                            let _ = tx.send(Err(emsg));
                        } else {
                            let _ = tx.send(Ok(msg.get("result").cloned().unwrap_or(Value::Null)));
                        }
                    }
                    continue;
                }

                // ServerRequest (both `id` and `method`): unconditionally deny approvals/tools.
                if has_id && let Some(m) = method {
                    let result = deny_codex_server_request(m);
                    let resp = json!({ "id": msg["id"], "result": result });
                    let _ = reply_tx.send(resp.to_string());
                    continue;
                }

                // Notification (`method`, no `id`).
                if let Some(m) = method {
                    let params = msg.get("params").unwrap_or(&Value::Null);
                    if let Some(notif) = parse_codex_notification(m, params) {
                        let _ = notif_tx.send(notif);
                    }
                }
            }
            let _ = notif_tx.send(CodexNotif::Eof);
        });

        Ok(Self {
            child,
            _empty_dir: empty_dir,
            stdin_tx,
            pending,
            next_id: AtomicU32::new(1),
            notif_rx,
        })
    }

    fn send_notification(&self, method: &str, params: Value) {
        let msg = json!({ "method": method, "params": params });
        let _ = self.stdin_tx.send(msg.to_string());
    }

    fn send_fire_and_forget(&self, method: &str, params: Value) {
        let id = u64::from(self.next_id.fetch_add(1, Ordering::Relaxed));
        let msg = json!({ "id": id, "method": method, "params": params });
        let _ = self.stdin_tx.send(msg.to_string());
    }

    async fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        let id = u64::from(self.next_id.fetch_add(1, Ordering::Relaxed));
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, tx);
        let msg = json!({ "id": id, "method": method, "params": params });
        if self.stdin_tx.send(msg.to_string()).is_err() {
            self.pending.lock().unwrap().remove(&id);
            return Err("codex stdin closed".into());
        }
        match tokio::time::timeout(RPC_TIMEOUT, rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err("codex rpc canceled".into()),
            Err(_) => {
                self.pending.lock().unwrap().remove(&id);
                Err("codex rpc timeout".into())
            }
        }
    }

    async fn shutdown(mut self) {
        let _ = self.child.kill().await;
    }
}

/// Opens a pure-Rust `str0m` WebRTC client + local UDP socket and prepares the SDP offer
/// for bidirectional Opus audio and the `oai-events` DataChannel.
async fn create_webrtc_offer() -> Result<
    (
        Rtc,
        UdpSocket,
        SocketAddr,
        Mid,
        str0m::change::SdpPendingOffer,
        String,
    ),
    String,
> {
    let udp = UdpSocket::bind("0.0.0.0:0")
        .await
        .map_err(|e| format!("udp bind failed: {e}"))?;
    let port = udp
        .local_addr()
        .map_err(|e| format!("udp local_addr failed: {e}"))?
        .port();
    let local_addr = SocketAddr::new(discover_local_ip(), port);

    let provider = Arc::new(str0m::crypto::from_feature_flags());
    let mut rtc = RtcConfig::new()
        .set_crypto_provider(provider)
        .clear_codecs()
        .enable_opus(true, false)
        .build(Instant::now());

    let candidate = Candidate::host(local_addr, "udp").map_err(|e| format!("candidate: {e}"))?;
    rtc.add_local_candidate(candidate);

    let mut changes = rtc.sdp_api();
    let audio_mid = changes.add_media(MediaKind::Audio, Direction::SendRecv, None, None, None);
    let _dc_id = changes.add_channel("oai-events".into());
    let (offer, pending) = changes
        .apply()
        .ok_or_else(|| "str0m failed to produce SDP offer".to_string())?;
    let offer_sdp = offer.to_sdp_string();

    Ok((rtc, udp, local_addr, audio_mid, pending, offer_sdp))
}

/// Finds the negotiated Opus payload type for `audio_mid`.
fn find_opus_pt(rtc: &mut Rtc, audio_mid: Mid) -> Option<Pt> {
    rtc.writer(audio_mid)?
        .payload_params()
        .find(|p| p.spec().codec == Codec::Opus)
        .map(|p| p.pt())
}

/// Drains all pending `str0m` outputs, sending UDP datagrams and collecting WebRTC events.
async fn drain_rtc(
    rtc: &mut Rtc,
    udp: &UdpSocket,
    events: &mut Vec<Event>,
) -> Result<Instant, String> {
    loop {
        match rtc.poll_output().map_err(|e| format!("rtc poll: {e}"))? {
            Output::Timeout(t) => return Ok(t),
            Output::Transmit(tx) => {
                let _ = udp.send_to(&tx.contents, tx.destination).await;
            }
            Output::Event(ev) => events.push(ev),
        }
    }
}

fn send_phone_event(out_tx: &mpsc::Sender<(u8, Vec<u8>)>, value: Value) {
    let _ = out_tx.try_send((TAG_EVENT, value.to_string().into_bytes()));
}

/// Spawns Desk's real call agent (`call_say`) on a blocking thread for a `handoff_request`,
/// polling `call_progress` for activity updates and returning the result on `done_tx`.
fn spawn_handoff_agent(
    core: Arc<Core>,
    peer: String,
    call_id: String,
    epoch: u64,
    request: String,
    out_tx: mpsc::Sender<(u8, Vec<u8>)>,
    done_tx: mpsc::UnboundedSender<Result<String, String>>,
) {
    send_phone_event(&out_tx, json!({ "kind": "activity", "text": "Pytam agenta…" }));
    tokio::task::spawn_blocking(move || {
        if !core.audio_stream_allowed(&peer, &call_id, epoch) {
            return;
        }
        let done = Arc::new(AtomicBool::new(false));
        let (p_core, p_cid, p_out, p_done) = (
            core.clone(),
            call_id.clone(),
            out_tx.clone(),
            done.clone(),
        );
        let poller = std::thread::spawn(move || {
            let mut last_activity: Option<String> = None;
            while !p_done.load(Ordering::Acquire) {
                std::thread::sleep(Duration::from_millis(300));
                if p_done.load(Ordering::Acquire) {
                    break;
                }
                if let Ok(progress) = p_core.bridge().call_progress(&p_cid)
                    && progress.activity != last_activity
                {
                    last_activity = progress.activity.clone();
                    send_phone_event(&p_out, json!({ "kind": "activity", "text": progress.activity }));
                }
            }
        });

        let mut ask = request;
        let reply = loop {
            match core.bridge().call_say(&call_id, &ask) {
                Ok(r) => break Ok(r),
                Err(e)
                    if (e == "timeout" || e == "collecting")
                        && core.audio_stream_allowed(&peer, &call_id, epoch) =>
                {
                    ask = String::new();
                }
                Err(e) => break Err(e),
            }
        };
        done.store(true, Ordering::Release);
        let _ = poller.join();

        if !core.audio_stream_allowed(&peer, &call_id, epoch) {
            return;
        }
        let _ = done_tx.send(reply);
    });
}

/// Serves one full-duplex phone audio stream backed by ChatGPT Realtime via `codex app-server`.
///
/// On any Codex failure (missing binary, not logged in, exhausted limit, WebRTC/network error,
/// mid-call disconnect), returns `CodexOutcome::Fallback` with the intact iroh stream buffers so
/// `remote_audio::serve_stream` can announce the reason and switch seamlessly to local voice.
pub async fn serve_codex_stream<R, W>(
    core: Arc<Core>,
    peer: &str,
    call_id: &str,
    epoch: u64,
    greeting: Option<&str>,
    recv: &mut R,
    send: &mut W,
) -> CodexOutcome
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let Some(program) = core.bridge().call_codex_program() else {
        let kind = CodexFailureKind::MissingBinary;
        return CodexOutcome::Fallback {
            kind,
            reason: kind.notice_pl().into(),
            greeting_spoken: false,
            rx_buf: Vec::new(),
            muted: false,
        };
    };
    let env_vars = core.bridge().call_codex_env();
    let context = core.bridge().call_codex_context(call_id);

    let mut rpc = match CodexRpc::spawn(&program, &env_vars).await {
        Ok(r) => r,
        Err(kind) => {
            return CodexOutcome::Fallback {
                kind,
                reason: kind.notice_pl().into(),
                greeting_spoken: false,
                rx_buf: Vec::new(),
                muted: false,
            };
        }
    };

    // 1. Initialize JSON-RPC session with Codex app-server.
    if let Err(err) = rpc
        .call(
            "initialize",
            json!({
                "clientInfo": { "name": "desk", "version": "2" },
                "capabilities": { "experimentalApi": true },
            }),
        )
        .await
    {
        let kind = classify_codex_error(&err);
        rpc.shutdown().await;
        return CodexOutcome::Fallback {
            kind,
            reason: kind.notice_pl().into(),
            greeting_spoken: false,
            rx_buf: Vec::new(),
            muted: false,
        };
    }
    rpc.send_notification("initialized", json!({}));

    // 2. Check ChatGPT plan auth and quota before opening audio.
    if let Ok(account) = rpc.call("account/read", json!({})).await
        && !parse_account_is_chatgpt(&account)
    {
        let kind = CodexFailureKind::NotLoggedIn;
        rpc.shutdown().await;
        return CodexOutcome::Fallback {
            kind,
            reason: kind.notice_pl().into(),
            greeting_spoken: false,
            rx_buf: Vec::new(),
            muted: false,
        };
    }

    match rpc.call("account/rateLimits/read", json!({})).await {
        Ok(limits) if rate_limits_exhausted(&limits) => {
            let kind = CodexFailureKind::RateLimited;
            rpc.shutdown().await;
            return CodexOutcome::Fallback {
                kind,
                reason: kind.notice_pl().into(),
                greeting_spoken: false,
                rx_buf: Vec::new(),
                muted: false,
            };
        }
        Err(err) => {
            let kind = classify_codex_error(&err);
            if matches!(kind, CodexFailureKind::NotLoggedIn | CodexFailureKind::RateLimited) {
                rpc.shutdown().await;
                return CodexOutcome::Fallback {
                    kind,
                    reason: kind.notice_pl().into(),
                    greeting_spoken: false,
                    rx_buf: Vec::new(),
                    muted: false,
                };
            }
        }
        Ok(_) => {}
    }

    // 3. Start an ephemeral read-only thread in the empty temp directory.
    let thread_id = match rpc
        .call(
            "thread/start",
            json!({
                "cwd": rpc._empty_dir.path().to_string_lossy(),
                "approvalPolicy": "never",
                "sandbox": "read-only",
                "ephemeral": true,
            }),
        )
        .await
    {
        Ok(res) => match res.pointer("/thread/id").and_then(Value::as_str) {
            Some(id) => id.to_string(),
            None => {
                let kind = CodexFailureKind::ConnectionFailed;
                rpc.shutdown().await;
                return CodexOutcome::Fallback {
                    kind,
                    reason: kind.notice_pl().into(),
                    greeting_spoken: false,
                    rx_buf: Vec::new(),
                    muted: false,
                };
            }
        },
        Err(err) => {
            let kind = classify_codex_error(&err);
            rpc.shutdown().await;
            return CodexOutcome::Fallback {
                kind,
                reason: kind.notice_pl().into(),
                greeting_spoken: false,
                rx_buf: Vec::new(),
                muted: false,
            };
        }
    };

    // 4. Create local WebRTC offer (str0m + Opus + oai-events DataChannel).
    let (mut rtc, udp, local_addr, audio_mid, pending_offer, offer_sdp) =
        match create_webrtc_offer().await {
            Ok(v) => v,
            Err(_) => {
                let kind = CodexFailureKind::ConnectionFailed;
                rpc.shutdown().await;
                return CodexOutcome::Fallback {
                    kind,
                    reason: kind.notice_pl().into(),
                    greeting_spoken: false,
                    rx_buf: Vec::new(),
                    muted: false,
                };
            }
        };

    // 5. Start realtime v3 session with WebRTC transport and clientManagedHandoffs.
    let prompt = build_realtime_prompt(context.as_deref());
    let start_params = json!({
        "threadId": thread_id,
        "outputModality": "audio",
        "version": "v3",
        "includeStartupContext": false,
        "clientManagedHandoffs": true,
        "transport": { "type": "webrtc", "sdp": offer_sdp },
        "prompt": prompt,
    });
    if let Err(err) = rpc.call("thread/realtime/start", start_params).await {
        let kind = classify_codex_error(&err);
        rpc.shutdown().await;
        return CodexOutcome::Fallback {
            kind,
            reason: kind.notice_pl().into(),
            greeting_spoken: false,
            rx_buf: Vec::new(),
            muted: false,
        };
    }

    // 6. Wait for `thread/realtime/sdp` answer from Codex.
    let answer_sdp = match tokio::time::timeout(SDP_TIMEOUT, async {
        loop {
            match rpc.notif_rx.recv().await {
                Some(CodexNotif::Sdp(sdp)) => return Ok(sdp),
                Some(CodexNotif::Error(msg)) => return Err(classify_codex_error(&msg)),
                Some(CodexNotif::Closed(reason)) => {
                    return Err(reason
                        .as_deref()
                        .map(classify_codex_error)
                        .unwrap_or(CodexFailureKind::ConnectionFailed));
                }
                Some(CodexNotif::Eof) | None => return Err(CodexFailureKind::ConnectionFailed),
                Some(_) => {}
            }
        }
    })
    .await
    {
        Ok(Ok(sdp)) => sdp,
        Ok(Err(kind)) => {
            rpc.shutdown().await;
            return CodexOutcome::Fallback {
                kind,
                reason: kind.notice_pl().into(),
                greeting_spoken: false,
                rx_buf: Vec::new(),
                muted: false,
            };
        }
        Err(_) => {
            let kind = CodexFailureKind::ConnectionFailed;
            rpc.shutdown().await;
            return CodexOutcome::Fallback {
                kind,
                reason: kind.notice_pl().into(),
                greeting_spoken: false,
                rx_buf: Vec::new(),
                muted: false,
            };
        }
    };

    let sdp_answer = match SdpAnswer::from_sdp_string(&answer_sdp) {
        Ok(a) => a,
        Err(_) => {
            let kind = CodexFailureKind::ConnectionFailed;
            rpc.shutdown().await;
            return CodexOutcome::Fallback {
                kind,
                reason: kind.notice_pl().into(),
                greeting_spoken: false,
                rx_buf: Vec::new(),
                muted: false,
            };
        }
    };
    if rtc.sdp_api().accept_answer(pending_offer, sdp_answer).is_err() {
        let kind = CodexFailureKind::ConnectionFailed;
        rpc.shutdown().await;
        return CodexOutcome::Fallback {
            kind,
            reason: kind.notice_pl().into(),
            greeting_spoken: false,
            rx_buf: Vec::new(),
            muted: false,
        };
    }

    let Some(opus_pt) = find_opus_pt(&mut rtc, audio_mid) else {
        let kind = CodexFailureKind::ConnectionFailed;
        rpc.shutdown().await;
        return CodexOutcome::Fallback {
            kind,
            reason: kind.notice_pl().into(),
            greeting_spoken: false,
            rx_buf: Vec::new(),
            muted: false,
        };
    };

    // 7. Complete ICE + DTLS + SCTP handshake over UDP before entering full-duplex call loop.
    let mut events = Vec::new();
    let mut udp_buf = vec![0u8; 4096];
    let connect_deadline = Instant::now() + WEBRTC_CONNECT_TIMEOUT;
    let mut rtc_connected = false;
    while !rtc_connected {
        let timeout_at = match drain_rtc(&mut rtc, &udp, &mut events).await {
            Ok(t) => t,
            Err(_) => {
                let kind = CodexFailureKind::ConnectionFailed;
                rpc.shutdown().await;
                return CodexOutcome::Fallback {
                    kind,
                    reason: kind.notice_pl().into(),
                    greeting_spoken: false,
                    rx_buf: Vec::new(),
                    muted: false,
                };
            }
        };
        for ev in events.drain(..) {
            match ev {
                Event::Connected => rtc_connected = true,
                Event::IceConnectionStateChange(IceConnectionState::Disconnected) => {
                    let kind = CodexFailureKind::ConnectionFailed;
                    rpc.shutdown().await;
                    return CodexOutcome::Fallback {
                        kind,
                        reason: kind.notice_pl().into(),
                        greeting_spoken: false,
                        rx_buf: Vec::new(),
                        muted: false,
                    };
                }
                _ => {}
            }
        }
        if rtc_connected {
            break;
        }
        let now_i = Instant::now();
        if now_i >= connect_deadline {
            let kind = CodexFailureKind::ConnectionFailed;
            rpc.shutdown().await;
            return CodexOutcome::Fallback {
                kind,
                reason: kind.notice_pl().into(),
                greeting_spoken: false,
                rx_buf: Vec::new(),
                muted: false,
            };
        }
        let wait = timeout_at
            .min(connect_deadline)
            .saturating_duration_since(now_i)
            .max(Duration::from_millis(1));
        tokio::select! {
            biased;
            res = udp.recv_from(&mut udp_buf) => {
                if let Ok((n, src)) = res
                    && let Ok(contents) = udp_buf[..n].try_into()
                {
                    let _ = rtc.handle_input(Input::Receive(
                        Instant::now(),
                        Receive {
                            proto: Protocol::Udp,
                            source: src,
                            destination: local_addr,
                            contents,
                        },
                    ));
                }
            }
            notif = rpc.notif_rx.recv() => {
                match notif {
                    Some(CodexNotif::Error(msg)) => {
                        let kind = classify_codex_error(&msg);
                        rpc.shutdown().await;
                        return CodexOutcome::Fallback {
                            kind,
                            reason: kind.notice_pl().into(),
                            greeting_spoken: false,
                            rx_buf: Vec::new(),
                            muted: false,
                        };
                    }
                    Some(CodexNotif::Closed(reason)) => {
                        let kind = reason
                            .as_deref()
                            .map(classify_codex_error)
                            .unwrap_or(CodexFailureKind::ConnectionFailed);
                        rpc.shutdown().await;
                        return CodexOutcome::Fallback {
                            kind,
                            reason: kind.notice_pl().into(),
                            greeting_spoken: false,
                            rx_buf: Vec::new(),
                            muted: false,
                        };
                    }
                    Some(CodexNotif::Eof) | None => {
                        let kind = CodexFailureKind::ConnectionFailed;
                        rpc.shutdown().await;
                        return CodexOutcome::Fallback {
                            kind,
                            reason: kind.notice_pl().into(),
                            greeting_spoken: false,
                            rx_buf: Vec::new(),
                            muted: false,
                        };
                    }
                    _ => {}
                }
            }
            _ = tokio::time::sleep(wait) => {
                let _ = rtc.handle_input(Input::Timeout(Instant::now()));
            }
        }
    }

    // 8. Initialize 16 kHz mono Opus encoder & decoder (zero resampling needed!).
    let mut opus_enc = match OpusEncoder::new(SAMPLE_RATE as i32, 1, Application::Voip) {
        Ok(e) => e,
        Err(_) => {
            let kind = CodexFailureKind::ConnectionFailed;
            rpc.shutdown().await;
            return CodexOutcome::Fallback {
                kind,
                reason: kind.notice_pl().into(),
                greeting_spoken: false,
                rx_buf: Vec::new(),
                muted: false,
            };
        }
    };
    opus_enc.bitrate_bps = 24_000;
    let mut opus_dec = match OpusDecoder::new(SAMPLE_RATE as i32, 1) {
        Ok(d) => d,
        Err(_) => {
            let kind = CodexFailureKind::ConnectionFailed;
            rpc.shutdown().await;
            return CodexOutcome::Fallback {
                kind,
                reason: kind.notice_pl().into(),
                greeting_spoken: false,
                rx_buf: Vec::new(),
                muted: false,
            };
        }
    };

    // 9. Speak greeting if provided (once session is ready), otherwise signal listening.
    let (out_tx, mut out_rx) = mpsc::channel::<(u8, Vec<u8>)>(256);
    let mut pending_greeting = greeting
        .map(str::trim)
        .filter(|g| !g.is_empty())
        .map(ToString::to_string);
    let mut greeting_spoken = false;
    if pending_greeting.is_none() {
        send_phone_event(&out_tx, json!({ "kind": "listening" }));
    }

    let (handoff_done_tx, mut handoff_done_rx) = mpsc::unbounded_channel::<Result<String, String>>();
    let mut handled_handoffs: HashSet<String> = HashSet::new();
    let mut user_interim = String::new();
    let mut last_user_final = String::new();
    let mut last_assistant_reply = String::new();

    let mut limiter = RateLimiter::new();
    let mut barge = BargeInState::new(1);
    let mut down_seq: u32 = 0;
    let mut down_adpcm_step: u8 = 0;
    let mut down_pcm_i16: Vec<i16> = Vec::with_capacity(FRAME_SAMPLES * 4);
    let mut up_pcm_f32: Vec<f32> = Vec::with_capacity(FRAME_SAMPLES * 2);
    let mut opus_out_buf = [0u8; 1500];
    let mut opus_dec_buf = vec![0.0f32; MAX_OPUS_FRAME_16K];
    let mut tx_rtp_ts: u64 = 0;
    let mut last_uplink_sent = Instant::now();
    let silence_frame = [0.0f32; FRAME_SAMPLES];

    let mut muted = false;
    let mut rx_buf: Vec<u8> = Vec::with_capacity(2048);
    let mut tmp = [0u8; 2048];
    let started_at = Instant::now();
    let mut last_rx = Instant::now();
    let mut keepalive_tick = tokio::time::interval(Duration::from_millis(20));

    let mut fallback_kind: Option<CodexFailureKind> = None;

    'outer: loop {
        if started_at.elapsed() >= MAX_STREAM_DURATION
            || last_rx.elapsed() >= IDLE_TIMEOUT
            || !core.audio_stream_allowed(peer, call_id, epoch)
        {
            break;
        }

        // Drain str0m outputs & handle incoming WebRTC audio + oai-events.
        let rtc_timeout = match drain_rtc(&mut rtc, &udp, &mut events).await {
            Ok(t) => t,
            Err(_) => {
                fallback_kind = Some(CodexFailureKind::Disconnected);
                break;
            }
        };
        for ev in events.drain(..) {
            match ev {
                Event::IceConnectionStateChange(IceConnectionState::Disconnected) => {
                    fallback_kind = Some(CodexFailureKind::Disconnected);
                    break 'outer;
                }
                Event::ChannelOpen(_, label) if label == "oai-events" => {
                    if let Some(greet) = pending_greeting.take() {
                        rpc.send_fire_and_forget(
                            "thread/realtime/appendSpeech",
                            json!({ "threadId": thread_id, "text": greet }),
                        );
                        greeting_spoken = true;
                    }
                }
                Event::ChannelData(cd) => {
                    if !cd.binary
                        && let Ok(text) = std::str::from_utf8(&cd.data)
                    {
                        match parse_oai_data_event(text) {
                            OaiDataEvent::SessionStarted => {
                                if let Some(greet) = pending_greeting.take() {
                                    rpc.send_fire_and_forget(
                                        "thread/realtime/appendSpeech",
                                        json!({ "threadId": thread_id, "text": greet }),
                                    );
                                    greeting_spoken = true;
                                }
                            }
                            OaiDataEvent::UserTurnStarted => {
                                user_interim.clear();
                                if barge.assistant_speaking {
                                    barge.trigger_barge_in(Instant::now());
                                    down_pcm_i16.clear();
                                    down_adpcm_step = 0;
                                    send_phone_event(&out_tx, json!({ "kind": "barge_in" }));
                                }
                            }
                            OaiDataEvent::AssistantTurnStarted => {
                                barge.on_assistant_turn_started();
                            }
                            OaiDataEvent::UserTranscriptDelta(chunk) => {
                                if barge.assistant_speaking {
                                    barge.trigger_barge_in(Instant::now());
                                    down_pcm_i16.clear();
                                    down_adpcm_step = 0;
                                    send_phone_event(&out_tx, json!({ "kind": "barge_in" }));
                                }
                                user_interim.push_str(&chunk);
                                let trimmed = user_interim.trim();
                                if !trimmed.is_empty() {
                                    send_phone_event(
                                        &out_tx,
                                        json!({ "kind": "interim", "text": trimmed }),
                                    );
                                }
                            }
                            OaiDataEvent::UserTurnDone(transcript) => {
                                user_interim.clear();
                                if transcript != last_user_final {
                                    last_user_final = transcript.clone();
                                    send_phone_event(
                                        &out_tx,
                                        json!({ "kind": "final", "text": transcript }),
                                    );
                                }
                            }
                            OaiDataEvent::AssistantTurnDone(transcript) => {
                                if transcript != last_assistant_reply {
                                    last_assistant_reply = transcript.clone();
                                    send_phone_event(
                                        &out_tx,
                                        json!({ "kind": "reply", "text": transcript, "final": true }),
                                    );
                                }
                            }
                            OaiDataEvent::DelegationCreated { id, text } => {
                                let dedup_key = if id.is_empty() {
                                    text.clone()
                                } else {
                                    id
                                };
                                if handled_handoffs.insert(dedup_key) {
                                    spawn_handoff_agent(
                                        core.clone(),
                                        peer.to_string(),
                                        call_id.to_string(),
                                        epoch,
                                        text,
                                        out_tx.clone(),
                                        handoff_done_tx.clone(),
                                    );
                                }
                            }
                            OaiDataEvent::Other => {}
                        }
                    }
                }
                Event::MediaData(md) => {
                    let now_m = Instant::now();
                    if barge.is_suppressed(now_m) {
                        continue;
                    }
                    if let Ok(decoded) =
                        opus_dec.decode(&md.data, MAX_OPUS_FRAME_16K, &mut opus_dec_buf)
                        && decoded > 0
                    {
                        let slice = &opus_dec_buf[..decoded];
                        let rms = (slice.iter().map(|s| s * s).sum::<f32>() / decoded as f32).sqrt();
                        let audible = rms.is_finite() && rms >= DOWNLINK_SPEECH_RMS;
                        if audible && barge.note_audible_downlink(now_m) {
                            send_phone_event(
                                &out_tx,
                                json!({ "kind": "speaking", "gen": barge.speech_gen }),
                            );
                        }
                        if barge.assistant_speaking || audible {
                            down_pcm_i16.extend_from_slice(&f32_to_i16(slice));
                            while down_pcm_i16.len() >= FRAME_SAMPLES {
                                let chunk: Vec<i16> =
                                    down_pcm_i16.drain(..FRAME_SAMPLES).collect();
                                let adpcm = encode_adpcm(&chunk, &mut down_adpcm_step);
                                let seq = down_seq;
                                down_seq = down_seq.wrapping_add(1);
                                let mut payload = Vec::with_capacity(8 + adpcm.len());
                                payload.extend_from_slice(&barge.speech_gen.to_be_bytes());
                                payload.extend_from_slice(&seq.to_be_bytes());
                                payload.extend_from_slice(&adpcm);
                                let _ = out_tx.try_send((TAG_AUDIO_DOWN, payload));
                            }
                        }
                    }
                }
                _ => {}
            }
        }

        let rtc_wait = rtc_timeout
            .saturating_duration_since(Instant::now())
            .min(Duration::from_millis(20))
            .max(Duration::from_millis(1));

        tokio::select! {
            biased;
            maybe_out = out_rx.recv() => {
                let Some((tag, payload)) = maybe_out else { break };
                if tokio::time::timeout(
                    Duration::from_secs(10),
                    write_binary_frame(send, tag, &payload),
                )
                .await
                .is_err_and(|_| true)
                {
                    break;
                }
            }
            maybe_handoff = handoff_done_rx.recv() => {
                if let Some(reply) = maybe_handoff {
                    let formatted = match &reply {
                        Ok(text) => {
                            let trimmed = text.trim();
                            if !trimmed.is_empty() {
                                send_phone_event(
                                    &out_tx,
                                    json!({ "kind": "reply", "text": trimmed, "final": true }),
                                );
                            }
                            format_handoff_reply(Ok(trimmed))
                        }
                        Err(err) => format_handoff_reply(Err(err)),
                    };
                    rpc.send_fire_and_forget(
                        "thread/realtime/appendText",
                        json!({
                            "threadId": thread_id,
                            "role": "developer",
                            "text": formatted,
                        }),
                    );
                }
            }
            udp_res = udp.recv_from(&mut udp_buf) => {
                if let Ok((n, src)) = udp_res
                    && let Ok(contents) = udp_buf[..n].try_into()
                {
                    let _ = rtc.handle_input(Input::Receive(
                        Instant::now(),
                        Receive {
                            proto: Protocol::Udp,
                            source: src,
                            destination: local_addr,
                            contents,
                        },
                    ));
                }
            }
            notif = rpc.notif_rx.recv() => {
                match notif {
                    Some(CodexNotif::TurnStarted { turn_id }) => {
                        // Interrupt Codex's internal backing turn immediately; Desk runs the real call agent.
                        rpc.send_fire_and_forget(
                            "turn/interrupt",
                            json!({ "threadId": thread_id, "turnId": turn_id }),
                        );
                    }
                    Some(CodexNotif::HandoffRequest { id, text }) => {
                        let dedup_key = if id.is_empty() { text.clone() } else { id };
                        if handled_handoffs.insert(dedup_key) {
                            spawn_handoff_agent(
                                core.clone(),
                                peer.to_string(),
                                call_id.to_string(),
                                epoch,
                                text,
                                out_tx.clone(),
                                handoff_done_tx.clone(),
                            );
                        }
                    }
                    Some(CodexNotif::TranscriptDone { role, text }) => {
                        if role == "user" && text != last_user_final {
                            last_user_final = text.clone();
                            send_phone_event(&out_tx, json!({ "kind": "final", "text": text }));
                        } else if role == "assistant" && text != last_assistant_reply {
                            last_assistant_reply = text.clone();
                            send_phone_event(
                                &out_tx,
                                json!({ "kind": "reply", "text": text, "final": true }),
                            );
                        }
                    }
                    Some(CodexNotif::Error(msg)) => {
                        fallback_kind = Some(classify_codex_error(&msg));
                        break;
                    }
                    Some(CodexNotif::Closed(reason)) => {
                        let kind = reason
                            .as_deref()
                            .map(classify_codex_error)
                            .unwrap_or(CodexFailureKind::Disconnected);
                        fallback_kind = Some(if matches!(kind, CodexFailureKind::ConnectionFailed) {
                            CodexFailureKind::Disconnected
                        } else {
                            kind
                        });
                        break;
                    }
                    Some(CodexNotif::Eof) | None => {
                        fallback_kind = Some(CodexFailureKind::Disconnected);
                        break;
                    }
                    Some(CodexNotif::Sdp(_)) => {}
                }
            }
            read_res = recv.read(&mut tmp) => {
                let n = match read_res {
                    Ok(0) => break,
                    Ok(n) => {
                        last_rx = Instant::now();
                        n
                    }
                    Err(_) => break,
                };
                if rx_buf.len() + n > MAX_INBOUND_FRAME * 4 {
                    break;
                }
                rx_buf.extend_from_slice(&tmp[..n]);
                while rx_buf.len() >= 4 {
                    let frame_len =
                        u32::from_be_bytes([rx_buf[0], rx_buf[1], rx_buf[2], rx_buf[3]]) as usize;
                    if frame_len == 0 || frame_len > MAX_INBOUND_FRAME {
                        break 'outer;
                    }
                    if rx_buf.len() < 4 + frame_len {
                        break;
                    }
                    let raw: Vec<u8> = rx_buf.drain(..4 + frame_len).skip(4).collect();
                    if !limiter.allow(Instant::now()) {
                        let _ = write_binary_frame(
                            send,
                            TAG_EVENT,
                            json!({
                                "kind": "error",
                                "message": "Zbyt wiele ramek dźwięku.",
                                "fatal": true
                            })
                            .to_string()
                            .as_bytes(),
                        )
                        .await;
                        break 'outer;
                    }
                    let Ok((tag, payload)) = validate_inbound_frame(&raw) else {
                        break 'outer;
                    };
                    core.touch_call_public(peer, call_id, now());

                    match tag {
                        TAG_PING => {
                            let _ = out_tx.try_send((TAG_PONG, payload.to_vec()));
                        }
                        TAG_BARGE_IN => {
                            barge.trigger_barge_in(Instant::now());
                            down_pcm_i16.clear();
                            down_adpcm_step = 0;
                            send_phone_event(&out_tx, json!({ "kind": "barge_in" }));
                        }
                        TAG_MUTE => {
                            muted = payload[0] == 1;
                            if muted {
                                up_pcm_f32.clear();
                                barge.barge_hot = 0;
                            }
                        }
                        TAG_AUDIO_UP => {
                            if muted {
                                continue;
                            }
                            let Ok(samples) = decode_adpcm_f32(&payload[4..]) else {
                                break 'outer;
                            };
                            up_pcm_f32.extend_from_slice(&samples);
                            while up_pcm_f32.len() >= FRAME_SAMPLES {
                                let frame: Vec<f32> = up_pcm_f32.drain(..FRAME_SAMPLES).collect();
                                if let Some(since) = barge.assistant_speaking_since {
                                    let rms = (frame.iter().map(|s| s * s).sum::<f32>()
                                        / frame.len() as f32)
                                        .sqrt();
                                    if should_remote_barge_in(
                                        since.elapsed(),
                                        rms,
                                        &mut barge.barge_hot,
                                    ) {
                                        barge.trigger_barge_in(Instant::now());
                                        down_pcm_i16.clear();
                                        down_adpcm_step = 0;
                                        send_phone_event(&out_tx, json!({ "kind": "barge_in" }));
                                    }
                                } else {
                                    barge.barge_hot = 0;
                                }
                                if let Ok(len) =
                                    opus_enc.encode(&frame, FRAME_SAMPLES, &mut opus_out_buf)
                                    && let Some(writer) = rtc.writer(audio_mid)
                                {
                                    let rtp_time =
                                        MediaTime::new(tx_rtp_ts, Frequency::FORTY_EIGHT_KHZ);
                                    tx_rtp_ts = tx_rtp_ts.wrapping_add(OPUS_RTP_STEP_20MS);
                                    let _ = writer.write(
                                        opus_pt,
                                        Instant::now(),
                                        rtp_time,
                                        &opus_out_buf[..len],
                                    );
                                    last_uplink_sent = Instant::now();
                                }
                            }
                        }
                        _ => break 'outer,
                    }
                }
            }
            _ = keepalive_tick.tick() => {
                let tick_now = Instant::now();
                // Keep OpenAI's WebRTC audio track alive with silent frames while muted or before first uplink frame.
                if tick_now.saturating_duration_since(last_uplink_sent) >= Duration::from_millis(40)
                    && let Ok(len) =
                        opus_enc.encode(&silence_frame, FRAME_SAMPLES, &mut opus_out_buf)
                    && let Some(writer) = rtc.writer(audio_mid)
                {
                    let rtp_time = MediaTime::new(tx_rtp_ts, Frequency::FORTY_EIGHT_KHZ);
                    tx_rtp_ts = tx_rtp_ts.wrapping_add(OPUS_RTP_STEP_20MS);
                    let _ = writer.write(opus_pt, tick_now, rtp_time, &opus_out_buf[..len]);
                    last_uplink_sent = tick_now;
                }
                if barge.check_speech_ended(tick_now) {
                    down_pcm_i16.clear();
                    let _ = out_tx
                        .try_send((TAG_SPEECH_END, barge.speech_gen.to_be_bytes().to_vec()));
                    send_phone_event(&out_tx, json!({ "kind": "listening" }));
                }
                let _ = rtc.handle_input(Input::Timeout(tick_now));
            }
            _ = tokio::time::sleep(rtc_wait) => {
                let _ = rtc.handle_input(Input::Timeout(Instant::now()));
            }
        }
    }

    rpc.send_fire_and_forget("thread/realtime/stop", json!({ "threadId": thread_id }));
    rpc.shutdown().await;
    up_pcm_f32.clear();
    down_pcm_i16.clear();

    if let Some(kind) = fallback_kind {
        CodexOutcome::Fallback {
            kind,
            reason: kind.notice_pl().into(),
            greeting_spoken,
            rx_buf,
            muted,
        }
    } else {
        CodexOutcome::Ended
    }
}

/// Optional live integration probe (ignored in normal unit test runs; run explicitly with
/// `cargo test --lib remote_audio_codex::tests::live_codex_webrtc_roundtrip -- --ignored --nocapture`).
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_call_voice_defaults_to_auto_and_accepts_codex_and_local() {
        assert_eq!(normalize_call_voice(""), CALL_VOICE_AUTO);
        assert_eq!(normalize_call_voice("auto"), CALL_VOICE_AUTO);
        assert_eq!(normalize_call_voice("unknown"), CALL_VOICE_AUTO);
        assert_eq!(normalize_call_voice("local"), CALL_VOICE_LOCAL);
        assert_eq!(normalize_call_voice("codex"), CALL_VOICE_CODEX);
        assert_eq!(normalize_call_voice(" CODEX "), CALL_VOICE_CODEX);
        assert_eq!(normalize_call_voice_consent(""), CALL_VOICE_CONSENT_UNSET);
        assert_eq!(normalize_call_voice_consent("allow"), CALL_VOICE_CONSENT_ALLOW);
        assert_eq!(normalize_call_voice_consent("deny"), CALL_VOICE_CONSENT_DENY);
        assert_eq!(normalize_call_voice_consent("other"), CALL_VOICE_CONSENT_UNSET);
    }

    #[test]
    fn decide_call_voice_never_uses_codex_without_consent_or_when_local() {
        let ready = CodexProbe {
            installed: true,
            chatgpt_plan: true,
            has_free_limit: true,
            realtime_supported: true,
            probe_error: false,
        };

        // Default auto + no consent yet -> stays local and requests one-time consent.
        let d = decide_call_voice("auto", "", &ready);
        assert_eq!(d.effective, "local");
        assert_eq!(d.reason, "waiting_consent");
        assert!(d.needs_consent);
        assert!(d.codex_ready);

        // Auto + consent allowed + ready -> uses Codex!
        let d = decide_call_voice("auto", "allow", &ready);
        assert_eq!(d.effective, "codex");
        assert_eq!(d.reason, "codex_active");
        assert!(!d.needs_consent);

        // Auto + consent denied -> stays local, does not re-ask.
        let d = decide_call_voice("auto", "deny", &ready);
        assert_eq!(d.effective, "local");
        assert_eq!(d.reason, "consent_denied");
        assert!(!d.needs_consent);

        // Manual local -> always local even with consent allowed.
        let d = decide_call_voice("local", "allow", &ready);
        assert_eq!(d.effective, "local");
        assert_eq!(d.reason, "choice_local");
        assert!(!d.needs_consent);

        // Manual codex without consent -> stays local until answered.
        let d = decide_call_voice("codex", "", &ready);
        assert_eq!(d.effective, "local");
        assert_eq!(d.reason, "waiting_consent");
        assert!(d.needs_consent);

        // Auto with missing binary / non-ChatGPT plan / exhausted limit / probe error -> local & no consent prompt!
        for (probe, expected_reason) in [
            (CodexProbe { installed: false, ..ready.clone() }, "codex_missing"),
            (CodexProbe { chatgpt_plan: false, ..ready.clone() }, "not_chatgpt_plan"),
            (CodexProbe { has_free_limit: false, ..ready.clone() }, "rate_limited"),
            (CodexProbe { probe_error: true, ..ready.clone() }, "probe_failed"),
        ] {
            let d = decide_call_voice("auto", "", &probe);
            assert_eq!(d.effective, "local");
            assert_eq!(d.reason, expected_reason);
            assert!(!d.needs_consent);
        }

        // Realtime unsupported while ChatGPT account + quota ARE ready -> intermediate Codex STT fallback
        // (still gated by the same one-time OpenAI consent prompt!).
        let stt_only = CodexProbe { realtime_supported: false, ..ready.clone() };
        let d = decide_call_voice("auto", "", &stt_only);
        assert_eq!(d.effective, "local");
        assert_eq!(d.reason, "waiting_consent");
        assert!(d.needs_consent);

        let d = decide_call_voice("auto", "allow", &stt_only);
        assert_eq!(d.effective, CALL_VOICE_CODEX_STT);
        assert_eq!(d.reason, "codex_stt_fallback");
        assert!(!d.needs_consent);

        let d = decide_call_voice("codex", "allow", &stt_only);
        assert_eq!(d.effective, CALL_VOICE_CODEX_STT);
        assert_eq!(d.reason, "codex_stt_fallback");

        let d = decide_call_voice("auto", "deny", &stt_only);
        assert_eq!(d.effective, "local");
        assert_eq!(d.reason, "consent_denied");
        assert!(!d.needs_consent);

        // Hard OpenAI gate covers both live voice and Codex STT fallback.
        assert!(!call_voice_allows_openai("auto", ""));
        assert!(!call_voice_allows_openai("auto", "deny"));
        assert!(!call_voice_allows_openai("local", "allow"));
        assert!(!call_voice_allows_openai("codex", ""));
        assert!(call_voice_allows_openai("auto", "allow"));
        assert!(call_voice_allows_openai("codex", "allow"));
    }

    #[test]
    fn parses_account_chatgpt_plan_and_realtime_feature_support() {
        assert!(parse_account_is_chatgpt(&json!({ "account": { "type": "chatgpt", "planType": "plus" } })));
        assert!(!parse_account_is_chatgpt(&json!({ "account": { "type": "apiKey" } })));
        assert!(!parse_account_is_chatgpt(&json!({ "account": null })));

        assert_eq!(
            parse_realtime_supported(&json!({
                "data": [{ "name": "realtime_conversation", "enabled": true, "defaultEnabled": true }]
            })),
            Some(true)
        );
        assert_eq!(
            parse_realtime_supported(&json!({
                "data": [{ "name": "realtime_conversation", "enabled": false, "defaultEnabled": false }]
            })),
            Some(false)
        );
        assert_eq!(parse_realtime_supported(&json!({ "data": [] })), None);
    }

    #[test]
    fn classifies_missing_auth_limit_and_connection_errors() {
        assert_eq!(
            classify_codex_error("codex binary not found"),
            CodexFailureKind::MissingBinary
        );
        assert_eq!(
            classify_codex_error("401 Unauthorized: not logged in"),
            CodexFailureKind::NotLoggedIn
        );
        assert_eq!(
            classify_codex_error("usage limit reached (429 Too Many Requests)"),
            CodexFailureKind::RateLimited
        );
        assert_eq!(
            classify_codex_error("network reset by peer"),
            CodexFailureKind::ConnectionFailed
        );
        assert!(CodexFailureKind::RateLimited.notice_pl().contains("Limit Codexa"));
        assert!(CodexFailureKind::NotLoggedIn.notice_pl().contains("nie jest zalogowany"));
    }

    #[test]
    fn detects_exhausted_rate_limits() {
        assert!(!rate_limits_exhausted(&json!({
            "rateLimits": {
                "primary": { "usedPercent": 12 },
                "secondary": { "usedPercent": 2 }
            }
        })));
        assert!(rate_limits_exhausted(&json!({
            "rateLimits": {
                "primary": { "usedPercent": 100 },
                "secondary": { "usedPercent": 20 }
            }
        })));
        assert!(rate_limits_exhausted(&json!({
            "rateLimits": {
                "primary": { "usedPercent": 10 },
                "secondary": { "usedPercent": 100.0 }
            }
        })));
    }

    #[test]
    fn denies_all_codex_approval_and_tool_requests() {
        assert_eq!(
            deny_codex_server_request("item/commandExecution/requestApproval"),
            json!({ "decision": "decline" })
        );
        assert_eq!(
            deny_codex_server_request("item/fileChange/requestApproval"),
            json!({ "decision": "decline" })
        );
        assert_eq!(
            deny_codex_server_request("item/permissions/requestApproval"),
            json!({ "permissions": {}, "scope": "turn" })
        );
        assert_eq!(
            deny_codex_server_request("item/tool/call")["success"],
            json!(false)
        );
    }

    #[test]
    fn parses_oai_events_for_turns_transcripts_and_delegations() {
        assert_eq!(
            parse_oai_data_event(r#"{"type":"session.started"}"#),
            OaiDataEvent::SessionStarted
        );
        assert_eq!(
            parse_oai_data_event(r#"{"type":"turn.created","turn":{"role":"user"}}"#),
            OaiDataEvent::UserTurnStarted
        );
        assert_eq!(
            parse_oai_data_event(r#"{"type":"turn.created","turn":{"role":"assistant"}}"#),
            OaiDataEvent::AssistantTurnStarted
        );
        assert_eq!(
            parse_oai_data_event(
                r#"{"type":"delegation.created","item":{"id":"item_1","content":[{"type":"input_text","text":"Sprawdź testy"}]}}"#
            ),
            OaiDataEvent::DelegationCreated {
                id: "item_1".into(),
                text: "Sprawdź testy".into(),
            }
        );
    }

    #[test]
    fn barge_in_state_bumps_generation_by_two_and_suppresses_stale_tail() {
        let t0 = Instant::now();
        let mut b = BargeInState::new(1);
        assert!(b.note_audible_downlink(t0));
        assert!(!b.note_audible_downlink(t0 + Duration::from_millis(20)));
        let next_gen = b.trigger_barge_in(t0 + Duration::from_millis(400));
        assert_eq!(next_gen, 3);
        assert!(!b.assistant_speaking);
        assert!(b.is_suppressed(t0 + Duration::from_millis(500)));
        assert!(!b.is_suppressed(t0 + Duration::from_millis(900)));

        // Explicit new assistant turn clears suppression immediately.
        b.trigger_barge_in(t0 + Duration::from_millis(1000));
        assert!(b.is_suppressed(t0 + Duration::from_millis(1050)));
        b.on_assistant_turn_started();
        assert!(!b.is_suppressed(t0 + Duration::from_millis(1050)));
    }

    #[test]
    fn opus_16k_and_adpcm_roundtrip_preserves_signal() {
        let pcm: Vec<f32> = (0..FRAME_SAMPLES)
            .map(|i| (2.0 * std::f32::consts::PI * 440.0 * i as f32 / SAMPLE_RATE as f32).sin() * 0.5)
            .collect();
        let mut step = 0u8;
        let adpcm = encode_adpcm(&f32_to_i16(&pcm), &mut step);
        let decoded_in = decode_adpcm_f32(&adpcm).unwrap();
        assert_eq!(decoded_in.len(), FRAME_SAMPLES);

        let mut enc = OpusEncoder::new(SAMPLE_RATE as i32, 1, Application::Voip).unwrap();
        let mut dec = OpusDecoder::new(SAMPLE_RATE as i32, 1).unwrap();
        let mut pkt = [0u8; 1500];
        let mut out = vec![0.0f32; MAX_OPUS_FRAME_16K];
        // Feed 3 frames so Opus encoder lookahead settles.
        let mut last_rms = 0.0f32;
        for _ in 0..3 {
            let n = enc.encode(&decoded_in, FRAME_SAMPLES, &mut pkt).unwrap();
            assert!(n > 2);
            let m = dec.decode(&pkt[..n], MAX_OPUS_FRAME_16K, &mut out).unwrap();
            assert_eq!(m, FRAME_SAMPLES);
            last_rms = (out[..m].iter().map(|s| s * s).sum::<f32>() / m as f32).sqrt();
        }
        assert!(last_rms > 0.15, "expected audible decoded tone, got rms={last_rms}");
    }

    #[tokio::test]
    async fn webrtc_offer_includes_opus_and_oai_events() {
        let (_rtc, _udp, _addr, _mid, _pending, sdp) = create_webrtc_offer().await.unwrap();
        assert!(sdp.contains("m=audio"), "missing audio m-line in SDP");
        assert!(sdp.contains("opus/48000/2"), "missing Opus rtpmap in SDP");
        assert!(sdp.contains("m=application"), "missing DataChannel m-line in SDP");
    }

    #[test]
    fn prompt_enforces_delegation_and_no_voice_approvals() {
        let p = build_realtime_prompt(Some("Rozmowa z agentem Claude"));
        assert!(p.contains("handoff"));
        assert!(p.contains("nie zatwierdzaj"));
        assert!(p.contains("Rozmowa z agentem Claude"));
    }

    /// Live end-to-end test against real `codex app-server` using synthetic `say` voice.
    /// Run explicitly:
    /// `CARGO_TARGET_DIR=/Volumes/agents/build/call-chatgpt cargo test -j 4 --lib remote_audio_codex::tests::live_codex_webrtc_roundtrip -- --ignored --nocapture`
    #[tokio::test]
    #[ignore]
    async fn live_codex_webrtc_roundtrip() {
        use crate::remote::{Bridge, StartedCall};

        struct LiveProbeBridge {
            say_calls: std::sync::Mutex<Vec<String>>,
        }
        impl Bridge for LiveProbeBridge {
            fn sessions(&self) -> Vec<crate::remote::RemoteSession> {
                vec![]
            }
            fn read_lines(&self, _: &str, _: u32) -> Result<String, String> {
                Ok(String::new())
            }
            fn send_text(&self, _: &str, _: &str) -> Result<(), String> {
                Ok(())
            }
            fn permissions(&self) -> Vec<crate::remote::PermissionRequest> {
                vec![]
            }
            fn answer_permission(&self, _: &str, _: bool) -> Result<(), String> {
                Ok(())
            }
            fn call_capabilities(&self) -> Vec<String> {
                vec!["progress".into(), "audio".into(), "codex".into()]
            }
            fn call_voice_engine(&self) -> &'static str {
                CALL_VOICE_CODEX
            }
            fn call_voice_consent(&self) -> &'static str {
                CALL_VOICE_CONSENT_ALLOW
            }
            fn call_codex_program(&self) -> Option<PathBuf> {
                crate::agents::which("codex")
            }
            fn call_codex_context(&self, _call_id: &str) -> Option<String> {
                Some("Rozmowa z agentem Claude w projekcie testowym".into())
            }
            fn call_audio_ready(&self) -> Option<&'static str> {
                Some(CALL_VOICE_CODEX)
            }
            fn call_start(
                &self,
                _: Option<&str>,
                _: Option<&str>,
            ) -> Result<StartedCall, String> {
                Ok(StartedCall {
                    call_id: "live-codex-1".into(),
                    project: None,
                    greeting: None,
                })
            }
            fn call_say(&self, _call_id: &str, text: &str) -> Result<String, String> {
                self.say_calls.lock().unwrap().push(text.to_string());
                Ok("Wszystkie 42 testy przeszły pomyślnie i gałąź jest czysta.".into())
            }
            fn call_progress(&self, _: &str) -> Result<crate::remote::CallProgress, String> {
                Ok(crate::remote::CallProgress::default())
            }
        }

        // Synthesize two short Polish utterances via macOS `say` into RAM (temp file deleted right away).
        fn synth_pcm_16k(phrase: &str) -> Vec<i16> {
            let tmp = tempfile::Builder::new().suffix(".wav").tempfile().unwrap();
            let status = std::process::Command::new("say")
                .args([
                    "-v",
                    "Zosia",
                    "-o",
                    tmp.path().to_str().unwrap(),
                    "--data-format=LEI16@16000",
                    phrase,
                ])
                .status()
                .expect("macOS say command");
            assert!(status.success(), "say failed");
            let bytes = std::fs::read(tmp.path()).unwrap();
            // Skip 44-byte standard RIFF/WAV header or locate "data" chunk.
            let data_pos = bytes
                .windows(4)
                .position(|w| w == b"data")
                .map(|p| p + 8)
                .unwrap_or(44);
            bytes[data_pos..]
                .chunks_exact(2)
                .map(|c| i16::from_le_bytes([c[0], c[1]]))
                .collect()
        }

        let bridge = Arc::new(LiveProbeBridge {
            say_calls: std::sync::Mutex::new(Vec::new()),
        });
        let dir = tempfile::tempdir().unwrap();
        let mut store = crate::remote::DeviceStore::load(&dir.path().join("devices.json"));
        store.add("probe", "phone-1", 100).unwrap();
        store.set_terminal_access("phone-1", true).unwrap();
        let core = Core::new(store, bridge.clone(), Box::new(|_| {}));
        let _ = core.handle(
            "phone-1",
            crate::remote::Request::CallStart {
                project: None,
                incoming_id: None,
            },
            102,
        );
        let (epoch, _voice, _greeting) = core
            .authorize_call_audio("phone-1", "live-codex-1", "adpcm", SAMPLE_RATE, 103)
            .unwrap();

        let (client, server) = tokio::io::duplex(256 * 1024);
        let srv_core = core.clone();
        let t_start = Instant::now();
        let server_task = tokio::spawn(async move {
            let (mut sr, mut sw) = tokio::io::split(server);
            serve_codex_stream(
                srv_core,
                "phone-1",
                "live-codex-1",
                epoch,
                None,
                &mut sr,
                &mut sw,
            )
            .await
        });

        let (mut cr, mut cw) = tokio::io::split(client);
        let events_log = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let audio_down_frames = Arc::new(AtomicU32::new(0));
        let first_audio_ms = Arc::new(std::sync::Mutex::new(None::<u128>));
        let ev_clone = events_log.clone();
        let frames_clone = audio_down_frames.clone();
        let first_clone = first_audio_ms.clone();

        let reader = tokio::spawn(async move {
            let mut len_buf = [0u8; 4];
            while cr.read_exact(&mut len_buf).await.is_ok() {
                let len = u32::from_be_bytes(len_buf) as usize;
                let mut buf = vec![0u8; len];
                if cr.read_exact(&mut buf).await.is_err() {
                    break;
                }
                let tag = buf[0];
                if tag == TAG_AUDIO_DOWN {
                    let prev = frames_clone.fetch_add(1, Ordering::Relaxed);
                    if prev == 0 {
                        *first_clone.lock().unwrap() = Some(t_start.elapsed().as_millis());
                    }
                } else if tag == TAG_EVENT {
                    if let Ok(s) = std::str::from_utf8(&buf[1..]) {
                        ev_clone.lock().unwrap().push(s.to_string());
                    }
                }
            }
        });

        // Wait briefly for WebRTC connect + `listening`.
        for _ in 0..80 {
            if events_log.lock().unwrap().iter().any(|e| e.contains("\"listening\"")) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let connected_ms = t_start.elapsed().as_millis();
        eprintln!("[LIVE] connected in {connected_ms} ms");

        // Send synthetic utterance 1 (greeting) + 2s silence.
        let mut step = 0u8;
        let mut seq = 0u32;
        async fn send_pcm<W: AsyncWrite + Unpin>(
            w: &mut W,
            pcm: &[i16],
            step: &mut u8,
            seq: &mut u32,
        ) {
            for chunk in pcm.chunks(FRAME_SAMPLES) {
                let mut padded = chunk.to_vec();
                padded.resize(FRAME_SAMPLES, 0);
                let adpcm = encode_adpcm(&padded, step);
                let mut payload = Vec::with_capacity(4 + adpcm.len());
                payload.extend_from_slice(&seq.to_be_bytes());
                payload.extend_from_slice(&adpcm);
                *seq += 1;
                let _ = write_binary_frame(w, TAG_AUDIO_UP, &payload).await;
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }

        let u1 = synth_pcm_16k("Cześć, słyszysz mnie?");
        send_pcm(&mut cw, &u1, &mut step, &mut seq).await;
        let after_u1 = Instant::now();
        let mut first_after_u1 = None;
        let silence = vec![0i16; FRAME_SAMPLES];
        for _ in 0..250 {
            send_pcm(&mut cw, &silence, &mut step, &mut seq).await;
            if first_after_u1.is_none() && audio_down_frames.load(Ordering::Relaxed) > 0 {
                first_after_u1 = Some(after_u1.elapsed().as_millis());
            }
            if first_after_u1.is_some()
                && after_u1.elapsed() > Duration::from_secs(4)
                && events_log.lock().unwrap().iter().any(|e| e.contains("\"reply\""))
            {
                break;
            }
        }
        eprintln!(
            "[LIVE] turn1 first audio after speech end: {:?} ms, total down frames: {}",
            first_after_u1,
            audio_down_frames.load(Ordering::Relaxed)
        );

        // Send synthetic utterance 2 (delegation to Desk agent).
        let u2 = synth_pcm_16k("Sprawdź proszę stan testów w projekcie.");
        send_pcm(&mut cw, &u2, &mut step, &mut seq).await;
        let after_u2 = Instant::now();
        for _ in 0..500 {
            send_pcm(&mut cw, &silence, &mut step, &mut seq).await;
            let got_agent = !bridge.say_calls.lock().unwrap().is_empty();
            let replies = events_log
                .lock()
                .unwrap()
                .iter()
                .filter(|e| e.contains("\"reply\""))
                .count();
            if got_agent && replies >= 2 && after_u2.elapsed() > Duration::from_secs(6) {
                break;
            }
        }

        // Test explicit barge-in!
        let _ = write_binary_frame(&mut cw, TAG_BARGE_IN, &[]).await;
        tokio::time::sleep(Duration::from_millis(250)).await;

        let _ = cw.shutdown().await;
        drop(cw);
        let outcome = server_task.await.unwrap();
        let _ = reader.await;

        let evs = events_log.lock().unwrap().clone();
        let say_count = bridge.say_calls.lock().unwrap().len();
        eprintln!(
            "[LIVE] down_frames={}, call_say_count={}, events_count={}, has_barge_in={}",
            audio_down_frames.load(Ordering::Relaxed),
            say_count,
            evs.len(),
            evs.iter().any(|e| e.contains("\"barge_in\""))
        );
        assert!(matches!(outcome, CodexOutcome::Ended));
        assert!(audio_down_frames.load(Ordering::Relaxed) > 10, "expected downlink ADPCM frames");
        assert!(say_count >= 1, "expected handoff to reach Desk call_say agent");
        assert!(evs.iter().any(|e| e.contains("\"barge_in\"")));
    }
}
