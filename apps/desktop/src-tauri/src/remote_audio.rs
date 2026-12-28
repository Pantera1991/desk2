//! Full-duplex encrypted call audio over the existing iroh `desk/1` connection.
//!
//! After `Request::CallAudio` is authenticated and `Response::CallAudioReady` is sent,
//! the same bidirectional QUIC stream carries tiny binary frames:
//! `[u32 len_be][u8 tag][payload]` (with `len = 1 + payload.len()`).
//!
//! Codec: self-contained 20 ms IMA ADPCM frames at 16 kHz mono (164 B / 20 ms = 65.6 kbps,
//! 4x smaller than raw 16-bit PCM). Audio is never written to persistent storage or logged.

#[cfg_attr(not(feature = "voice"), allow(dead_code))]
pub(crate) mod cut_in;
#[cfg(feature = "voice")]
mod ears;
mod speech;
pub(crate) mod talk;
#[cfg(all(test, feature = "voice"))]
mod talk_tests;

use crate::remote::{Core, now};
use serde_json::json;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::time::{Duration, Instant};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::mpsc;

pub const CODEC_ADPCM: &str = "adpcm";
/// Reserved `CallAudio` id for live encrypted phone-to-Desk dictation via TinyASR.
/// Older Desks reject unknown call ids with `no_call`, so newer phones fall back to system dictation cleanly.
pub const DICTATE_AUDIO_CALL_ID: &str = "__dictate__";
pub const SAMPLE_RATE: u32 = 16_000;
/// 20 ms at 16 kHz mono = 320 samples = 4-byte IMA ADPCM header + 160 bytes = 164 bytes.
pub const FRAME_SAMPLES: usize = 320;
/// Maximum payload bytes accepted from an untrusted phone per inbound frame.
pub const MAX_INBOUND_FRAME: usize = 1024;
/// Maximum IMA ADPCM payload bytes per audio frame (<= 100 ms = 1600 samples).
pub const MAX_ADPCM_PAYLOAD_BYTES: usize = 804;
/// Sustained inbound frame rate limit (50 fps nominal + 2x jitter headroom).
pub const MAX_FRAMES_PER_SEC: f64 = 100.0;
pub const MAX_FRAMES_BURST: f64 = 120.0;
/// Close idle streams if the phone disappears without closing QUIC cleanly.
pub const IDLE_TIMEOUT: Duration = Duration::from_secs(120);
/// Hard cap on a single continuous audio stream.
pub const MAX_STREAM_DURATION: Duration = Duration::from_secs(4 * 60 * 60);

// Client -> Server frame tags
pub const TAG_AUDIO_UP: u8 = 0x01;
pub const TAG_BARGE_IN: u8 = 0x02;
pub const TAG_MUTE: u8 = 0x03;
pub const TAG_PING: u8 = 0x04;
/// What the speech recognition of the phone says about a sentence, see `ears`.
pub const TAG_WORDS: u8 = 0x05;

// Server -> Client frame tags
pub const TAG_AUDIO_DOWN: u8 = 0x11;
pub const TAG_SPEECH_END: u8 = 0x12;
pub const TAG_EVENT: u8 = 0x13;
pub const TAG_PONG: u8 = 0x14;

// Standard IMA ADPCM tables (identical on Rust, Kotlin, and Swift).
const INDEX_TABLE: [i8; 16] = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];
const STEP_TABLE: [i32; 89] = [
    7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66,
    73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449,
    494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272,
    2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493,
    10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];

/// Encodes mono 16-bit PCM into a self-contained IMA ADPCM frame:
/// `[predictor: i16 le][step_index: u8][odd_flag: u8][packed 4-bit nibbles...]`.
///
/// `step` is the step index the previous frame of the same voice ended with. Starting every frame
/// at the smallest step again cannot follow loud speech for its first 2 ms: a click 50 times a second.
pub fn encode_adpcm(samples: &[i16], step: &mut u8) -> Vec<u8> {
    if samples.is_empty() {
        return Vec::new();
    }
    let mut predictor = i32::from(samples[0]);
    let mut index = i32::from(*step).clamp(0, 88);
    let rest = samples.len() - 1;
    let odd_flag: u8 = if rest % 2 == 1 { 1 } else { 0 };
    let mut out = Vec::with_capacity(4 + rest.div_ceil(2));
    out.extend_from_slice(&samples[0].to_le_bytes());
    out.push(index as u8);
    out.push(odd_flag);

    let mut pending_nibble: Option<u8> = None;
    for &sample in &samples[1..] {
        let step = STEP_TABLE[index as usize];
        let mut diff = i32::from(sample) - predictor;
        let mut nibble: u8 = 0;
        if diff < 0 {
            nibble = 8;
            diff = -diff;
        }
        let mut delta = step >> 3;
        if diff >= step {
            nibble |= 4;
            diff -= step;
            delta += step;
        }
        if diff >= (step >> 1) {
            nibble |= 2;
            diff -= step >> 1;
            delta += step >> 1;
        }
        if diff >= (step >> 2) {
            nibble |= 1;
            delta += step >> 2;
        }
        if (nibble & 8) != 0 {
            predictor -= delta;
        } else {
            predictor += delta;
        }
        predictor = predictor.clamp(-32768, 32767);
        index = (index + i32::from(INDEX_TABLE[nibble as usize])).clamp(0, 88);

        if let Some(lo) = pending_nibble.take() {
            out.push(lo | (nibble << 4));
        } else {
            pending_nibble = Some(nibble);
        }
    }
    if let Some(lo) = pending_nibble {
        out.push(lo);
    }
    *step = index as u8;
    out
}

/// Decodes a self-contained IMA ADPCM frame into mono `f32` samples in `[-1.0, 1.0]`.
/// Strictly validates header and bounds so malformed untrusted packets never panic or over-allocate.
pub fn decode_adpcm_f32(packet: &[u8]) -> Result<Vec<f32>, &'static str> {
    if packet.len() < 4 || packet.len() > MAX_ADPCM_PAYLOAD_BYTES {
        return Err("invalid adpcm packet length");
    }
    let mut predictor = i32::from(i16::from_le_bytes([packet[0], packet[1]]));
    let mut index = i32::from(packet[2]);
    let odd_flag = packet[3];
    if index > 88 || odd_flag > 1 {
        return Err("invalid adpcm header");
    }
    let nibble_bytes = &packet[4..];
    let total_nibbles = nibble_bytes.len() * 2;
    let sample_nibbles = if odd_flag == 1 {
        total_nibbles.checked_sub(1).ok_or("invalid adpcm odd flag")?
    } else {
        total_nibbles
    };
    let mut out = Vec::with_capacity(1 + sample_nibbles);
    out.push(predictor as f32 / 32768.0);

    let mut emitted = 0usize;
    for &byte in nibble_bytes {
        for shift in [0u8, 4u8] {
            if emitted >= sample_nibbles {
                break;
            }
            let nibble = (byte >> shift) & 0x0f;
            let step = STEP_TABLE[index as usize];
            let mut delta = step >> 3;
            if (nibble & 4) != 0 {
                delta += step;
            }
            if (nibble & 2) != 0 {
                delta += step >> 1;
            }
            if (nibble & 1) != 0 {
                delta += step >> 2;
            }
            if (nibble & 8) != 0 {
                predictor -= delta;
            } else {
                predictor += delta;
            }
            predictor = predictor.clamp(-32768, 32767);
            index = (index + i32::from(INDEX_TABLE[nibble as usize])).clamp(0, 88);
            out.push(predictor as f32 / 32768.0);
            emitted += 1;
        }
    }
    Ok(out)
}

pub fn f32_to_i16(samples: &[f32]) -> Vec<i16> {
    samples
        .iter()
        .map(|&s| {
            let clamped = if s.is_finite() { s.clamp(-1.0, 1.0) } else { 0.0 };
            (clamped * 32767.0).round() as i16
        })
        .collect()
}

/// Token bucket guarding against frame flooding from an untrusted phone.
pub(crate) struct RateLimiter {
    tokens: f64,
    last: Instant,
}

impl RateLimiter {
    pub(crate) fn new() -> Self {
        Self {
            tokens: MAX_FRAMES_BURST,
            last: Instant::now(),
        }
    }

    pub(crate) fn allow(&mut self, at: Instant) -> bool {
        let dt = at.saturating_duration_since(self.last).as_secs_f64();
        self.last = at;
        self.tokens = (self.tokens + dt * MAX_FRAMES_PER_SEC).min(MAX_FRAMES_BURST);
        if self.tokens >= 1.0 {
            self.tokens -= 1.0;
            true
        } else {
            false
        }
    }
}

/// Validates and parses an inbound binary frame `(tag, payload)`.
pub fn validate_inbound_frame(raw: &[u8]) -> Result<(u8, &[u8]), &'static str> {
    if raw.is_empty() || raw.len() > MAX_INBOUND_FRAME {
        return Err("frame size out of bounds");
    }
    let (tag, payload) = (raw[0], &raw[1..]);
    match tag {
        TAG_AUDIO_UP => {
            if payload.len() < 8 || payload.len() - 4 > MAX_ADPCM_PAYLOAD_BYTES {
                return Err("audio frame out of bounds");
            }
        }
        TAG_BARGE_IN => {
            if !payload.is_empty() {
                return Err("barge-in payload must be empty");
            }
        }
        TAG_MUTE => {
            if payload.len() != 1 || payload[0] > 1 {
                return Err("invalid mute payload");
            }
        }
        TAG_PING => {
            if payload.len() != 8 {
                return Err("invalid ping payload");
            }
        }
        TAG_WORDS => {
            #[cfg(feature = "voice")]
            let ok = ears::valid(payload);
            #[cfg(not(feature = "voice"))]
            let ok = payload.len() >= 5 && payload[0] <= 4;
            if !ok {
                return Err("invalid words payload");
            }
        }
        _ => return Err("unknown audio frame tag"),
    }
    Ok((tag, payload))
}

#[derive(Debug)]
struct OutFrame {
    tag: u8,
    payload: Vec<u8>,
}

pub(crate) async fn write_binary_frame<W: AsyncWrite + Unpin>(send: &mut W, tag: u8, payload: &[u8]) -> Result<(), String> {
    let total = 1usize.checked_add(payload.len()).ok_or("frame overflow")?;
    if total > 64 * 1024 {
        return Err("outbound audio frame too large".into());
    }
    send.write_all(&(total as u32).to_be_bytes())
        .await
        .map_err(|e| e.to_string())?;
    send.write_all(&[tag]).await.map_err(|e| e.to_string())?;
    send.write_all(payload).await.map_err(|e| e.to_string())?;
    Ok(())
}

async fn read_binary_frame<R: AsyncRead + Unpin>(recv: &mut R) -> Result<Option<Vec<u8>>, String> {
    let mut len_buf = [0u8; 4];
    match recv.read_exact(&mut len_buf).await {
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e.to_string()),
    }
    let len = u32::from_be_bytes(len_buf) as usize;
    if len == 0 || len > MAX_INBOUND_FRAME {
        return Err("inbound audio frame exceeds limit".into());
    }
    let mut buf = vec![0u8; len];
    recv.read_exact(&mut buf).await.map_err(|e| e.to_string())?;
    Ok(Some(buf))
}

pub(crate) fn redact_event(value: &mut serde_json::Value) {
    for key in ["text", "message"] {
        if let Some(serde_json::Value::String(text)) = value.get_mut(key) {
            *text = crate::remote_audio_codex::scrub_known_secrets(text);
        }
    }
}

