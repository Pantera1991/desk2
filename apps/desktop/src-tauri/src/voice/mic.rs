use super::{
    Session,
    stt::{RATE, Stt},
    transcription_flow::{AudioFrame, CaptureGate},
    vad::{Block, N, Vad},
};
use cpal::{
    FromSample, SampleFormat, SizedSample,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use std::{
    sync::{Arc, mpsc},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

#[cfg(target_os = "macos")]
pub(super) fn is_denied() -> bool {
    use objc2_av_foundation::{AVCaptureDevice, AVMediaTypeAudio};
    let Some(audio) = (unsafe { AVMediaTypeAudio }) else {
        return false;
    };
    let status = unsafe { AVCaptureDevice::authorizationStatusForMediaType(audio).0 };
    // 1 = Restricted, 2 = Denied. 0 (NotDetermined) and 3 (Authorized) are not denied.
    status == 1 || status == 2
}

#[cfg(not(target_os = "macos"))]
pub(super) fn is_denied() -> bool {
    false
}

#[cfg(target_os = "macos")]
pub(super) fn permission() -> Result<(), String> {
    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_av_foundation::{AVCaptureDevice, AVMediaTypeAudio};
    let audio = unsafe { AVMediaTypeAudio }.ok_or("Brak obsługi mikrofonu")?;
    let current = unsafe { AVCaptureDevice::authorizationStatusForMediaType(audio).0 };
    if current == 3 {
        return Ok(());
    }
    if !crate::env::running_inside_app_bundle() {
        return Err("W trybie dev bez paczki .app przyznaj dostęp do mikrofonu dla terminala lub uruchom zbudowaną aplikację Desk 2.app.".into());
    }
    let (tx, rx) = mpsc::channel();
    let callback = RcBlock::new(move |granted: Bool| {
        let _ = tx.send(granted.as_bool());
    });
    // SAFETY: the media type is AVFoundation's audio constant. The copied
    // completion block owns the sender and can run on any dispatch queue.
    unsafe {
        AVCaptureDevice::requestAccessForMediaType_completionHandler(audio, &callback);
    }
    if rx.recv_timeout(Duration::from_secs(30)) == Ok(true) {
        Ok(())
    } else {
        Err("Brak dostępu do mikrofonu. Włącz go w ustawieniach prywatności macOS.".into())
    }
}

fn stream<T: SizedSample>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    tx: mpsc::SyncSender<Result<AudioFrame<Block>, String>>,
    gate: Arc<CaptureGate>,
) -> Result<cpal::Stream, String>
where
    f32: FromSample<T>,
{
    let channels = config.channels as usize;
    let mut block = [0.; N];
    let mut i = 0;
    let errors = tx.clone();
    let mut epoch = gate.epoch();
    device
        .build_input_stream(
            config,
            move |data: &[T], _| {
                let current = gate.epoch();
                if current != epoch {
                    i = 0;
                    epoch = current;
                }
                if !gate.captures(epoch) {
                    i = 0;
                    return;
                }
                for frame in data.chunks_exact(channels) {
                    block[i] =
                        frame.iter().map(|s| s.to_sample::<f32>()).sum::<f32>() / channels as f32;
                    i += 1;
                    if i == N {
                        if let Some(frame) = gate.frame(epoch, block) {
                            let _ = tx.try_send(Ok(frame));
                        }
                        i = 0;
                    }
                }
            },
            move |e| {
                let _ = errors.try_send(Err(format!("Błąd mikrofonu: {e}")));
            },
            None,
        )
        .map_err(|e| format!("Nie można otworzyć mikrofonu: {e}"))
}

pub(super) fn open_input_stream(
    tx: mpsc::SyncSender<Result<AudioFrame<Block>, String>>,
    gate: Arc<CaptureGate>,
) -> Result<(cpal::Stream, u32), String> {
    let device = cpal::default_host()
        .default_input_device()
        .ok_or("Nie znaleziono mikrofonu")?;
    let format = device
        .default_input_config()
        .map_err(|e| format!("Brak konfiguracji mikrofonu: {e}"))?;
    let config = format.config();
    let rate = config.sample_rate;
    let stream = match format.sample_format() {
        SampleFormat::F32 => stream::<f32>(&device, &config, tx, gate),
        SampleFormat::I16 => stream::<i16>(&device, &config, tx, gate),
        SampleFormat::I32 => stream::<i32>(&device, &config, tx, gate),
        SampleFormat::U16 => stream::<u16>(&device, &config, tx, gate),
        f => Err(format!("Nieobsługiwany format mikrofonu: {f}")),
    }?;
    Ok((stream, rate))
}

/// Acoustic decay window after desktop TTS finishes so Mac speaker reverb never enters VAD/STT.
const POST_SPEECH_ECHO_TAIL: Duration = Duration::from_millis(450);

/// Returns `true` while Desk's speakers are active or still decaying acoustically and this
/// microphone owner must stay deaf to Desk (no hardware AEC on desktop speakers).
fn should_drop_for_tts_echo(
    speaking: bool,
    deaf_to_desk: bool,
    now: Instant,
    speaking_ended_at: &mut Option<Instant>,
    was_speaking: &mut bool,
) -> bool {
    if !deaf_to_desk {
        return false;
    }
    if speaking {
        *was_speaking = true;
        *speaking_ended_at = None;
        return true;
    }
    if *was_speaking {
        *was_speaking = false;
        *speaking_ended_at = Some(now);
        return true;
    }
    if speaking_ended_at.is_some_and(|at| now.saturating_duration_since(at) < POST_SPEECH_ECHO_TAIL) {
        return true;
    }
    *speaking_ended_at = None;
    false
}

pub(super) fn capture(app: &AppHandle, session: &Session) -> Result<(), String> {
    let stt = app.state::<Stt>();
    stt.warm_for(app, session.owner);
    let live = session.owner == Some(super::MicOwner::Live);
    // Let go before anything was recorded: somebody still waits for the sentence.
    let nothing = || match live && !session.cancelled() && !session.displaced() {
        true => stt.submit(app, session, Vec::new(), false, None),
        false => Ok(()),
    };
    #[cfg(target_os = "macos")]
    {
        let asked = Instant::now();
        permission()?;
        // The person was answering macOS, so the key is up by now.
        if live && !session.running() && asked.elapsed() > Duration::from_millis(500) {
            return Err(tr!("Mikrofon jest już włączony. Powiedz to jeszcze raz.", "The microphone is on now. Say it again.").into());
        }
    }
    if !session.running() {
        return nothing();
    }
    let (tx, rx) = mpsc::sync_channel(12);
    let (stream, rate) = open_input_stream(tx, Arc::new(CaptureGate::default()))?;
    if !session.running() {
        return nothing();
    }
    stream
        .play()
        .map_err(|e| format!("Nie udało się uruchomić mikrofonu: {e}"))?;
    if !session.running() {
        return nothing();
    }
    super::listening(app, true, session.held, Some(session.id), session.owner, session.hold_id);
    let new_vad = || match session.owner {
        Some(super::MicOwner::Wake) => Vad::for_commands(rate, 480),
        Some(super::MicOwner::Live) => Vad::for_commands(rate, 950),
        _ => Vad::new(rate),
    };
    let mut vad = new_vad();
    let mut next_level = Instant::now();
    let mut was_speaking = false;
    let mut speaking_ended_at: Option<Instant> = None;
    let mut in_echo_guard = false;
    while session.running() {
        let block = match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(b) => b?.data,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(_) => return Err("Mikrofon rozłączony".into()),
        };
        if !session.running() {
            break;
        }
        let speaking = app.state::<super::tts::Tts>().is_speaking();
        let deaf = session.owner.is_some_and(super::MicOwner::deaf_to_desk);
        if should_drop_for_tts_echo(speaking, deaf, Instant::now(), &mut speaking_ended_at, &mut was_speaking) {
            if !in_echo_guard {
                vad = new_vad();
                if let Some(gate) = &session.wake {
                    gate.lock().unwrap().reset();
                }
                in_echo_guard = true;
            }
            if session.owner != Some(super::MicOwner::Wake) {
                let now = Instant::now();
                if now >= next_level {
                    crate::freefall::emit_ui(app, "voice://level", super::vad::Level::silent().event());
                    next_level = now + Duration::from_nanos(1_000_000_000 / 15);
                }
            }
            continue;
        }
        in_echo_guard = false;
        let (level, speech) = vad.push(block);
        let now = Instant::now();
        if now >= next_level {
            crate::freefall::emit_ui(app, "voice://level", level.event());
            next_level = now + Duration::from_nanos(1_000_000_000 / 15);
        }
        if !session.cancelled() && !session.displaced() {
            if let Some(audio) = speech {
                stt.submit(app, session, prepare_stt_audio(&audio, rate), false, None)?;
            } else if let Some(audio) = vad.paused().filter(|_| live) {
                // Probably all of it: recognized now, it is there when the key is let go.
                stt.submit(app, session, with_rest(prepare_stt_audio(audio, rate)), true, Some(vad.spoken()))?;
            } else if session.wake.is_none() {
                let partial_audio = if session.owner.is_some_and(super::MicOwner::shows_words) {
                    vad.partial_fast()
                } else {
                    vad.partial()
                };
                if let Some(audio) = partial_audio {
                    stt.submit(app, session, prepare_stt_audio(audio, rate), true, None)?;
                }
            }
        }
    }
    let spoken = vad.spoken();
    // The sentence first: closing the device takes its time, and somebody waits.
    let sent = match vad.finish() {
        _ if session.cancelled() || session.displaced() => Ok(()),
        Some(audio) => {
            let audio = prepare_stt_audio(&audio, rate);
            stt.submit(app, session, if live { with_rest(audio) } else { audio }, false, Some(spoken))
        }
        None if live => stt.submit(app, session, Vec::new(), false, None),
        None => Ok(()),
    };
    drop(stream);
    sent
}

