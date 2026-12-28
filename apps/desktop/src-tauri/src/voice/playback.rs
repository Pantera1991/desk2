//! PCM playback and output-level metering for cloud live engines and local Reverb.
use crate::remote_audio::cut_in::Played;
use cpal::{
    FromSample, SampleFormat, SizedSample, StreamConfig,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use serde::Serialize;
use std::{
    collections::VecDeque,
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU32, Ordering},
        mpsc::{self, SyncSender},
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum OutputSource {
    Tts,
    Live,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OutputLevel {
    source: OutputSource,
    stream_id: u32,
    level: Option<f32>,
}

struct MeterFrame {
    at: Instant,
    level: Option<f32>,
}

#[derive(Default)]
struct OutputQueue {
    samples: VecDeque<f32>,
    last_sample_end: Option<Instant>,
}

pub(super) struct Playback {
    queue: Arc<Mutex<OutputQueue>>,
    stream: Option<cpal::Stream>,
    failed: Arc<AtomicBool>,
    hushed: Arc<AtomicBool>,
    reporter: Option<thread::JoinHandle<()>>,
    rate: u32,
}

impl Playback {
    pub(super) fn start(
        app: &AppHandle,
        source: OutputSource,
        stopped: Arc<AtomicBool>,
    ) -> Result<Self, String> {
        Self::start_with_ref(app, source, stopped, Arc::default(), None)
    }

    pub(super) fn start_with_ref(
        app: &AppHandle,
        source: OutputSource,
        stopped: Arc<AtomicBool>,
        hushed: Arc<AtomicBool>,
        played_ref: Option<Arc<Mutex<Played>>>,
    ) -> Result<Self, String> {
        let device = cpal::default_host()
            .default_output_device()
            .ok_or("Nie znaleziono głośnika")?;
        let format = device
            .default_output_config()
            .map_err(|e| format!("Brak konfiguracji głośnika: {e}"))?;
        let config: StreamConfig = format.clone().into();
        let queue = Arc::new(Mutex::new(OutputQueue::default()));
        let failed = Arc::new(AtomicBool::new(false));
        let (sender, receiver) = mpsc::sync_channel(64);
        let output = Output {
            queue: queue.clone(),
            stopped: stopped.clone(),
            hushed: hushed.clone(),
            failed: failed.clone(),
            meter: sender,
            played_ref,
        };
        let stream = match format.sample_format() {
            SampleFormat::F32 => output.open::<f32>(&device, &config),
            SampleFormat::I16 => output.open::<i16>(&device, &config),
            SampleFormat::U16 => output.open::<u16>(&device, &config),
            other => return Err(format!("Nieobsługiwany format głośnika: {other}")),
        }?;
        stream.play().map_err(|e| e.to_string())?;

        static NEXT_STREAM_ID: AtomicU32 = AtomicU32::new(1);
        let stream_id = NEXT_STREAM_ID.fetch_add(1, Ordering::Relaxed);
        let app = app.clone();
        let cancelled = stopped.clone();
        let output_failed = failed.clone();
        let reporter = thread::Builder::new()
            .name("voice-output-meter".into())
            .spawn(move || {
                let ended =
                    || cancelled.load(Ordering::Acquire) || output_failed.load(Ordering::Acquire);
                let emit = |level| {
                    let _ = app.emit_to(
                        "main",
                        "voice://output-level",
                        OutputLevel {
                            source,
                            stream_id,
                            level,
                        },
                    );
                };
                let mut playing = false;
                while !ended() {
                    let frame: MeterFrame = match receiver.recv_timeout(Duration::from_millis(20)) {
                        Ok(frame) => frame,
                        Err(mpsc::RecvTimeoutError::Timeout) => continue,
                        Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    };
                    while !ended() && frame.at > Instant::now() {
                        thread::park_timeout(
                            frame
                                .at
                                .saturating_duration_since(Instant::now())
                                .min(Duration::from_millis(10)),
                        );
                    }
                    if !ended() {
                        if frame.level.is_some() || playing {
                            emit(frame.level);
                        }
                        playing = frame.level.is_some();
                    }
                }
                if playing {
                    emit(None);
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(Self {
            queue,
            stream: Some(stream),
            failed,
            hushed,
            reporter: Some(reporter),
            rate: config.sample_rate,
        })
    }

    pub(super) fn push_pcm16_le(&self, bytes: &[u8], src_rate: u32) {
        let samples = decode_pcm16_le(bytes);
        self.push_f32(&samples, src_rate);
    }

    /// Streams mono `f32` PCM samples directly into the active output device (resampling if needed).
    pub(super) fn push_f32(&self, samples: &[f32], src_rate: u32) {
        if samples.is_empty() || src_rate == 0 {
            return;
        }
        let samples = resample(samples, src_rate, self.rate);
        let mut queue = self.queue.lock().unwrap();
        queue.samples.extend(samples);
        // Keep a bounded latency buffer for streamed speech.
        let excess = queue.samples.len().saturating_sub(self.rate as usize * 12);
        queue.samples.drain(..excess);
    }

    /// Like `push_f32`, but keeps every sample: a local voice can generate a
    /// whole answer faster than it plays, or while playback is hushed.
    pub(super) fn push_whole_f32(&self, samples: &[f32], src_rate: u32) {
        if samples.is_empty() || src_rate == 0 {
            return;
        }
        let samples = resample(samples, src_rate, self.rate);
        self.queue.lock().unwrap().samples.extend(samples);
    }

    /// Immediately drops all queued output audio so an interrupted reply stops without a tail.
    pub(super) fn clear(&self) {
        let mut queue = self.queue.lock().unwrap();
        queue.samples.clear();
        queue.last_sample_end = None;
    }

    pub(super) fn wait_until_played(&self, current: impl Fn() -> bool) -> Result<(), String> {
        while current() {
            if self.failed.load(Ordering::Acquire) {
                return Err("Odtwarzanie głosu zostało przerwane przez urządzenie audio".into());
            }
            if !self.hushed.load(Ordering::Acquire) {
                let queue = self.queue.lock().unwrap();
                if queue.samples.is_empty()
                    && queue
                        .last_sample_end
                        .is_none_or(|end| end <= Instant::now())
                {
                    break;
                }
            }
            thread::sleep(Duration::from_millis(10));
        }
        Ok(())
    }
}

impl Drop for Playback {
    fn drop(&mut self) {
        drop(self.stream.take());
        self.failed.store(true, Ordering::Release);
        if let Some(reporter) = self.reporter.take() {
            reporter.thread().unpark();
            let _ = reporter.join();
        }
    }
}

struct Output {
    queue: Arc<Mutex<OutputQueue>>,
    stopped: Arc<AtomicBool>,
    hushed: Arc<AtomicBool>,
    failed: Arc<AtomicBool>,
    meter: SyncSender<MeterFrame>,
    played_ref: Option<Arc<Mutex<Played>>>,
}

impl Output {
    fn open<T>(self, device: &cpal::Device, config: &StreamConfig) -> Result<cpal::Stream, String>
    where
        T: SizedSample + FromSample<f32>,
    {
        let rate = config.sample_rate;
        let channels = usize::from(config.channels);
        let mut meter = Meter::new(rate);
        let failed = self.failed;
        device
            .build_output_stream(
                config,
                move |data: &mut [T], info| {
                    let ts = info.timestamp();
                    let start = Instant::now()
                        + ts.playback.duration_since(&ts.callback).unwrap_or_default();
                    let mut queue = self.queue.lock().unwrap();
                    if self.stopped.load(Ordering::Acquire) {
                        queue.samples.clear();
                    }
                    let hushed = self.hushed.load(Ordering::Acquire);
                    fill(data, channels, &mut queue, start, &mut meter, hushed, |frame| {
                        if let (Some(level), Some(played)) = (frame.level, &self.played_ref)
                            && let Ok(mut guard) = played.try_lock()
                        {
                            guard.push(
                                frame.at + Duration::from_millis(20),
                                Duration::from_millis(20),
                                level,
                            );
                        }
                        let _ = self.meter.try_send(frame);
                    });
                },
                move |_| failed.store(true, Ordering::Release),
                None,
            )
            .map_err(|e| e.to_string())
    }
}

struct Meter {
    rate: u32,
    started_at: Instant,
    squares: f32,
    count: u32,
    playing: bool,
}

impl Meter {
    fn new(rate: u32) -> Self {
        Self {
            rate,
            started_at: Instant::now(),
            squares: 0.0,
            count: 0,
            playing: false,
        }
    }

    fn take_level(&mut self) -> MeterFrame {
        let level = (self.squares / self.count as f32).sqrt().clamp(0.0, 1.0);
        self.squares = 0.0;
        self.count = 0;
        MeterFrame {
            at: self.started_at,
            level: Some(level),
        }
    }
}

fn fill<T: FromSample<f32> + Copy>(
    data: &mut [T],
    channels: usize,
    queue: &mut OutputQueue,
    start: Instant,
    meter: &mut Meter,
    hushed: bool,
    mut emit: impl FnMut(MeterFrame),
) {
    if hushed {
        data.fill(T::from_sample_(0.0));
        if meter.playing {
            if meter.count > 0 {
                emit(meter.take_level());
            }
            emit(MeterFrame {
                at: start,
                level: None,
            });
            meter.playing = false;
        }
        return;
    }
    let count = queue.samples.len().min(data.len() / channels);
    let rate = meter.rate;
    let at = |frame| start + Duration::from_secs_f64(frame as f64 / f64::from(rate));
    let window = (meter.rate / 50).max(1);
    let (audio, silence) = data.split_at_mut(count * channels);
    for (i, frame) in audio.chunks_exact_mut(channels).enumerate() {
        let sample = queue.samples.pop_front().unwrap();
        frame.fill(T::from_sample_(sample));
        if meter.count == 0 {
            meter.started_at = at(i);
        }
        meter.squares += sample * sample;
        meter.count += 1;
        if meter.count == window {
            emit(meter.take_level());
        }
    }
    if count > 0 {
        queue.last_sample_end = Some(at(count));
        meter.playing = true;
    }
    silence.fill(T::from_sample_(0.0));
    if !silence.is_empty() && meter.playing {
        if meter.count > 0 {
            emit(meter.take_level());
        }
        emit(MeterFrame {
            at: at(count),
            level: None,
        });
        meter.playing = false;
    }
}

pub(super) fn play_samples_with_ref(
    app: &AppHandle,
    samples: &[f32],
    rate: u32,
    hushed: Arc<AtomicBool>,
    played_ref: Option<Arc<Mutex<Played>>>,
    current: impl Fn() -> bool,
) -> Result<(), String> {
    if samples.is_empty() || rate == 0 || !current() {
        return Ok(());
    }
    let player = Playback::start_with_ref(app, OutputSource::Tts, Arc::default(), hushed, played_ref)?;
    let samples = resample(samples, rate, player.rate);
    player.queue.lock().unwrap().samples.extend(samples);
    player.wait_until_played(current)
}

pub(super) fn play_wav_with_ref(
    app: &AppHandle,
    path: &Path,
    hushed: Arc<AtomicBool>,
    played_ref: Option<Arc<Mutex<Played>>>,
    current: impl Fn() -> bool,
) -> Result<(), String> {
    let (samples, rate) = decode_wav(path)?;
    play_samples_with_ref(app, &samples, rate, hushed, played_ref, current)
}

/// Pure name heuristic for detecting headphones/headsets across macOS, Windows and Linux.
/// Returns `false` when ambiguous (speakers, HDMI, unknown USB) so echo protection stays active.
pub(super) fn device_name_looks_like_headphones(name: &str) -> bool {
    let lower = name.to_lowercase();
    if [
        "speaker",
        "głośnik",
        "glosnik",
        "display",
        "hdmi",
        "monitor",
        "macbook",
        "imac",
        "soundbar",
    ]
    .iter()
    .any(|bad| lower.contains(bad))
    {
        return false;
    }
    [
        "headphone",
        "headset",
        "airpods",
        "earpods",
        "earbud",
        "słuchawk",
        "sluchawk",
        "buds",
        "beats",
        "shokz",
        "jabra",
        "quietcomfort",
        "qc35",
        "qc45",
        "wh-1000",
        "wf-1000",
        "sennheiser",
        "hyperx",
        "steelseries",
        "plantronics",
        "poly ",
        "ath-m",
        "dt 770",
        "dt 990",
        "hd 600",
        "hd 650",
    ]
    .iter()
    .any(|kw| lower.contains(kw))
}

#[cfg(target_os = "macos")]
fn macos_output_is_headphones() -> Option<bool> {
    use std::ffi::c_void;
    #[repr(C)]
    struct Address {
        selector: u32,
        scope: u32,
        element: u32,
    }
    #[link(name = "CoreAudio", kind = "framework")]
    unsafe extern "C" {
        fn AudioObjectGetPropertyData(
            object: u32,
            at: *const Address,
            qualifier: u32,
            q: *const c_void,
            size: *mut u32,
            out: *mut c_void,
        ) -> i32;
    }
    const SYSTEM: u32 = 1;
    const DEFAULT_OUT: Address = Address {
        selector: u32::from_be_bytes(*b"dOut"),
        scope: u32::from_be_bytes(*b"glob"),
        element: 0,
    };
    const DATA_SOURCE: Address = Address {
        selector: u32::from_be_bytes(*b"ssrc"),
        scope: u32::from_be_bytes(*b"outp"),
        element: 0,
    };
    let mut device: u32 = 0;
    let mut size = size_of::<u32>() as u32;
    // SAFETY: `device` is a plain `u32` buffer matching `size`.
    let code = unsafe {
        AudioObjectGetPropertyData(
            SYSTEM,
            &DEFAULT_OUT,
            0,
            std::ptr::null(),
            &mut size,
            (&raw mut device).cast(),
        )
    };
    if code != 0 || device == 0 {
        return None;
    }
    let mut source: u32 = 0;
    let mut src_size = size_of::<u32>() as u32;
    // SAFETY: `source` is a plain `u32` buffer matching `src_size`.
    let code = unsafe {
        AudioObjectGetPropertyData(
            device,
            &DATA_SOURCE,
            0,
            std::ptr::null(),
            &mut src_size,
            (&raw mut source).cast(),
        )
    };
    if code == 0 {
        if source == u32::from_be_bytes(*b"hdpn") {
            return Some(true);
        }
        if source == u32::from_be_bytes(*b"ispk") {
            return Some(false);
        }
    }
    None
}

/// True when the system's default output device is headphones/headset (zero acoustic echo).
pub(super) fn output_is_headphones() -> bool {
    #[cfg(target_os = "macos")]
    if let Some(exact) = macos_output_is_headphones() {
        return exact;
    }
    cpal::default_host()
        .default_output_device()
        .and_then(|d| d.description().ok())
        .is_some_and(|desc| device_name_looks_like_headphones(desc.name()))
}

/// The voice for a phone call: the pieces of one reply as one stream at 16 kHz.
/// Tones above 8 kHz are filtered out first; dropping samples alone folds them back as a metallic distortion.
pub(crate) struct CallResampler {
    rate: u32,
    /// Input around the next output sample; `start` is the place of its first sample in the whole stream.
    kept: Vec<f32>,
    start: usize,
    done: usize,
}

impl CallResampler {
    const TO: u32 = 16_000;

    pub(crate) fn new() -> Self {
        Self { rate: 0, kept: Vec::new(), start: 0, done: 0 }
    }

    pub(crate) fn push_wav(&mut self, path: &Path) -> Result<Vec<f32>, String> {
        let (samples, rate) = decode_wav(path)?;
        Ok(self.push_f32(&samples, rate))
    }

    pub(crate) fn push_f32(&mut self, samples: &[f32], rate: u32) -> Vec<f32> {
        let mut out = Vec::new();
        if rate != self.rate {
            out = self.finish();
            *self = Self { rate, ..Self::new() };
        }
        self.kept.extend_from_slice(samples);
        out.extend(self.produce(false));
        out
    }

    /// The last samples, which waited for what follows them.
    pub(crate) fn finish(&mut self) -> Vec<f32> {
        self.produce(true)
    }

    fn produce(&mut self, last: bool) -> Vec<f32> {
        if self.rate == 0 { return Vec::new(); }
        if self.rate == Self::TO { return std::mem::take(&mut self.kept); }
        let ratio = f64::from(self.rate) / f64::from(Self::TO);
        // The band kept, as a part of the input rate, and the reach of the filter to each side.
        let band = 0.94 * (1.0 / ratio).min(1.0);
        let reach = 24.0 / band;
        let end = self.start + self.kept.len();
        let mut out = Vec::new();
        loop {
            let at = self.done as f64 * ratio;
            if at >= end as f64 || (!last && at + reach >= end as f64) { break; }
            let from = ((at - reach).ceil().max(0.0) as usize).max(self.start);
            let to = ((at + reach).floor() as usize + 1).min(end);
            let (mut sum, mut weights) = (0.0, 0.0);
            for i in from..to {
                let x = i as f64 - at;
                let sinc = if x.abs() < 1e-9 { 1.0 } else { (std::f64::consts::PI * band * x).sin() / (std::f64::consts::PI * band * x) };
                let weight = sinc * (0.5 + 0.5 * (std::f64::consts::PI * x / reach).cos());
                sum += f64::from(self.kept[i - self.start]) * weight;
                weights += weight;
            }
            out.push((sum / weights) as f32);
            self.done += 1;
        }
        let needed = ((self.done as f64 * ratio - reach).floor().max(0.0) as usize).clamp(self.start, end);
        self.kept.drain(..needed - self.start);
        self.start = needed;
        out
    }
}

fn decode_wav(path: &Path) -> Result<(Vec<f32>, u32), String> {
    let mut wav = hound::WavReader::open(path).map_err(|e| e.to_string())?;
    let spec = wav.spec();
    let channels = usize::from(spec.channels);
    if channels == 0 || spec.sample_rate == 0 {
        return Err("Nieprawidłowy format nagrania Reverb".into());
    }
    let samples = match spec.sample_format {
        hound::SampleFormat::Float => wav.samples::<f32>().collect::<Result<Vec<_>, _>>(),
        hound::SampleFormat::Int => {
            let full_scale = 2.0_f32.powi(i32::from(spec.bits_per_sample) - 1);
            wav.samples::<i32>()
                .map(|sample| sample.map(|value| value as f32 / full_scale))
                .collect()
        }
    }
    .map_err(|e| e.to_string())?;
    let mono = samples
        .chunks_exact(channels)
        .map(|frame| {
            let sample = frame.iter().sum::<f32>() / f32::from(spec.channels);
            if sample.is_finite() {
                sample.clamp(-1.0, 1.0)
            } else {
                0.0
            }
        })
        .collect();
    Ok((mono, spec.sample_rate))
}

fn decode_pcm16_le(bytes: &[u8]) -> Vec<f32> {
    bytes
        .chunks_exact(2)
        .map(|pair| f32::from(i16::from_le_bytes([pair[0], pair[1]])) / 32768.0)
        .collect()
}

pub fn resample(input: &[f32], from: u32, to: u32) -> Vec<f32> {
    if from == 0 || to == 0 || input.is_empty() {
        return Vec::new();
    }
    if from == to {
        return input.to_vec();
    }
    let count = input.len() * to as usize / from as usize;
    (0..count)
        .map(|i| {
            let src = i * from as usize / to as usize;
            input[src.min(input.len() - 1)]
        })
        .collect()
}

pub fn f32_to_pcm16_le(samples: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(samples.len() * 2);
    for s in samples {
        let v = (s.clamp(-1.0, 1.0) * 32767.0) as i16;
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_voice_of_a_call_keeps_its_tones_and_gets_no_false_ones() {
        let tone = |hz: f32| -> Vec<f32> { (0..24_000).map(|i| (i as f32 / 24_000.0 * hz * std::f32::consts::TAU).sin() * 0.5).collect() };
        let whole = |input: &[f32], piece: usize| -> Vec<f32> {
            let mut r = CallResampler::new();
            let mut out: Vec<f32> = input.chunks(piece).flat_map(|p| r.push_f32(p, 24_000)).collect();
            out.extend(r.finish());
            out
        };
        let power = |s: &[f32]| s[200..s.len() - 200].iter().map(|v| v * v).sum::<f32>() / (s.len() - 400) as f32;
        let speech = whole(&tone(1_000.0), 24_000);
        assert_eq!(speech.len(), 16_000);
        assert!((power(&speech) - 0.125).abs() < 0.002, "{}", power(&speech));
        assert!(power(&whole(&tone(10_000.0), 24_000)) < 1e-5, "a tone above 8 kHz must not come back as another one");
        assert!(power(&resample(&tone(10_000.0), 24_000, 16_000)) > 0.1, "which is what dropping samples does");
        let pieces = whole(&tone(1_000.0), 1_777);
        assert_eq!(pieces.len(), speech.len());
        assert!(pieces.iter().zip(&speech).all(|(a, b)| (a - b).abs() < 1e-5), "no seam between pieces");
    }

    #[test]
    fn resample_halves_length_when_rate_halves() {
        let input: Vec<f32> = (0..8).map(|i| i as f32).collect();
        let out = resample(&input, 16_000, 8_000);
        assert_eq!(out.len(), 4);
    }

    #[test]
    fn meters_pcm_at_its_output_time_including_quiet_and_silent_windows() {
        let start = Instant::now();
        let mut meter = Meter::new(100);
        let mut queue = OutputQueue::default();
        let mut levels = Vec::new();
        let mut stereo = [f32::NAN; 14];
        queue.samples.extend([0.0, 0.0, -0.5, 0.5, 0.25, -0.25]);
        fill(&mut stereo, 2, &mut queue, start, &mut meter, false, |frame| {
            levels.push((frame.at - start, frame.level));
        });
        assert_eq!(
            stereo,
            [
                0.0, 0.0, 0.0, 0.0, -0.5, -0.5, 0.5, 0.5, 0.25, 0.25, -0.25, -0.25, 0.0, 0.0
            ]
        );
        assert_eq!(
            levels,
            [
                (Duration::ZERO, Some(0.0)),
                (Duration::from_millis(20), Some(0.5)),
                (Duration::from_millis(40), Some(0.25)),
                (Duration::from_millis(60), None),
            ]
        );
        assert_eq!(
            queue.last_sample_end,
            Some(start + Duration::from_millis(60))
        );
        fill(&mut stereo, 2, &mut queue, start, &mut meter, false, |_| {
            panic!("an empty output stream should stay quiet")
        });
    }

    #[test]
    fn partial_window_crosses_callbacks_and_drains_at_the_last_sample() {
        let start = Instant::now();
        let mut meter = Meter::new(100);
        let mut queue = OutputQueue::default();
        let mut levels = Vec::new();
        queue.samples.extend([0.5, -0.5, 0.25]);
        let mut single = [0i16; 1];
        fill(&mut single, 1, &mut queue, start, &mut meter, false, |_| {
            panic!("the RMS window is still filling")
        });
        assert_eq!(single, [16_384]);
        let mut rest = [0i16; 3];
        fill(
            &mut rest,
            1,
            &mut queue,
            start + Duration::from_millis(10),
            &mut meter,
            false,
            |frame| {
                levels.push((frame.at - start, frame.level));
            },
        );
        assert_eq!(rest, [-16_384, 8_192, 0]);
        assert_eq!(
            levels,
            [
                (Duration::ZERO, Some(0.5)),
                (Duration::from_millis(20), Some(0.25)),
                (Duration::from_millis(30), None),
            ]
        );
    }

    #[test]
    fn reverb_wav_and_cloud_pcm_produce_the_same_resampled_audio() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("speech.wav");
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: 24_000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let frame = [0i16, -8192, 16384, -32768];
        let mut wav = hound::WavWriter::create(&path, spec).unwrap();
        for sample in frame {
            wav.write_sample(sample).unwrap();
        }
        wav.finalize().unwrap();
        let (samples, rate) = decode_wav(&path).unwrap();
        let bytes: Vec<_> = frame.into_iter().flat_map(i16::to_le_bytes).collect();
        assert_eq!(
            resample(&samples, rate, 48_000),
            resample(&decode_pcm16_le(&bytes), 24_000, 48_000)
        );
        assert_eq!(samples, [0.0, -0.25, 0.5, -1.0]);
    }

    #[test]
    fn hushed_playback_outputs_silence_without_draining_queue_and_detects_headphones() {
        let start = Instant::now();
        let mut meter = Meter::new(100);
        let mut queue = OutputQueue::default();
        queue.samples.extend([0.5, -0.5, 0.25]);
        let mut buf = [1.0f32; 4];
        fill(&mut buf, 1, &mut queue, start, &mut meter, true, |_| {});
        assert_eq!(buf, [0.0, 0.0, 0.0, 0.0]);
        assert_eq!(queue.samples.len(), 3, "hushed playback preserves queued samples for resume");

        assert!(device_name_looks_like_headphones("AirPods Pro"));
        assert!(device_name_looks_like_headphones("External Headphones"));
        assert!(device_name_looks_like_headphones("Słuchawki (WH-1000XM5)"));
        assert!(!device_name_looks_like_headphones("MacBook Pro Speakers"));
        assert!(!device_name_looks_like_headphones("Studio Display Speakers"));
        assert!(!device_name_looks_like_headphones("HDMI Audio"));
    }
}