fn send_event(tx: &mpsc::Sender<OutFrame>, mut value: serde_json::Value) {
    redact_event(&mut value);
    let payload = value.to_string().into_bytes();
    let _ = tx.try_send(OutFrame { tag: TAG_EVENT, payload });
}

/// Extracts complete sentences for streaming TTS while `call_say` is still generating.
fn completed_sentences(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut start = 0;
    let bytes = text.as_bytes();
    for (idx, ch) in text.char_indices() {
        if matches!(ch, '.' | '!' | '?' | '…') {
            let end = idx + ch.len_utf8();
            if end < bytes.len() && bytes[end].is_ascii_whitespace() {
                let s = text[start..end].trim();
                if !s.is_empty() {
                    out.push(s.to_string());
                }
                start = end;
            }
        }
    }
    out
}

/// Serves one authenticated full-duplex audio stream on an open iroh bidirectional stream.
pub async fn serve_stream<R, W>(
    core: Arc<Core>,
    peer: String,
    call_id: String,
    epoch: u64,
    mut greeting: Option<String>,
    mut recv: R,
    mut send: W,
) where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let stream_id = core.audio_stream_id(&call_id).unwrap_or(0);
    let stream_cancelled = Arc::new(AtomicBool::new(false));
    let mut initial_rx_buf: Vec<u8> = Vec::with_capacity(2048);
    let mut initial_muted = false;
    let mut resume = crate::remote_audio_codex::LiveResume::default();
    let mut fallback_notice: Option<String> = None;
    let mut voice_engine_override: Option<&'static str> = None;
    let mut voice_reason_override: Option<&'static str> = None;

    // Single unified voice decision & canonical 4-tier cascade (`ears::select_call_source`):
    // 1. CodexLive -> 2. CodexStt -> 3. PhoneEars -> 4. LocalWhisper.
    // A cold account probe can block on the Tauri runtime, including after a long call.
    let probe = core.clone();
    let decision_call = call_id.clone();
    let Ok(decision) = tokio::task::spawn_blocking(move || probe.bridge().call_voice_decision_for(&decision_call)).await else {
        core.release_call_audio_stream(&call_id, stream_id);
        return;
    };
    if decision.needs_consent {
        core.bridge().call_voice_notify_consent_needed();
    }

    #[cfg(feature = "voice")]
    let initial_source = ears::select_call_source(
        decision.effective == crate::remote_audio_codex::CALL_VOICE_CODEX,
        decision.effective == crate::remote_audio_codex::CALL_VOICE_CODEX_STT,
        true,
    );
    #[cfg(not(feature = "voice"))]
    let use_codex_live = decision.effective == crate::remote_audio_codex::CALL_VOICE_CODEX;
    #[cfg(feature = "voice")]
    let use_codex_live = initial_source == ears::CallSource::CodexLive;

    let external_stt_disabled = Arc::new(AtomicBool::new(
        decision.effective != crate::remote_audio_codex::CALL_VOICE_CODEX_STT,
    ));

    if decision.reason == "custom_endpoint"
        && decision.choice != crate::remote_audio_codex::CALL_VOICE_LOCAL
    {
        fallback_notice = Some(
            crate::remote_audio_codex::CodexFailureKind::CustomEndpoint
                .notice_pl()
                .into(),
        );
        external_stt_disabled.store(true, Ordering::Release);
    } else if use_codex_live {
        match crate::remote_audio_codex::serve_codex_stream(
            core.clone(),
            &peer,
            &call_id,
            epoch,
            stream_id,
            stream_cancelled.clone(),
            greeting.as_deref(),
            &mut resume,
            &mut recv,
            &mut send,
        )
        .await
        {
            crate::remote_audio_codex::CodexOutcome::Ended => {
                stream_cancelled.store(true, Ordering::Release);
                core.release_call_audio_stream(&call_id, stream_id);
                let _ = send.shutdown().await;
                return;
            }
            crate::remote_audio_codex::CodexOutcome::Fallback {
                kind,
                reason,
                greeting_spoken,
                rx_buf,
                muted,
            } => {
                // Only transition to Tier 2 (CodexStt) when OpenAI is still allowed and ready
                // (never on revoked consent, missing binary, auth failure, rate limit, or custom endpoint),
                // and announce the actual destination honestly.
                let can_try_codex_stt = matches!(
                    kind,
                    crate::remote_audio_codex::CodexFailureKind::ConnectionFailed
                        | crate::remote_audio_codex::CodexFailureKind::Disconnected
                ) && {
                    let probe = core.clone();
                    tokio::task::spawn_blocking(move || probe.bridge().call_audio_codex_stt_ready())
                        .await.unwrap_or(false) && core.bridge().call_voice_allows_openai_for(&call_id)
                };
                #[cfg(feature = "voice")]
                let next_source = ears::next_call_source_after_failure(
                    ears::CallSource::CodexLive,
                    can_try_codex_stt,
                    true,
                );
                #[cfg(feature = "voice")]
                let using_codex_stt = next_source == Some(ears::CallSource::CodexStt);
                #[cfg(not(feature = "voice"))]
                let using_codex_stt = false;

                external_stt_disabled.store(!using_codex_stt, Ordering::Release);
                if greeting_spoken {
                    greeting = None;
                }
                let reverb_ready = using_codex_stt || core.bridge().call_audio_local_ready();
                let notice = if using_codex_stt {
                    "Rozmowa na żywo ChatGPT niedostępna — przechodzę na rozpoznawanie przez Codexa i głos Reverb."
                        .to_string()
                } else {
                    reason
                };
                if !reverb_ready {
                    let _ = write_binary_frame(
                        &mut send,
                        TAG_EVENT,
                        json!({ "kind": "error", "message": notice, "fatal": false })
                            .to_string()
                            .as_bytes(),
                    )
                    .await;
                    let _ = write_binary_frame(
                        &mut send,
                        TAG_EVENT,
                        json!({ "kind": "fallback", "reason": "reverb_unavailable" })
                            .to_string()
                            .as_bytes(),
                    )
                    .await;
                    stream_cancelled.store(true, Ordering::Release);
                    core.release_call_audio_stream(&call_id, stream_id);
                    let _ = send.shutdown().await;
                    return;
                }
                fallback_notice = Some(notice);
                voice_engine_override = Some(if using_codex_stt {
                    crate::remote_audio_codex::CALL_VOICE_CODEX_STT
                } else {
                    crate::remote_audio_codex::CALL_VOICE_LOCAL
                });
                voice_reason_override = Some(if using_codex_stt {
                    "codex_stt_fallback"
                } else {
                    match kind {
                        crate::remote_audio_codex::CodexFailureKind::RateLimited => "rate_limited",
                        crate::remote_audio_codex::CodexFailureKind::NotLoggedIn => "not_chatgpt_plan",
                        crate::remote_audio_codex::CodexFailureKind::MissingBinary => "codex_missing",
                        crate::remote_audio_codex::CodexFailureKind::CustomEndpoint => "custom_endpoint",
                        crate::remote_audio_codex::CodexFailureKind::RevokedOrLocal => "consent_denied",
                        crate::remote_audio_codex::CodexFailureKind::Disconnected => "disconnected",
                        crate::remote_audio_codex::CodexFailureKind::ConnectionFailed => "connection_failed",
                    }
                });
                initial_rx_buf = rx_buf;
                initial_muted = muted;
            }
        }
    }

    let (out_tx, mut out_rx) = mpsc::channel::<OutFrame>(256);
    let opening = match (fallback_notice, greeting.filter(|g| !g.trim().is_empty())) {
        (Some(notice), Some(greet)) => {
            send_event(&out_tx, json!({ "kind": "reply", "text": notice, "final": true }));
            Some(format!("{notice} {greet}"))
        }
        (Some(notice), None) => {
            send_event(&out_tx, json!({ "kind": "reply", "text": notice, "final": true }));
            Some(notice)
        }
        (None, Some(greet)) => Some(greet),
        (None, None) => None,
    };
    if opening.is_none() {
        send_event(&out_tx, json!({ "kind": "listening" }));
    }
    let reported_engine = voice_engine_override.unwrap_or(decision.effective.as_str());
    let reported_reason = voice_reason_override.unwrap_or(decision.reason.as_str());
    let reset_at = if reported_reason == "rate_limited" {
        core.bridge().call_codex_reset_at()
    } else {
        None
    };
    send_event(
        &out_tx,
        json!({
            "kind": "voice",
            "engine": reported_engine,
            "reason": reported_reason,
            "resetAt": reset_at,
        }),
    );

    #[cfg(feature = "voice")]
    let codex_stt_active = !external_stt_disabled.load(Ordering::Acquire);
    #[cfg(feature = "voice")]
    let ears = Arc::new(ears::Ears::new(out_tx.clone(), codex_stt_active));
    let talk = talk::Talk::new(
        core.clone(),
        peer.clone(),
        call_id.clone(),
        epoch,
        stream_id,
        stream_cancelled.clone(),
        external_stt_disabled.clone(),
        #[cfg(feature = "voice")]
        ears.clone(),
        out_tx.clone(),
    );
    talk.voice.resume_after(resume.generation.max(1));
    #[cfg(feature = "voice")]
    let sentences = talk.listen();
    let mut stt_cancel = Arc::new(AtomicBool::new(false));
    let mut policy_rx = core.bridge().call_voice_changed_rx();
    let started_at = Instant::now();

    let mut limiter = RateLimiter::new();
    let mut pcm_accum: Vec<f32> = Vec::with_capacity(2048);
    let mut muted = initial_muted;
    let mut last_rx = Instant::now();
    let mut rx_buf = Vec::with_capacity(2048);
    let mut recv = initial_rx_buf.as_slice().chain(recv);
    let mut tmp = [0u8; 2048];
    let mut tick = tokio::time::interval(Duration::from_secs(1));
    #[cfg(feature = "voice")]
    let mut vad = crate::voice::vad::Vad::for_call(SAMPLE_RATE);
    #[cfg(feature = "voice")]
    let mut ear = cut_in::CutIn::new();
    // The sentence now being said began while Desk talked, and was so much like Desk.
    #[cfg(feature = "voice")]
    let mut over_desk: Option<f32> = None;
    #[cfg(feature = "voice")]
    let mut cut_in_quiet_ms: Option<u32> = None;

    #[cfg(feature = "voice")]
    let mut recovered = Vec::new();
    #[cfg(feature = "voice")]
    if !resume.speech.is_empty() {
        // Feed already validated samples straight to VAD without charging the phone twice.
        let mut blocks = resume.speech.make_contiguous().chunks_exact(crate::voice::vad::N);
        for block in &mut blocks {
            if let (_, Some(audio)) = vad.push(block.try_into().unwrap()) {
                talk.voice.recognizing();
                recovered.push(audio);
            }
        }
        pcm_accum.extend_from_slice(blocks.remainder());
        talk.voice.hear(vad.hearing());
        resume.speech.clear();
    }

    // Speak the fallback notice / incoming call greeting via Reverb-TTS right away if present.
    if let Some(pending) = resume.pending {
        talk.resume(pending, opening);
    } else if let Some(greet) = opening {
        let talk = talk.clone();
        tokio::task::spawn_blocking(move || talk.greet(&greet));
    }

    // Register the existing turn before the first recovered addition can reach the agent.
    #[cfg(feature = "voice")]
    for audio in recovered {
        if sentences.try_send(talk::Sentence {
            audio, over_desk: None, cut_in_quiet_ms: None, stt_cancel: stt_cancel.clone(), heard: None, ended_at: Instant::now(),
        }).is_err() {
            talk.voice.recognized();
            talk.cannot_hear();
        }
    }

    'outer: loop {
        if started_at.elapsed() >= MAX_STREAM_DURATION
            || last_rx.elapsed() >= IDLE_TIMEOUT
            || stream_cancelled.load(Ordering::Acquire)
            || !core.audio_stream_allowed_for(&peer, &call_id, epoch, stream_id)
        {
            break;
        }
        tokio::select! {
            biased;
            _ = crate::remote_audio_codex::wait_policy_changed(&mut policy_rx) => {
                // Any consent/choice change aborts in-flight Codex STT and clears any half-spoken utterance.
                stt_cancel.store(true, Ordering::Release);
                stt_cancel = Arc::new(AtomicBool::new(false));
                pcm_accum.fill(0.0);
                pcm_accum.clear();
                #[cfg(feature = "voice")]
                {
                    ear.pause();
                    ears.forget();
                    vad = crate::voice::vad::Vad::for_call(SAMPLE_RATE);
                    over_desk = None;
                    cut_in_quiet_ms = None;
                    talk.voice.hear(false);
                }
                // Never re-enable a previous stream on a coalesced revoke/allow.
                external_stt_disabled.store(true, Ordering::Release);
                #[cfg(feature = "voice")]
                ears.hand_over_from_codex();
            }
            maybe_out = out_rx.recv() => {
                let Some(frame) = maybe_out else { break };
                if !matches!(
                    tokio::time::timeout(
                        Duration::from_secs(10),
                        write_binary_frame(&mut send, frame.tag, &frame.payload),
                    )
                    .await,
                    Ok(Ok(()))
                ) {
                    break;
                }
            }
            _ = tick.tick() => {
                // Re-checks stream duration, idle timeout, and authorization at top of loop.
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
                    let frame_len = u32::from_be_bytes([rx_buf[0], rx_buf[1], rx_buf[2], rx_buf[3]]) as usize;
                    if frame_len == 0 || frame_len > MAX_INBOUND_FRAME {
                        break 'outer;
                    }
                    if rx_buf.len() < 4 + frame_len {
                        break;
                    }
                    let raw: Vec<u8> = rx_buf.drain(..4 + frame_len).skip(4).collect();
                    if !limiter.allow(Instant::now()) {
                        let _ = write_binary_frame(
                            &mut send,
                            TAG_EVENT,
                            json!({ "kind": "error", "message": "Zbyt wiele ramek dźwięku.", "fatal": true })
                                .to_string()
                                .as_bytes(),
                        ).await;
                        break 'outer;
                    }
                    let Ok((tag, payload)) = validate_inbound_frame(&raw) else {
                        break 'outer;
                    };
                    core.touch_call_public(&peer, &call_id, now());

                    match tag {
                        TAG_PING => {
                            let _ = out_tx.try_send(OutFrame { tag: TAG_PONG, payload: payload.to_vec() });
                        }
                        TAG_BARGE_IN => {
                            talk.quiet();
                            send_event(&out_tx, json!({ "kind": "barge_in" }));
                        }
                        TAG_MUTE => {
                            muted = payload[0] == 1;
                            if muted {
                                pcm_accum.clear();
                                #[cfg(feature = "voice")]
                                {
                                    ear.pause();
                                    vad = crate::voice::vad::Vad::for_call(SAMPLE_RATE);
                                    ears.forget();
                                    talk.voice.hear(false);
                                }
                            }
                        }
                        #[cfg(feature = "voice")]
                        TAG_WORDS => ears.told(payload),
                        TAG_AUDIO_UP => {
                            if muted {
                                continue;
                            }
                            #[cfg(feature = "voice")]
                            let frame_seq = u32::from_be_bytes([payload[0], payload[1], payload[2], payload[3]]);
                            let Ok(samples) = decode_adpcm_f32(&payload[4..]) else {
                                break 'outer;
                            };
                            pcm_accum.extend_from_slice(&samples);
                            #[cfg(feature = "voice")]
                            while pcm_accum.len() >= crate::voice::vad::N {
                                let mut block = [0.0f32; crate::voice::vad::N];
                                block.copy_from_slice(&pcm_accum[..crate::voice::vad::N]);
                                pcm_accum.drain(..crate::voice::vad::N);

                                if let Some(desk) = talk.heard_nobody() {
                                    ear.nobody(desk);
                                }
                                if let Some(found) = talk.voice.listen_over(&mut ear, &block) {
                                    if vad.hearing() {
                                        // A noise that lasted too long for Desk to wait: it listens for a new one.
                                        vad = crate::voice::vad::Vad::for_call(SAMPLE_RATE);
                                        ear.stays();
                                        ears.forget();
                                        talk.voice.hear(false);
                                    } else if let Some(found) = found {
                                        let detected = Instant::now();
                                        let kept = ear.take();
                                        ears.gap(kept.len());
                                        vad.begin(kept, cut_in::LOUD);
                                        let _ = ears.follow(vad.sentence(), false, pcm_accum.len(), frame_seq);
                                        over_desk = Some(found.alike);
                                        // Quiet at once. Whether the answer ends here, its words decide.
                                        talk.voice.hear(true);
                                        let quiet_ms = found.lead_ms.saturating_add(
                                            detected.elapsed().as_millis().min(u32::MAX as u128) as u32,
                                        );
                                        cut_in_quiet_ms = Some(quiet_ms);
                                        eprintln!("call: someone talks while Desk does ({found}, quiet {quiet_ms} ms)");
                                    } else {
                                        ears.gap(0);
                                    }
                                    continue;
                                }
                                ear.quiet(&block);
                                let rest = ear.rest();
                                if !rest.is_empty() {
                                    ears.gap(rest.len());
                                    for block in rest {
                                        let _ = vad.push(block);
                                    }
                                }
                                let (_lvl, finished) = vad.push(block);
                                let heard = ears.follow(vad.sentence(), finished.is_some(), pcm_accum.len(), frame_seq);
                                if let Some(audio) = finished {
                                    talk.voice.recognizing();
                                    if sentences
                                        .try_send(talk::Sentence {
                                            audio,
                                            over_desk,
                                            cut_in_quiet_ms: cut_in_quiet_ms.take(),
                                            stt_cancel: stt_cancel.clone(),
                                            heard,
                                            ended_at: Instant::now(),
                                        })
                                        .is_err()
                                    {
                                        ears.discard(heard);
                                        talk.voice.recognized();
                                        talk.cannot_hear();
                                    }
                                }
                                if !vad.hearing() {
                                    over_desk = None;
                                    cut_in_quiet_ms = None;
                                }
                                talk.voice.hear(vad.hearing());
                            }
                            #[cfg(not(feature = "voice"))]
                            {
                                pcm_accum.clear();
                            }
                        }
                        _ => break 'outer,
                    }
                }
            }
        }
    }

    // Immediate cleanup: cancel in-flight STT/TTS for THIS call only, mark stream ended, zero buffers.
    stream_cancelled.store(true, Ordering::Release);
    stt_cancel.store(true, Ordering::Release);
    out_rx.close();
    talk.voice.cut();
    core.bridge().call_audio_cancel_tts(&call_id);
    core.release_call_audio_stream(&call_id, stream_id);
    pcm_accum.fill(0.0);
    pcm_accum.clear();
    let _ = send.shutdown().await;
}