/// Parakeet mishears the last syllable of a recording that is cut right after it ("ciszej" becomes "Tishe").
pub(super) fn with_rest(mut audio: Vec<f32>) -> Vec<f32> {
    audio.resize(audio.len() + RATE as usize * 3 / 10, 0.0);
    audio
}

/// Resample to 16 kHz, remove low-frequency hum/DC offset (high-pass ~80 Hz),
/// and gently normalize quiet laptop microphone audio so Parakeet v3 doesn't
/// misclassify quiet Polish consonants into other European languages.
pub(super) fn prepare_stt_audio(input: &[f32], rate: u32) -> Vec<f32> {
    let mut out = resample(input, rate);
    if out.len() < 4 {
        return out;
    }
    // Single-pole high-pass filter (alpha ≈ 0.97 at 16 kHz -> fc ≈ 78 Hz)
    let mut prev_x = out[0];
    let mut prev_y = 0.0_f32;
    let mut peak = 0.0_f32;
    for s in &mut out {
        let x = *s;
        let y = 0.97 * (prev_y + x - prev_x);
        prev_x = x;
        prev_y = y;
        *s = y;
        let a = y.abs();
        if a > peak {
            peak = a;
        }
    }
    // Gentle AGC for quiet mics (boost up to 6x, target peak 0.72, ignore room noise < 0.008).
    if peak > 0.008 && peak < 0.65 {
        let gain = (0.72 / peak).min(6.0);
        for s in &mut out {
            *s = (*s * gain).clamp(-1.0, 1.0);
        }
    }
    out
}

pub(super) fn resample(input: &[f32], rate: u32) -> Vec<f32> {
    if rate == 0 || input.is_empty() {
        return Vec::new();
    }
    let count = input.len() * RATE as usize / rate as usize;
    let offset = |i: usize| i * rate as usize / RATE as usize;
    (0..count)
        .map(|i| {
            let start = offset(i);
            let end = offset(i + 1).max(start + 1).min(input.len());
            (input[start..end].iter().sum::<f32>() / (end - start) as f32).clamp(-1., 1.)
        })
        .collect()
}

#[test]
fn resampler_length() {
    for rate in [8000, 16000, 44100, 48000] {
        let out = resample(&vec![0.5; rate as usize], rate);
        assert_eq!(out.len(), 16000);
        assert!(out.iter().all(|&x| x == 0.5));
    }
}

#[test]
fn desktop_mic_stays_deaf_during_tts_and_post_speech_reverb_tail() {
    let t0 = Instant::now();
    let mut ended = None;
    let mut was = false;
    // Before speech: open.
    assert!(!should_drop_for_tts_echo(false, true, t0, &mut ended, &mut was));
    // During TTS playback: dropped.
    assert!(should_drop_for_tts_echo(true, true, t0 + Duration::from_millis(50), &mut ended, &mut was));
    // Immediately after TTS finishes and inside the 450 ms speaker decay tail: still dropped.
    let end_t = t0 + Duration::from_millis(500);
    assert!(should_drop_for_tts_echo(false, true, end_t, &mut ended, &mut was));
    assert!(should_drop_for_tts_echo(false, true, end_t + Duration::from_millis(200), &mut ended, &mut was));
    assert!(should_drop_for_tts_echo(false, true, end_t + Duration::from_millis(449), &mut ended, &mut was));
    // After the 450 ms tail: microphone reopens for the user.
    assert!(!should_drop_for_tts_echo(false, true, end_t + Duration::from_millis(450), &mut ended, &mut was));
    // Hold-to-talk (deaf_to_desk = false) is never blocked.
    assert!(!should_drop_for_tts_echo(true, false, end_t, &mut ended, &mut was));
}