/// Serves an authenticated encrypted dictation audio stream from a paired phone through TinyASR.
/// Audio stays in RAM only; live `interim` and `final` JSON events stream back over the same QUIC channel.
pub async fn serve_dictation_stream<R, W>(
    core: Arc<Core>,
    peer: String,
    stream_key: String,
    epoch: u64,
    stream_id: u64,
    mut recv: R,
    mut send: W,
) where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let (out_tx, mut out_rx) = mpsc::channel::<OutFrame>(128);
    let cancelled = Arc::new(AtomicBool::new(false));
    send_event(&out_tx, json!({ "kind": "listening" }));

    #[cfg(feature = "voice")]
    let utterance_gen = Arc::new(std::sync::atomic::AtomicU64::new(0));
    #[cfg(feature = "voice")]
    let partial_inflight = Arc::new(AtomicBool::new(false));
    #[cfg(feature = "voice")]
    let (final_tx, mut final_rx) = mpsc::channel::<(Vec<f32>, bool)>(8);
    #[cfg(feature = "voice")]
    let final_task = {
        let worker_core = core.clone();
        let worker_out = out_tx.clone();
        let worker_cancelled = cancelled.clone();
        tokio::spawn(async move {
            while let Some((audio, ack_empty)) = final_rx.recv().await {
                if worker_cancelled.load(Ordering::Acquire) {
                    break;
                }
                let c = worker_core.clone();
                let text = tokio::task::spawn_blocking(move || c.bridge().call_audio_transcribe(audio))
                    .await
                    .ok()
                    .and_then(Result::ok)
                    .unwrap_or_default();
                if worker_cancelled.load(Ordering::Acquire) {
                    break;
                }
                let trimmed = text.trim();
                if !trimmed.is_empty() && !crate::voice::stt::silence(trimmed) {
                    send_event(&worker_out, json!({ "kind": "final", "text": trimmed }));
                } else if ack_empty {
                    send_event(&worker_out, json!({ "kind": "final", "text": "" }));
                }
            }
        })
    };

    let started_at = Instant::now();
    let mut limiter = RateLimiter::new();
    let mut pcm_accum: Vec<f32> = Vec::with_capacity(2048);
    let mut muted = false;
    let mut last_rx = Instant::now();
    let mut rx_buf = Vec::with_capacity(2048);
    let mut tmp = [0u8; 2048];
    let mut tick = tokio::time::interval(Duration::from_secs(1));
    #[cfg(feature = "voice")]
    let mut vad = crate::voice::vad::Vad::for_call(SAMPLE_RATE);

    'outer: loop {
        if started_at.elapsed() >= MAX_STREAM_DURATION
            || last_rx.elapsed() >= IDLE_TIMEOUT
            || cancelled.load(Ordering::Acquire)
            || !core.dictation_stream_allowed(&peer, &stream_key, epoch, stream_id)
        {
            break;
        }
        tokio::select! {
            biased;
            maybe_out = out_rx.recv() => {
                let Some(frame) = maybe_out else { break };
                if !matches!(
                    tokio::time::timeout(
                        Duration::from_secs(10),
                        write_binary_frame(&mut send, frame.tag, &frame.payload),
                    )
                    .await,
                    Ok(Ok(()))
                ) {
                    break;
                }
            }
            _ = tick.tick() => {}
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
                    let frame_len = u32::from_be_bytes([rx_buf[0], rx_buf[1], rx_buf[2], rx_buf[3]]) as usize;
                    if frame_len == 0 || frame_len > MAX_INBOUND_FRAME {
                        break 'outer;
                    }
                    if rx_buf.len() < 4 + frame_len {
                        break;
                    }
                    let raw: Vec<u8> = rx_buf.drain(..4 + frame_len).skip(4).collect();
                    if !limiter.allow(Instant::now()) {
                        let _ = write_binary_frame(
                            &mut send,
                            TAG_EVENT,
                            json!({ "kind": "error", "message": "Zbyt wiele ramek dźwięku.", "fatal": true })
                                .to_string()
                                .as_bytes(),
                        )
                        .await;
                        break 'outer;
                    }
                    let Ok((tag, payload)) = validate_inbound_frame(&raw) else {
                        break 'outer;
                    };

                    match tag {
                        TAG_PING => {
                            let _ = out_tx.try_send(OutFrame { tag: TAG_PONG, payload: payload.to_vec() });
                        }
                        TAG_MUTE => {
                            muted = payload[0] == 1;
                            if muted {
                                pcm_accum.clear();
                                #[cfg(feature = "voice")]
                                {
                                    utterance_gen.fetch_add(1, Ordering::AcqRel);
                                    vad = crate::voice::vad::Vad::for_call(SAMPLE_RATE);
                                }
                            }
                        }
                        TAG_BARGE_IN => {
                            // Phone tapped Stop: flush any in-progress utterance immediately before closing.
                            #[cfg(feature = "voice")]
                            {
                                utterance_gen.fetch_add(1, Ordering::AcqRel);
                                if let Some(audio) = vad.finish() {
                                    if final_tx.try_send((audio, true)).is_err() {
                                        send_event(&out_tx, json!({ "kind": "final", "text": "" }));
                                    }
                                } else {
                                    send_event(&out_tx, json!({ "kind": "final", "text": "" }));
                                }
                            }
                            #[cfg(not(feature = "voice"))]
                            {
                                send_event(&out_tx, json!({ "kind": "final", "text": "" }));
                            }
                        }
                        TAG_WORDS => {}
                        TAG_AUDIO_UP => {
                            if muted {
                                continue;
                            }
                            let Ok(samples) = decode_adpcm_f32(&payload[4..]) else {
                                break 'outer;
                            };
                            pcm_accum.extend_from_slice(&samples);
                            #[cfg(feature = "voice")]
                            while pcm_accum.len() >= crate::voice::vad::N {
                                let mut block = [0.0f32; crate::voice::vad::N];
                                block.copy_from_slice(&pcm_accum[..crate::voice::vad::N]);
                                pcm_accum.drain(..crate::voice::vad::N);
                                let (_lvl, finished) = vad.push(block);
                                if let Some(audio) = finished {
                                    utterance_gen.fetch_add(1, Ordering::AcqRel);
                                    let _ = final_tx.try_send((audio, false));
                                } else if let Some(snapshot) = vad.partial_fast()
                                    && !partial_inflight.swap(true, Ordering::AcqRel)
                                {
                                    let generation = utterance_gen.load(Ordering::Acquire);
                                    let samples = snapshot.to_vec();
                                    let c = core.clone();
                                    let tx = out_tx.clone();
                                    let inflight = partial_inflight.clone();
                                    let ugen = utterance_gen.clone();
                                    let stop_flag = cancelled.clone();
                                    tokio::spawn(async move {
                                        let text = tokio::task::spawn_blocking(move || {
                                            c.bridge().dictation_audio_partial(samples)
                                        })
                                        .await
                                        .ok()
                                        .and_then(Result::ok)
                                        .unwrap_or_default();
                                        inflight.store(false, Ordering::Release);
                                        if stop_flag.load(Ordering::Acquire)
                                            || ugen.load(Ordering::Acquire) != generation
                                        {
                                            return;
                                        }
                                        let trimmed = text.trim();
                                        if !trimmed.is_empty() && !crate::voice::stt::silence(trimmed) {
                                            send_event(&tx, json!({ "kind": "interim", "text": trimmed }));
                                        }
                                    });
                                }
                            }
                            #[cfg(not(feature = "voice"))]
                            {
                                pcm_accum.clear();
                            }
                        }
                        _ => break 'outer,
                    }
                }
            }
        }
    }

    cancelled.store(true, Ordering::Release);
    #[cfg(feature = "voice")]
    {
        drop(final_tx);
        final_task.abort();
    }
    out_rx.close();
    core.release_call_audio_stream(&stream_key, stream_id);
    pcm_accum.fill(0.0);
    pcm_accum.clear();
    let _ = send.shutdown().await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Mutex, atomic::{AtomicBool, AtomicU32, Ordering}};

    #[test]
    fn adpcm_roundtrip_preserves_speech_sine_and_compresses_4x() {
        // 20 ms 440 Hz tone at 16 kHz = 320 samples (640 B raw PCM -> 164 B ADPCM).
        let pcm: Vec<i16> = (0..FRAME_SAMPLES)
            .map(|i| ((i as f32 * 2.0 * std::f32::consts::PI * 440.0 / SAMPLE_RATE as f32).sin() * 14000.0) as i16)
            .collect();
        let encoded = encode_adpcm(&pcm, &mut 0);
        assert_eq!(encoded.len(), 164, "320 samples must encode into 164 bytes (65.6 kbps)");
        let decoded = decode_adpcm_f32(&encoded).unwrap();
        assert_eq!(decoded.len(), FRAME_SAMPLES);
        let mse: f32 = pcm
            .iter()
            .zip(decoded.iter())
            .map(|(&orig, &dec)| {
                let e = (orig as f32 / 32768.0) - dec;
                e * e
            })
            .sum::<f32>()
            / FRAME_SAMPLES as f32;
        assert!(mse < 0.002, "ADPCM reconstruction error too high: {mse}");
    }

    #[test]
    fn a_frame_of_a_running_voice_does_not_start_with_a_click() {
        let voice: Vec<i16> = (0..FRAME_SAMPLES * 50)
            .map(|i| {
                let t = i as f32 / SAMPLE_RATE as f32 * std::f32::consts::TAU;
                ((t * 210.0).sin() * 9000.0 + (t * 930.0).sin() * 6000.0) as i16
            })
            .collect();
        let start_error = |carry: bool| -> f32 {
            let mut step = 0;
            voice
                .chunks(FRAME_SAMPLES)
                .skip(1)
                .map(|frame| {
                    if !carry { step = 0; }
                    let heard = decode_adpcm_f32(&encode_adpcm(frame, &mut step)).unwrap();
                    frame.iter().zip(heard).take(32).map(|(&a, b)| (f32::from(a) / 32768.0 - b).powi(2)).sum::<f32>()
                })
                .sum()
        };
        assert!(start_error(true) * 10.0 < start_error(false), "{} {}", start_error(true), start_error(false));
    }

    #[test]
    fn untrusted_frame_and_adpcm_validation_rejects_bad_data() {
        assert!(validate_inbound_frame(&[]).is_err());
        assert!(validate_inbound_frame(&vec![TAG_AUDIO_UP; MAX_INBOUND_FRAME + 1]).is_err());
        assert!(validate_inbound_frame(&[0xff, 1, 2, 3]).is_err());
        assert!(validate_inbound_frame(&[TAG_BARGE_IN, 0]).is_err());
        assert!(validate_inbound_frame(&[TAG_MUTE, 2]).is_err());
        assert!(validate_inbound_frame(&[TAG_PING, 1, 2]).is_err());
        assert!(validate_inbound_frame(&[TAG_AUDIO_UP, 0, 0, 0, 1]).is_err()); // too short
        assert!(decode_adpcm_f32(&[0, 0, 89, 0]).is_err()); // invalid step_index > 88
        assert!(decode_adpcm_f32(&[0, 0, 0, 2]).is_err()); // invalid odd_flag > 1
        assert!(decode_adpcm_f32(&[0, 0, 0, 1]).is_err()); // odd_flag with 0 nibble bytes
        assert!(decode_adpcm_f32(&vec![0; MAX_ADPCM_PAYLOAD_BYTES + 1]).is_err());
    }

    #[test]
    fn rate_limiter_allows_normal_50fps_and_rejects_flood() {
        let mut rl = RateLimiter::new();
        let start = Instant::now();
        // Normal 50 fps for 3 seconds (150 frames) always passes.
        for i in 0..150u64 {
            assert!(rl.allow(start + Duration::from_millis(i * 20)));
        }
        // Instant flood past burst is rejected.
        let flood_at = start + Duration::from_secs(5);
        let mut allowed = 0;
        for _ in 0..200 {
            if rl.allow(flood_at) {
                allowed += 1;
            }
        }
        assert!(allowed <= MAX_FRAMES_BURST as usize + 1 && allowed > 0);
    }

    struct FakeAudioBridge {
        locked: AtomicBool,
        reverb_ready: AtomicBool,
        cancelled: AtomicBool,
        greeting: Mutex<Option<String>>,
    }

    impl crate::remote::Bridge for FakeAudioBridge {
        fn sessions(&self) -> Vec<crate::remote::RemoteSession> { vec![] }
        fn read_lines(&self, _: &str, _: u32) -> Result<String, String> { Ok(String::new()) }
        fn send_text(&self, _: &str, _: &str) -> Result<(), String> { Ok(()) }
        fn permissions(&self) -> Vec<crate::remote::PermissionRequest> { vec![] }
        fn answer_permission(&self, _: &str, _: bool) -> Result<(), String> { Ok(()) }
        fn locked(&self) -> bool { self.locked.load(Ordering::Acquire) }
        fn call_capabilities(&self) -> Vec<String> {
            if self.reverb_ready.load(Ordering::Acquire) {
                vec!["progress".into(), "audio".into(), "reverb".into()]
            } else {
                vec!["progress".into()]
            }
        }
        fn call_start(&self, _: Option<&str>, _: Option<&str>) -> Result<crate::remote::StartedCall, String> {
            Ok(crate::remote::StartedCall {
                call_id: "call-audio-1".into(),
                project: None,
                greeting: self.greeting.lock().unwrap().clone(),
            })
        }
        fn call_say(&self, _: &str, text: &str) -> Result<String, String> {
            Ok(format!("Odpowiedź na: {text}"))
        }
        fn call_progress(&self, _: &str) -> Result<crate::remote::CallProgress, String> {
            Ok(crate::remote::CallProgress::default())
        }
        fn call_voice_decision(&self) -> crate::remote_audio_codex::CallVoiceStatus {
            // AppBridge runs a synchronous probe on a cache miss.
            tauri::async_runtime::block_on(async {
                crate::remote_audio_codex::decide_call_voice("local", "", &Default::default())
            })
        }
        fn call_audio_ready(&self) -> Option<&'static str> {
            self.reverb_ready.load(Ordering::Acquire).then_some("reverb")
        }
        fn call_audio_greeting(&self, _: &str) -> Option<String> {
            self.greeting.lock().unwrap().take()
        }
        fn call_audio_transcribe(&self, samples: Vec<f32>) -> Result<String, String> {
            assert!(!samples.is_empty());
            Ok("Sprawdź status.".into())
        }
        fn call_audio_synthesize(
            &self,
            _call_id: &str,
            _text: &str,
            alive: &(dyn Fn() -> bool + Sync),
            on_pcm: &mut dyn FnMut(&[f32]) -> Result<(), String>,
        ) -> Result<(), String> {
            if !alive() {
                return Ok(());
            }
            // Synthesize 60 ms (3 ADPCM frames) of clean 440 Hz tone.
            let tone: Vec<f32> = (0..(FRAME_SAMPLES * 3))
                .map(|i| (i as f32 * 2.0 * std::f32::consts::PI * 440.0 / SAMPLE_RATE as f32).sin() * 0.4)
                .collect();
            on_pcm(&tone)
        }
        fn call_audio_cancel_tts(&self, _call_id: &str) {
            self.cancelled.store(true, Ordering::Release);
        }
    }

    #[tokio::test]
    async fn call_audio_auth_validation_and_full_duplex_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = crate::remote::DeviceStore::load(&dir.path().join("devices.json"));
        store.add("Phone", "phone-1", 100).unwrap();
        store.set_terminal_access("phone-1", true).unwrap();
        let bridge = Arc::new(FakeAudioBridge {
            locked: AtomicBool::new(false),
            reverb_ready: AtomicBool::new(true),
            cancelled: AtomicBool::new(false),
            greeting: Mutex::new(Some("Siema, tu bot lokalny.".into())),
        });
        let core = Core::new(store, bridge.clone(), Box::new(|_| {}));

        // 1) Audio before starting a call is refused (`no_call`).
        assert!(core.authorize_call_audio("phone-1", "call-audio-1", CODEC_ADPCM, SAMPLE_RATE, 110).is_err());

        // 2) Start call; capabilities include `audio` + `reverb`.
        let crate::remote::Response::CallStarted { call_id, can, .. } = core.handle(
            "phone-1",
            crate::remote::Request::CallStart { project: None, incoming_id: None },
            110,
        ) else {
            panic!("expected CallStarted");
        };
        assert_eq!(can, vec!["progress", "audio", "reverb"]);

        // 3) Bad codec / wrong peer / locked Desk are refused.
        assert!(core.authorize_call_audio("other", &call_id, CODEC_ADPCM, SAMPLE_RATE, 111).is_err());
        assert!(core.authorize_call_audio("phone-1", &call_id, "pcm", SAMPLE_RATE, 111).is_err());
        assert!(core.authorize_call_audio("phone-1", &call_id, CODEC_ADPCM, 48_000, 111).is_err());
        bridge.locked.store(true, Ordering::Release);
        assert!(core.authorize_call_audio("phone-1", &call_id, CODEC_ADPCM, SAMPLE_RATE, 111).is_err());
        bridge.locked.store(false, Ordering::Release);

        // 4) Authorized stream delivers greeting via Reverb ADPCM, handles PING->PONG, speech->STT->reply->Reverb ADPCM, and BARGE_IN.
        let (epoch, voice, greeting) = core
            .authorize_call_audio("phone-1", &call_id, CODEC_ADPCM, SAMPLE_RATE, 112)
            .expect("authorized");
        assert_eq!(voice, "reverb");
        assert_eq!(greeting.as_deref(), Some("Siema, tu bot lokalny."));
        // Duplicate concurrent audio stream for the same call is rejected (`busy`).
        assert!(core.authorize_call_audio("phone-1", &call_id, CODEC_ADPCM, SAMPLE_RATE, 112).is_err());

        let (mut client_io, server_io) = tokio::io::duplex(64 * 1024);
        let (server_r, server_w) = tokio::io::split(server_io);
        let srv_core = core.clone();
        let srv_cid = call_id.clone();
        let srv = tokio::spawn(async move {
            serve_stream(srv_core, "phone-1".into(), srv_cid.clone(), epoch, greeting, server_r, server_w).await;
            core.release_call_audio(&srv_cid);
        });

        // Read greeting audio frames until SPEECH_END.
        let mut greeting_audio_frames = 0usize;
        loop {
            let raw = read_binary_frame(&mut client_io).await.unwrap().expect("frame");
            match raw[0] {
                TAG_AUDIO_DOWN => {
                    greeting_audio_frames += 1;
                    let decoded = decode_adpcm_f32(&raw[9..]).unwrap();
                    assert_eq!(decoded.len(), FRAME_SAMPLES);
                }
                TAG_SPEECH_END => break,
                TAG_EVENT => {}
                other => panic!("unexpected tag {other}"),
            }
        }
        assert_eq!(greeting_audio_frames, 3);
        // The phone plays the greeting to its end before Desk listens.
        loop {
            let raw = read_binary_frame(&mut client_io).await.unwrap().expect("frame");
            if raw[0] == TAG_EVENT && serde_json::from_slice::<serde_json::Value>(&raw[1..]).unwrap()["kind"] == "listening" {
                break;
            }
        }

        // PING -> PONG roundtrip.
        let ts = 123456789u64.to_be_bytes();
        write_binary_frame(&mut client_io, TAG_PING, &ts).await.unwrap();
        let mut got_pong = false;
        for _ in 0..4 {
            let raw = read_binary_frame(&mut client_io).await.unwrap().expect("frame");
            if raw[0] == TAG_PONG {
                assert_eq!(&raw[1..], &ts);
                got_pong = true;
                break;
            }
        }
        assert!(got_pong);

        // Feed 0.5 s speech (loud 440 Hz) + 1.1 s silence so VAD fires -> STT -> call_say -> Reverb ADPCM back!
        let speech_pcm: Vec<i16> = (0..FRAME_SAMPLES)
            .map(|i| ((i as f32 * 2.0 * std::f32::consts::PI * 440.0 / SAMPLE_RATE as f32).sin() * 14000.0) as i16)
            .collect();
        let speech_adpcm = encode_adpcm(&speech_pcm, &mut 0);
        let silence_adpcm = encode_adpcm(&vec![0i16; FRAME_SAMPLES], &mut 0);
        let mut seq = 0u32;
        for _ in 0..25 {
            let mut p = Vec::with_capacity(4 + speech_adpcm.len());
            p.extend_from_slice(&seq.to_be_bytes());
            p.extend_from_slice(&speech_adpcm);
            write_binary_frame(&mut client_io, TAG_AUDIO_UP, &p).await.unwrap();
            seq += 1;
        }
        for _ in 0..55 {
            let mut p = Vec::with_capacity(4 + silence_adpcm.len());
            p.extend_from_slice(&seq.to_be_bytes());
            p.extend_from_slice(&silence_adpcm);
            write_binary_frame(&mut client_io, TAG_AUDIO_UP, &p).await.unwrap();
            seq += 1;
        }

        let mut got_final = false;
        let mut got_reply = false;
        let mut reply_audio_frames = 0usize;
        loop {
            let raw = tokio::time::timeout(Duration::from_secs(5), read_binary_frame(&mut client_io))
                .await
                .expect("reply within 5s")
                .unwrap()
                .expect("frame");
            match raw[0] {
                TAG_EVENT => {
                    let ev: serde_json::Value = serde_json::from_slice(&raw[1..]).unwrap();
                    if ev["kind"] == "final" && ev["text"] == "Sprawdź status." {
                        got_final = true;
                    }
                    if ev["kind"] == "reply" && ev["final"] == true && ev["text"] == "Odpowiedź na: Sprawdź status." {
                        got_reply = true;
                    }
                }
                TAG_AUDIO_DOWN => reply_audio_frames += 1,
                TAG_SPEECH_END => break,
                _ => {}
            }
        }
        assert!(got_final && got_reply && reply_audio_frames == 3);

        // Explicit BARGE_IN cancels TTS on desktop.
        write_binary_frame(&mut client_io, TAG_BARGE_IN, &[]).await.unwrap();
        drop(client_io);
        srv.await.unwrap();
        assert!(bridge.cancelled.load(Ordering::Acquire));
    }

    #[tokio::test]
    async fn continuous_audio_answers_exact_bot_and_session_call_without_switching_agent() {
        struct RoutingBridge {
            seen_calls: Mutex<Vec<(String, String)>>,
        }
        impl crate::remote::Bridge for RoutingBridge {
            fn sessions(&self) -> Vec<crate::remote::RemoteSession> { vec![] }
            fn read_lines(&self, _: &str, _: u32) -> Result<String, String> { Ok(String::new()) }
            fn send_text(&self, _: &str, _: &str) -> Result<(), String> { Ok(()) }
            fn permissions(&self) -> Vec<crate::remote::PermissionRequest> { vec![] }
            fn answer_permission(&self, _: &str, _: bool) -> Result<(), String> { Ok(()) }
            fn call_capabilities(&self) -> Vec<String> { vec!["progress".into(), "audio".into(), "reverb".into()] }
            fn call_start(&self, _: Option<&str>, incoming: Option<&str>) -> Result<crate::remote::StartedCall, String> {
                let id = incoming.expect("incoming call id").to_string();
                Ok(crate::remote::StartedCall { call_id: id, project: None, greeting: None })
            }
            fn call_say(&self, call_id: &str, text: &str) -> Result<String, String> {
                self.seen_calls.lock().unwrap().push((call_id.to_string(), text.to_string()));
                Ok(format!("[{call_id}] {text}"))
            }
            fn call_progress(&self, _: &str) -> Result<crate::remote::CallProgress, String> {
                Ok(crate::remote::CallProgress::default())
            }
            fn call_audio_ready(&self) -> Option<&'static str> { Some("reverb") }
            fn call_audio_transcribe(&self, _: Vec<f32>) -> Result<String, String> {
                Ok("Jaki status?".into())
            }
            fn call_audio_synthesize(
                &self,
                _call_id: &str,
                _text: &str,
                alive: &(dyn Fn() -> bool + Sync),
                on_pcm: &mut dyn FnMut(&[f32]) -> Result<(), String>,
            ) -> Result<(), String> {
                if !alive() { return Ok(()); }
                on_pcm(&vec![0.1f32; FRAME_SAMPLES])
            }
        }

        let dir = tempfile::tempdir().unwrap();
        let mut store = crate::remote::DeviceStore::load(&dir.path().join("devices.json"));
        store.add("Phone", "phone-1", 100).unwrap();
        store.set_terminal_access("phone-1", true).unwrap();
        let bridge = Arc::new(RoutingBridge { seen_calls: Mutex::new(Vec::new()) });
        let core = Core::new(store, bridge.clone(), Box::new(|_| {}));

        let speech_pcm: Vec<i16> = (0..FRAME_SAMPLES)
            .map(|i| ((i as f32 * 2.0 * std::f32::consts::PI * 440.0 / SAMPLE_RATE as f32).sin() * 14000.0) as i16)
            .collect();
        let speech_adpcm = encode_adpcm(&speech_pcm, &mut 0);
        let silence_adpcm = encode_adpcm(&vec![0i16; FRAME_SAMPLES], &mut 0);

        for incoming in ["bot-call-claude-opus", "session-call-codex-1"] {
            let crate::remote::Response::CallStarted { call_id, .. } = core.handle(
                "phone-1",
                crate::remote::Request::CallStart { project: None, incoming_id: Some(incoming.into()) },
                110,
            ) else {
                panic!("expected CallStarted");
            };
            assert_eq!(call_id, incoming);
            let (epoch, voice, greeting) = core
                .authorize_call_audio("phone-1", &call_id, CODEC_ADPCM, SAMPLE_RATE, 111)
                .unwrap();
            assert_eq!(voice, "reverb");

            let (mut client_io, server_io) = tokio::io::duplex(64 * 1024);
            let (server_r, server_w) = tokio::io::split(server_io);
            let srv_core = core.clone();
            let srv_cid = call_id.clone();
            let srv = tokio::spawn(async move {
                serve_stream(srv_core.clone(), "phone-1".into(), srv_cid.clone(), epoch, greeting, server_r, server_w).await;
                srv_core.release_call_audio(&srv_cid);
            });

            // Drain initial listening event, send one spoken turn + silence, verify exact call_id answered.
            let _ = read_binary_frame(&mut client_io).await.unwrap().unwrap();
            let mut seq = 0u32;
            for _ in 0..25 {
                let mut p = Vec::with_capacity(4 + speech_adpcm.len());
                p.extend_from_slice(&seq.to_be_bytes());
                p.extend_from_slice(&speech_adpcm);
                write_binary_frame(&mut client_io, TAG_AUDIO_UP, &p).await.unwrap();
                seq += 1;
            }
            for _ in 0..55 {
                let mut p = Vec::with_capacity(4 + silence_adpcm.len());
                p.extend_from_slice(&seq.to_be_bytes());
                p.extend_from_slice(&silence_adpcm);
                write_binary_frame(&mut client_io, TAG_AUDIO_UP, &p).await.unwrap();
                seq += 1;
            }
            let mut got_exact_reply = false;
            loop {
                let raw = tokio::time::timeout(Duration::from_secs(5), read_binary_frame(&mut client_io))
                    .await
                    .unwrap()
                    .unwrap()
                    .unwrap();
                if raw[0] == TAG_EVENT {
                    let ev: serde_json::Value = serde_json::from_slice(&raw[1..]).unwrap();
                    if ev["kind"] == "reply" && ev["final"] == true {
                        assert_eq!(ev["text"], format!("[{incoming}] Jaki status?"));
                        got_exact_reply = true;
                    }
                } else if raw[0] == TAG_SPEECH_END {
                    break;
                }
            }
            assert!(got_exact_reply);
            drop(client_io);
            srv.await.unwrap();
        }
        assert_eq!(
            *bridge.seen_calls.lock().unwrap(),
            vec![
                ("bot-call-claude-opus".into(), "Jaki status?".into()),
                ("session-call-codex-1".into(), "Jaki status?".into()),
            ]
        );
    }

    #[tokio::test]
    async fn no_audio_reaches_codex_without_consent_or_when_local_and_missing_codex_falls_back() {
        struct FallbackBridge {
            engine: &'static str,
            consent: &'static str,
            local_ready: bool,
            codex_probed: AtomicBool,
            consent_notified: AtomicBool,
            spoken: Mutex<Vec<String>>,
        }
        impl crate::remote::Bridge for FallbackBridge {
            fn sessions(&self) -> Vec<crate::remote::RemoteSession> { vec![] }
            fn read_lines(&self, _: &str, _: u32) -> Result<String, String> { Ok(String::new()) }
            fn send_text(&self, _: &str, _: &str) -> Result<(), String> { Ok(()) }
            fn permissions(&self) -> Vec<crate::remote::PermissionRequest> { vec![] }
            fn answer_permission(&self, _: &str, _: bool) -> Result<(), String> { Ok(()) }
            fn call_voice_engine(&self) -> &'static str { self.engine }
            fn call_voice_consent(&self) -> &'static str { self.consent }
            fn call_voice_notify_consent_needed(&self) {
                self.consent_notified.store(true, Ordering::SeqCst);
            }
            fn call_audio_local_ready(&self) -> bool { self.local_ready }
            fn call_codex_program(&self) -> Option<std::path::PathBuf> {
                self.codex_probed.store(true, Ordering::SeqCst);
                None
            }
            fn call_audio_ready(&self) -> Option<&'static str> {
                if self.call_voice_should_use_codex() {
                    Some(crate::remote_audio_codex::CALL_VOICE_CODEX)
                } else {
                    self.local_ready.then_some("reverb")
                }
            }
            fn call_start(&self, _: Option<&str>, _: Option<&str>) -> Result<crate::remote::StartedCall, String> {
                Ok(crate::remote::StartedCall { call_id: "call-fb".into(), project: None, greeting: None })
            }
            fn call_say(&self, _: &str, text: &str) -> Result<String, String> { Ok(text.into()) }
            fn call_progress(&self, _: &str) -> Result<crate::remote::CallProgress, String> {
                Ok(crate::remote::CallProgress::default())
            }
            fn call_audio_synthesize(
                &self,
                _call_id: &str,
                text: &str,
                _alive: &(dyn Fn() -> bool + Sync),
                on_pcm: &mut dyn FnMut(&[f32]) -> Result<(), String>,
            ) -> Result<(), String> {
                self.spoken.lock().unwrap().push(text.to_string());
                on_pcm(&vec![0.1f32; FRAME_SAMPLES])
            }
        }

        // Helper: sends 5 real ADPCM uplink frames and asserts Codex was never touched.
        async fn assert_no_audio_reaches_codex(
            engine: &'static str,
            consent: &'static str,
            expect_notify: bool,
        ) {
            let bridge = Arc::new(FallbackBridge {
                engine,
                consent,
                local_ready: true,
                codex_probed: AtomicBool::new(false),
                consent_notified: AtomicBool::new(false),
                spoken: Mutex::new(Vec::new()),
            });
            let dir = tempfile::tempdir().unwrap();
            let mut store = crate::remote::DeviceStore::load(&dir.path().join("d.json"));
            store.add("p", "phone-1", 100).unwrap();
            store.set_terminal_access("phone-1", true).unwrap();
            let core = Core::new(store, bridge.clone(), Box::new(|_| {}));
            let _ = core.handle("phone-1", crate::remote::Request::CallStart { project: None, incoming_id: None }, 101);
            let (epoch, _, _) = core.authorize_call_audio("phone-1", "call-fb", CODEC_ADPCM, SAMPLE_RATE, 102).unwrap();
            let (client, server) = tokio::io::duplex(16 * 1024);
            let (sr, sw) = tokio::io::split(server);
            let t = tokio::spawn(serve_stream(core.clone(), "phone-1".into(), "call-fb".into(), epoch, None, sr, sw));
            let (mut cr, mut cw) = tokio::io::split(client);
            let first = read_binary_frame(&mut cr).await.unwrap().unwrap();
            assert_eq!(first[0], TAG_EVENT);
            assert!(std::str::from_utf8(&first[1..]).unwrap().contains("\"listening\""));
            let mut step = 0u8;
            let tone: Vec<i16> = (0..FRAME_SAMPLES).map(|i| ((i as f32 * 0.2).sin() * 8000.0) as i16).collect();
            for seq in 0u32..5 {
                let adpcm = encode_adpcm(&tone, &mut step);
                let mut payload = Vec::with_capacity(4 + adpcm.len());
                payload.extend_from_slice(&seq.to_be_bytes());
                payload.extend_from_slice(&adpcm);
                write_binary_frame(&mut cw, TAG_AUDIO_UP, &payload).await.unwrap();
            }
            drop((cr, cw));
            t.await.unwrap();
            assert!(
                !bridge.codex_probed.load(Ordering::SeqCst),
                "no audio frame may reach Codex engine for engine={engine:?} consent={consent:?}"
            );
            assert_eq!(
                bridge.consent_notified.load(Ordering::SeqCst),
                expect_notify,
                "consent notification mismatch for engine={engine:?} consent={consent:?}"
            );
        }

        // Case 1: local choice (even with consent allow) never reaches Codex.
        assert_no_audio_reaches_codex(
            crate::remote_audio_codex::CALL_VOICE_LOCAL,
            crate::remote_audio_codex::CALL_VOICE_CONSENT_ALLOW,
            false,
        ).await;

        // Case 2: default auto WITHOUT consent answer stays local immediately, sends zero audio to Codex, and notifies UI.
        assert_no_audio_reaches_codex(
            crate::remote_audio_codex::CALL_VOICE_AUTO,
            crate::remote_audio_codex::CALL_VOICE_CONSENT_UNSET,
            true,
        ).await;

        // Case 3: auto with consent denied stays local and sends zero audio to Codex.
        assert_no_audio_reaches_codex(
            crate::remote_audio_codex::CALL_VOICE_AUTO,
            crate::remote_audio_codex::CALL_VOICE_CONSENT_DENY,
            false,
        ).await;

        // Case 4: manual codex WITHOUT consent answer sends zero audio to Codex.
        assert_no_audio_reaches_codex(
            crate::remote_audio_codex::CALL_VOICE_CODEX,
            crate::remote_audio_codex::CALL_VOICE_CONSENT_UNSET,
            true,
        ).await;

        // Case 5: "codex" WITH consent allow + missing binary + local ready -> announces notice & speaks via Reverb.
        {
            let bridge = Arc::new(FallbackBridge {
                engine: crate::remote_audio_codex::CALL_VOICE_CODEX,
                consent: crate::remote_audio_codex::CALL_VOICE_CONSENT_ALLOW,
                local_ready: true,
                codex_probed: AtomicBool::new(false),
                consent_notified: AtomicBool::new(false),
                spoken: Mutex::new(Vec::new()),
            });
            let dir = tempfile::tempdir().unwrap();
            let mut store = crate::remote::DeviceStore::load(&dir.path().join("d2.json"));
            store.add("p", "phone-1", 100).unwrap();
            store.set_terminal_access("phone-1", true).unwrap();
            let core = Core::new(store, bridge.clone(), Box::new(|_| {}));
            let _ = core.handle("phone-1", crate::remote::Request::CallStart { project: None, incoming_id: None }, 101);
            let (epoch, _, _) = core.authorize_call_audio("phone-1", "call-fb", CODEC_ADPCM, SAMPLE_RATE, 102).unwrap();
            let (client, server) = tokio::io::duplex(32 * 1024);
            let (sr, sw) = tokio::io::split(server);
            let t = tokio::spawn(serve_stream(core.clone(), "phone-1".into(), "call-fb".into(), epoch, None, sr, sw));
            let (mut cr, cw) = tokio::io::split(client);
            let mut saw_notice = false;
            let mut saw_audio = false;
            for _ in 0..8 {
                let frame = read_binary_frame(&mut cr).await.unwrap().unwrap();
                if frame[0] == TAG_EVENT {
                    let s = std::str::from_utf8(&frame[1..]).unwrap();
                    if s.contains("przechodzę na głos lokalny") {
                        saw_notice = true;
                    }
                    if s.contains("\"listening\"") {
                        break;
                    }
                } else if frame[0] == TAG_AUDIO_DOWN {
                    saw_audio = true;
                }
            }
            drop((cr, cw));
            t.await.unwrap();
            assert!(bridge.codex_probed.load(Ordering::SeqCst));
            assert!(saw_notice, "expected Polish fallback notice event");
            assert!(saw_audio, "expected local Reverb audio without silence");
            assert!(bridge.spoken.lock().unwrap().iter().any(|s| s.contains("Nie znaleziono Codexa")));
        }

        // Case 6: "codex" WITH consent allow + missing binary + local NOT ready -> sends clear error + fallback.
        {
            let bridge = Arc::new(FallbackBridge {
                engine: crate::remote_audio_codex::CALL_VOICE_CODEX,
                consent: crate::remote_audio_codex::CALL_VOICE_CONSENT_ALLOW,
                local_ready: false,
                codex_probed: AtomicBool::new(false),
                consent_notified: AtomicBool::new(false),
                spoken: Mutex::new(Vec::new()),
            });
            let dir = tempfile::tempdir().unwrap();
            let mut store = crate::remote::DeviceStore::load(&dir.path().join("d3.json"));
            store.add("p", "phone-1", 100).unwrap();
            store.set_terminal_access("phone-1", true).unwrap();
            let core = Core::new(store, bridge.clone(), Box::new(|_| {}));
            let _ = core.handle("phone-1", crate::remote::Request::CallStart { project: None, incoming_id: None }, 101);
            let (epoch, _, _) = core.authorize_call_audio("phone-1", "call-fb", CODEC_ADPCM, SAMPLE_RATE, 102).unwrap();
            let (client, server) = tokio::io::duplex(16 * 1024);
            let (sr, sw) = tokio::io::split(server);
            let t = tokio::spawn(serve_stream(core.clone(), "phone-1".into(), "call-fb".into(), epoch, None, sr, sw));
            let (mut cr, _cw) = tokio::io::split(client);
            let f1 = read_binary_frame(&mut cr).await.unwrap().unwrap();
            let f2 = read_binary_frame(&mut cr).await.unwrap().unwrap();
            assert!(std::str::from_utf8(&f1[1..]).unwrap().contains("Nie znaleziono Codexa"));
            assert!(std::str::from_utf8(&f2[1..]).unwrap().contains("\"fallback\""));
            t.await.unwrap();
        }
    }

    #[cfg(feature = "voice")]
    #[tokio::test]
    async fn utterance_turn_cascade_uses_codex_stt_before_local_whisper_only_with_consent() {
        struct CascadeBridge {
            engine: &'static str,
            consent: &'static str,
            codex_stt_result: Option<Result<&'static str, &'static str>>,
            codex_stt_calls: AtomicU32,
            local_stt_calls: AtomicU32,
            say_calls: Mutex<Vec<String>>,
            spoken: Mutex<Vec<String>>,
        }
        impl crate::remote::Bridge for CascadeBridge {
            fn sessions(&self) -> Vec<crate::remote::RemoteSession> { vec![] }
            fn read_lines(&self, _: &str, _: u32) -> Result<String, String> { Ok(String::new()) }
            fn send_text(&self, _: &str, _: &str) -> Result<(), String> { Ok(()) }
            fn permissions(&self) -> Vec<crate::remote::PermissionRequest> { vec![] }
            fn answer_permission(&self, _: &str, _: bool) -> Result<(), String> { Ok(()) }
            fn call_voice_engine(&self) -> &'static str { self.engine }
            fn call_voice_consent(&self) -> &'static str { self.consent }
            // Simulate live WebRTC unavailable (realtime_supported: false) so unified decision selects codex_stt when allowed.
            fn call_voice_decision(&self) -> crate::remote_audio_codex::CallVoiceStatus {
                let probe = crate::remote_audio_codex::CodexProbe {
                    installed: true,
                    chatgpt_plan: true,
                    has_free_limit: true,
                    realtime_supported: false,
                    non_openai_endpoint: false,
                    probe_error: false,
                };
                crate::remote_audio_codex::decide_call_voice(self.engine, self.consent, &probe)
            }
            fn call_audio_ready(&self) -> Option<&'static str> { Some("reverb") }
            fn call_start(&self, _: Option<&str>, _: Option<&str>) -> Result<crate::remote::StartedCall, String> {
                Ok(crate::remote::StartedCall { call_id: "call-cascade".into(), project: None, greeting: None })
            }
            fn call_say(&self, _: &str, text: &str) -> Result<String, String> {
                self.say_calls.lock().unwrap().push(text.to_string());
                Ok(format!("Agent odpowiada na: {text}"))
            }
            fn call_progress(&self, _: &str) -> Result<crate::remote::CallProgress, String> {
                Ok(crate::remote::CallProgress::default())
            }
            fn call_audio_transcribe_codex(
                &self,
                _samples: &[f32],
                allow_send: &(dyn Fn() -> bool + Send + Sync),
            ) -> Option<Result<String, String>> {
                if !allow_send() {
                    return Some(Err("cancelled".into()));
                }
                self.codex_stt_calls.fetch_add(1, Ordering::SeqCst);
                self.codex_stt_result.map(|r| r.map(str::to_string).map_err(str::to_string))
            }
            fn call_audio_transcribe(&self, _samples: Vec<f32>) -> Result<String, String> {
                self.local_stt_calls.fetch_add(1, Ordering::SeqCst);
                Ok("z lokalnego Whispera".into())
            }
            fn call_audio_synthesize(
                &self,
                _call_id: &str,
                text: &str,
                _alive: &(dyn Fn() -> bool + Sync),
                on_pcm: &mut dyn FnMut(&[f32]) -> Result<(), String>,
            ) -> Result<(), String> {
                self.spoken.lock().unwrap().push(text.to_string());
                on_pcm(&vec![0.1f32; FRAME_SAMPLES])
            }
        }

        async fn run_one(
            engine: &'static str,
            consent: &'static str,
            codex_stt_result: Option<Result<&'static str, &'static str>>,
        ) -> Arc<CascadeBridge> {
            let bridge = Arc::new(CascadeBridge {
                engine,
                consent,
                codex_stt_result,
                codex_stt_calls: AtomicU32::new(0),
                local_stt_calls: AtomicU32::new(0),
                say_calls: Mutex::new(Vec::new()),
                spoken: Mutex::new(Vec::new()),
            });
            let dir = tempfile::tempdir().unwrap();
            let mut store = crate::remote::DeviceStore::load(&dir.path().join("d.json"));
            store.add("p", "phone-1", 100).unwrap();
            store.set_terminal_access("phone-1", true).unwrap();
            let core = Core::new(store, bridge.clone(), Box::new(|_| {}));
            let _ = core.handle("phone-1", crate::remote::Request::CallStart { project: None, incoming_id: None }, 101);
            let (epoch, _, _) = core.authorize_call_audio("phone-1", "call-cascade", CODEC_ADPCM, SAMPLE_RATE, 102).unwrap();
            let (mut client_io, server_io) = tokio::io::duplex(64 * 1024);
            let (sr, sw) = tokio::io::split(server_io);
            let srv = tokio::spawn(serve_stream(core.clone(), "phone-1".into(), "call-cascade".into(), epoch, None, sr, sw));

            let _ = read_binary_frame(&mut client_io).await.unwrap().unwrap();
            let speech_pcm: Vec<i16> = (0..FRAME_SAMPLES)
                .map(|i| ((i as f32 * 2.0 * std::f32::consts::PI * 440.0 / SAMPLE_RATE as f32).sin() * 14000.0) as i16)
                .collect();
            let speech_adpcm = encode_adpcm(&speech_pcm, &mut 0);
            let silence_adpcm = encode_adpcm(&vec![0i16; FRAME_SAMPLES], &mut 0);
            let mut seq = 0u32;
            for _ in 0..25 {
                let mut p = Vec::with_capacity(4 + speech_adpcm.len());
                p.extend_from_slice(&seq.to_be_bytes());
                p.extend_from_slice(&speech_adpcm);
                write_binary_frame(&mut client_io, TAG_AUDIO_UP, &p).await.unwrap();
                seq += 1;
            }
            for _ in 0..55 {
                let mut p = Vec::with_capacity(4 + silence_adpcm.len());
                p.extend_from_slice(&seq.to_be_bytes());
                p.extend_from_slice(&silence_adpcm);
                write_binary_frame(&mut client_io, TAG_AUDIO_UP, &p).await.unwrap();
                seq += 1;
            }
            loop {
                let raw = tokio::time::timeout(Duration::from_secs(5), read_binary_frame(&mut client_io))
                    .await
                    .unwrap()
                    .unwrap()
                    .unwrap();
                if raw[0] == TAG_SPEECH_END {
                    break;
                }
            }
            drop(client_io);
            srv.await.unwrap();
            bridge
        }

        // 1. Without consent (or local choice), ZERO audio frames reach Codex STT -> goes straight to local Whisper.
        for (eng, cons) in [
            (crate::remote_audio_codex::CALL_VOICE_AUTO, crate::remote_audio_codex::CALL_VOICE_CONSENT_UNSET),
            (crate::remote_audio_codex::CALL_VOICE_AUTO, crate::remote_audio_codex::CALL_VOICE_CONSENT_DENY),
            (crate::remote_audio_codex::CALL_VOICE_LOCAL, crate::remote_audio_codex::CALL_VOICE_CONSENT_ALLOW),
        ] {
            let b = run_one(eng, cons, Some(Ok("z Codexa"))).await;
            assert_eq!(b.codex_stt_calls.load(Ordering::SeqCst), 0, "Codex STT must not run for {eng}/{cons}");
            assert_eq!(b.local_stt_calls.load(Ordering::SeqCst), 1);
            assert_eq!(*b.say_calls.lock().unwrap(), vec!["z lokalnego Whispera".to_string()]);
        }

        // 2. With consent + non-local choice, Codex STT runs FIRST -> call agent answers -> Reverb speaks, local Whisper skipped.
        let b_codex = run_one(
            crate::remote_audio_codex::CALL_VOICE_AUTO,
            crate::remote_audio_codex::CALL_VOICE_CONSENT_ALLOW,
            Some(Ok("sprawdź testy")),
        ).await;
        assert_eq!(b_codex.codex_stt_calls.load(Ordering::SeqCst), 1);
        assert_eq!(b_codex.local_stt_calls.load(Ordering::SeqCst), 0);
        assert_eq!(*b_codex.say_calls.lock().unwrap(), vec!["sprawdź testy".to_string()]);
        assert!(b_codex.spoken.lock().unwrap().iter().any(|s| s.contains("Agent odpowiada na: sprawdź testy")));

        // 3. When Codex STT fails, seamlessly falls back to local Whisper -> call agent answers -> Reverb speaks.
        let b_fallback = run_one(
            crate::remote_audio_codex::CALL_VOICE_AUTO,
            crate::remote_audio_codex::CALL_VOICE_CONSENT_ALLOW,
            Some(Err("codex stt timeout")),
        ).await;
        assert_eq!(b_fallback.codex_stt_calls.load(Ordering::SeqCst), 1);
        assert_eq!(b_fallback.local_stt_calls.load(Ordering::SeqCst), 1);
        assert_eq!(*b_fallback.say_calls.lock().unwrap(), vec!["z lokalnego Whispera".to_string()]);
    }

    /// Point 2: Changing consent mid-utterance clears the half-spoken VAD buffer so pre-change speech
    /// is never sent to Codex STT or local Whisper after the change.
    #[cfg(feature = "voice")]
    #[tokio::test]
    async fn consent_change_mid_utterance_clears_vad_and_aborts_external_stt() {
        struct PolicyBridge {
            consent: Mutex<&'static str>,
            policy_tx: tokio::sync::watch::Sender<u64>,
            codex_stt_calls: AtomicU32,
            local_stt_calls: AtomicU32,
        }
        impl crate::remote::Bridge for PolicyBridge {
            fn sessions(&self) -> Vec<crate::remote::RemoteSession> { vec![] }
            fn read_lines(&self, _: &str, _: u32) -> Result<String, String> { Ok(String::new()) }
            fn send_text(&self, _: &str, _: &str) -> Result<(), String> { Ok(()) }
            fn permissions(&self) -> Vec<crate::remote::PermissionRequest> { vec![] }
            fn answer_permission(&self, _: &str, _: bool) -> Result<(), String> { Ok(()) }
            fn call_voice_engine(&self) -> &'static str { crate::remote_audio_codex::CALL_VOICE_AUTO }
            fn call_voice_consent(&self) -> &'static str { *self.consent.lock().unwrap() }
            fn call_voice_changed_rx(&self) -> Option<tokio::sync::watch::Receiver<u64>> {
                Some(self.policy_tx.subscribe())
            }
            fn call_voice_decision(&self) -> crate::remote_audio_codex::CallVoiceStatus {
                let probe = crate::remote_audio_codex::CodexProbe {
                    installed: true,
                    chatgpt_plan: true,
                    has_free_limit: true,
                    realtime_supported: false,
                    non_openai_endpoint: false,
                    probe_error: false,
                };
                crate::remote_audio_codex::decide_call_voice(
                    self.call_voice_engine(),
                    self.call_voice_consent(),
                    &probe,
                )
            }
            fn call_audio_ready(&self) -> Option<&'static str> { Some("reverb") }
            fn call_start(&self, _: Option<&str>, _: Option<&str>) -> Result<crate::remote::StartedCall, String> {
                Ok(crate::remote::StartedCall { call_id: "call-vad-clr".into(), project: None, greeting: None })
            }
            fn call_say(&self, _: &str, text: &str) -> Result<String, String> { Ok(text.into()) }
            fn call_progress(&self, _: &str) -> Result<crate::remote::CallProgress, String> {
                Ok(crate::remote::CallProgress::default())
            }
            fn call_audio_transcribe_codex(
                &self,
                _samples: &[f32],
                _allow_send: &(dyn Fn() -> bool + Send + Sync),
            ) -> Option<Result<String, String>> {
                self.codex_stt_calls.fetch_add(1, Ordering::SeqCst);
                Some(Ok("nie powinno wyjść".into()))
            }
            fn call_audio_transcribe(&self, _samples: Vec<f32>) -> Result<String, String> {
                self.local_stt_calls.fetch_add(1, Ordering::SeqCst);
                Ok("z lokalnego".into())
            }
            fn call_audio_synthesize(
                &self,
                _call_id: &str,
                _text: &str,
                _alive: &(dyn Fn() -> bool + Sync),
                on_pcm: &mut dyn FnMut(&[f32]) -> Result<(), String>,
            ) -> Result<(), String> {
                on_pcm(&vec![0.1f32; FRAME_SAMPLES])
            }
        }

        let (policy_tx, _) = tokio::sync::watch::channel(0u64);
        let bridge = Arc::new(PolicyBridge {
            consent: Mutex::new(crate::remote_audio_codex::CALL_VOICE_CONSENT_ALLOW),
            policy_tx: policy_tx.clone(),
            codex_stt_calls: AtomicU32::new(0),
            local_stt_calls: AtomicU32::new(0),
        });
        let dir = tempfile::tempdir().unwrap();
        let mut store = crate::remote::DeviceStore::load(&dir.path().join("d.json"));
        store.add("p", "phone-1", 100).unwrap();
        store.set_terminal_access("phone-1", true).unwrap();
        let core = Core::new(store, bridge.clone(), Box::new(|_| {}));
        let _ = core.handle("phone-1", crate::remote::Request::CallStart { project: None, incoming_id: None }, 101);
        let (epoch, _, _) = core.authorize_call_audio("phone-1", "call-vad-clr", CODEC_ADPCM, SAMPLE_RATE, 102).unwrap();
        let (mut client_io, server_io) = tokio::io::duplex(64 * 1024);
        let (sr, sw) = tokio::io::split(server_io);
        let srv = tokio::spawn(serve_stream(core.clone(), "phone-1".into(), "call-vad-clr".into(), epoch, None, sr, sw));
        let _ = read_binary_frame(&mut client_io).await.unwrap().unwrap();

        let speech_pcm: Vec<i16> = (0..FRAME_SAMPLES)
            .map(|i| ((i as f32 * 2.0 * std::f32::consts::PI * 440.0 / SAMPLE_RATE as f32).sin() * 14000.0) as i16)
            .collect();
        let speech_adpcm = encode_adpcm(&speech_pcm, &mut 0);
        let silence_adpcm = encode_adpcm(&vec![0i16; FRAME_SAMPLES], &mut 0);
        let mut seq = 0u32;
        for _ in 0..20 {
            let mut p = Vec::with_capacity(4 + speech_adpcm.len());
            p.extend_from_slice(&seq.to_be_bytes());
            p.extend_from_slice(&speech_adpcm);
            write_binary_frame(&mut client_io, TAG_AUDIO_UP, &p).await.unwrap();
            seq += 1;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;

        *bridge.consent.lock().unwrap() = crate::remote_audio_codex::CALL_VOICE_CONSENT_UNSET;
        policy_tx.send_modify(|v| *v += 1);
        tokio::time::sleep(Duration::from_millis(50)).await;

        for _ in 0..55 {
            let mut p = Vec::with_capacity(4 + silence_adpcm.len());
            p.extend_from_slice(&seq.to_be_bytes());
            p.extend_from_slice(&silence_adpcm);
            write_binary_frame(&mut client_io, TAG_AUDIO_UP, &p).await.unwrap();
            seq += 1;
        }
        write_binary_frame(&mut client_io, TAG_PING, &42u64.to_be_bytes()).await.unwrap();
        let mut saw_ears_offer = false;
        loop {
            let frame = read_binary_frame(&mut client_io).await.unwrap().unwrap();
            if frame[0] == TAG_EVENT {
                if std::str::from_utf8(&frame[1..]).unwrap_or("").contains("\"ears_offer\"") {
                    saw_ears_offer = true;
                }
                continue;
            }
            assert_eq!(frame[0], TAG_PONG);
            break;
        }
        assert!(saw_ears_offer, "revoking consent must hand over to PhoneEars via ears_offer");

        drop(client_io);
        srv.await.unwrap();
        assert_eq!(bridge.codex_stt_calls.load(Ordering::SeqCst), 0);
        assert_eq!(bridge.local_stt_calls.load(Ordering::SeqCst), 0);
    }

    /// Point 8: Ending call-1 only cancels Reverb for call-1 and never interrupts call-2.
    #[tokio::test]
    async fn ending_one_call_only_cancels_its_own_reverb_not_other_call() {
        struct TwoCallBridge {
            next: AtomicU32,
            cancelled_ids: Mutex<Vec<String>>,
        }
        impl crate::remote::Bridge for TwoCallBridge {
            fn sessions(&self) -> Vec<crate::remote::RemoteSession> { vec![] }
            fn read_lines(&self, _: &str, _: u32) -> Result<String, String> { Ok(String::new()) }
            fn send_text(&self, _: &str, _: &str) -> Result<(), String> { Ok(()) }
            fn permissions(&self) -> Vec<crate::remote::PermissionRequest> { vec![] }
            fn answer_permission(&self, _: &str, _: bool) -> Result<(), String> { Ok(()) }
            fn call_audio_ready(&self) -> Option<&'static str> { Some("reverb") }
            fn call_start(&self, _: Option<&str>, _: Option<&str>) -> Result<crate::remote::StartedCall, String> {
                let n = self.next.fetch_add(1, Ordering::SeqCst) + 1;
                Ok(crate::remote::StartedCall { call_id: format!("call-{n}"), project: None, greeting: None })
            }
            fn call_say(&self, _: &str, text: &str) -> Result<String, String> { Ok(text.into()) }
            fn call_progress(&self, _: &str) -> Result<crate::remote::CallProgress, String> {
                Ok(crate::remote::CallProgress::default())
            }
            fn call_audio_synthesize(
                &self,
                _call_id: &str,
                _text: &str,
                alive: &(dyn Fn() -> bool + Sync),
                on_pcm: &mut dyn FnMut(&[f32]) -> Result<(), String>,
            ) -> Result<(), String> {
                if !alive() { return Ok(()); }
                on_pcm(&vec![0.1f32; FRAME_SAMPLES])
            }
            fn call_audio_cancel_tts(&self, call_id: &str) {
                self.cancelled_ids.lock().unwrap().push(call_id.to_string());
            }
        }

        let bridge = Arc::new(TwoCallBridge {
            next: AtomicU32::new(0),
            cancelled_ids: Mutex::new(Vec::new()),
        });
        let dir = tempfile::tempdir().unwrap();
        let mut store = crate::remote::DeviceStore::load(&dir.path().join("d.json"));
        store.add("p", "phone-1", 100).unwrap();
        store.set_terminal_access("phone-1", true).unwrap();
        let core = Core::new(store, bridge.clone(), Box::new(|_| {}));

        let _ = core.handle("phone-1", crate::remote::Request::CallStart { project: None, incoming_id: None }, 101);
        let _ = core.handle("phone-1", crate::remote::Request::CallStart { project: None, incoming_id: None }, 102);
        let (ep1, _, _) = core.authorize_call_audio("phone-1", "call-1", CODEC_ADPCM, SAMPLE_RATE, 103).unwrap();
        let (ep2, _, _) = core.authorize_call_audio("phone-1", "call-2", CODEC_ADPCM, SAMPLE_RATE, 104).unwrap();

        let (mut c1, s1) = tokio::io::duplex(16 * 1024);
        let (mut c2, s2) = tokio::io::duplex(16 * 1024);
        let (s1r, s1w) = tokio::io::split(s1);
        let (s2r, s2w) = tokio::io::split(s2);
        let t1 = tokio::spawn(serve_stream(core.clone(), "phone-1".into(), "call-1".into(), ep1, None, s1r, s1w));
        let t2 = tokio::spawn(serve_stream(core.clone(), "phone-1".into(), "call-2".into(), ep2, Some("Cześć z drugiej rozmowy.".into()), s2r, s2w));

        let _ = read_binary_frame(&mut c1).await.unwrap().unwrap();
        drop(c1);
        t1.await.unwrap();
        assert_eq!(*bridge.cancelled_ids.lock().unwrap(), vec!["call-1".to_string()]);

        let mut saw_audio_2 = false;
        loop {
            let f = tokio::time::timeout(Duration::from_secs(3), read_binary_frame(&mut c2))
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            if f[0] == TAG_AUDIO_DOWN { saw_audio_2 = true; }
            if f[0] == TAG_SPEECH_END { break; }
        }
        assert!(saw_audio_2);
        drop(c2);
        t2.await.unwrap();
    }

    /// Point 10: A broken pipe write error (`Ok(Err(_))`) terminates `serve_stream` immediately and cleans up.
    #[tokio::test]
    async fn write_error_ends_local_audio_stream_immediately_and_cleans_up() {
        use std::pin::Pin;
        use std::task::{Context, Poll};

        struct FailingWriter;
        impl AsyncWrite for FailingWriter {
            fn poll_write(self: Pin<&mut Self>, _: &mut Context<'_>, _: &[u8]) -> Poll<std::io::Result<usize>> {
                Poll::Ready(Err(std::io::Error::new(std::io::ErrorKind::BrokenPipe, "broken pipe")))
            }
            fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<std::io::Result<()>> {
                Poll::Ready(Ok(()))
            }
            fn poll_shutdown(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<std::io::Result<()>> {
                Poll::Ready(Ok(()))
            }
        }

        let bridge = Arc::new(FakeAudioBridge {
            locked: AtomicBool::new(false),
            reverb_ready: AtomicBool::new(true),
            cancelled: AtomicBool::new(false),
            greeting: Mutex::new(None),
        });
        let dir = tempfile::tempdir().unwrap();
        let mut store = crate::remote::DeviceStore::load(&dir.path().join("d.json"));
        store.add("p", "phone-1", 100).unwrap();
        store.set_terminal_access("phone-1", true).unwrap();
        let core = Core::new(store, bridge.clone(), Box::new(|_| {}));
        let _ = core.handle("phone-1", crate::remote::Request::CallStart { project: None, incoming_id: None }, 101);
        let (epoch, _, _) = core.authorize_call_audio("phone-1", "call-audio-1", CODEC_ADPCM, SAMPLE_RATE, 102).unwrap();

        let (_keep_tx, server_rx) = tokio::io::duplex(1024);
        tokio::time::timeout(
            Duration::from_secs(2),
            serve_stream(core, "phone-1".into(), "call-audio-1".into(), epoch, None, server_rx, FailingWriter),
        )
        .await
        .expect("serve_stream must exit immediately on write error");
        assert!(bridge.cancelled.load(Ordering::Acquire));
    }
}
