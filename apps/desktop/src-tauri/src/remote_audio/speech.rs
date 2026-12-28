//! The voice of Desk in a call. It can go quiet while someone makes a sound, and then either ends, because there were
//! words, or goes on from where it stopped, because it was only a noise.

use super::cut_in::{CutIn, Found, Played};
use super::{FRAME_SAMPLES, OutFrame, SAMPLE_RATE, TAG_AUDIO_DOWN, TAG_SPEECH_END, encode_adpcm, send_event};
use serde_json::json;
use std::collections::VecDeque;
use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;

/// The way to the phone and what it keeps in its buffer.
pub(super) const PLAYBACK_DELAY: Duration = super::cut_in::PLAYBACK_DELAY;
/// How much sound may wait on the phone, for a short trouble of the network.
const SENT_AHEAD: Duration = Duration::from_millis(600);
/// The noise that made Desk go quiet covered this much of its voice: it is said again.
const REWIND: Duration = Duration::from_millis(400);
/// A noise without words, such as a television, keeps Desk quiet for so long at most.
pub(super) const HOLD_LIMIT: Duration = Duration::from_secs(20);
/// After its last word Desk can still come back from the phone.
const ECHO_TAIL: Duration = super::cut_in::ECHO_TAIL;

struct Frame {
    adpcm: Vec<u8>,
    samples: usize,
    level: f32,
}

struct State {
    /// Every answer is a speech of its own; whoever still reads an older one is not heard any more.
    speech: u64,
    open: bool,
    /// The phone was told about this speech, so it shows that Desk speaks.
    told: bool,
    /// Some of it went to the phone as sound.
    sounded: bool,
    /// Named in every frame of sound. The phone throws away what waits in its buffer when a higher one comes.
    generation: u32,
    seq: u32,
    step: u8,
    queue: VecDeque<Frame>,
    /// What the phone may still have to play, with the moment each frame ends.
    sent: VecDeque<(Instant, Frame)>,
    played: Played,
    /// Sound is sent faster than it plays: it is heard until then, not until the last frame is sent.
    ends: Instant,
    /// Someone makes a sound now, and sentences that wait to be recognized.
    hearing: bool,
    waiting: usize,
    held: Option<Instant>,
}

/// What `cut` ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Cut {
    pub speech: u64,
    pub open: bool,
    pub told: bool,
    pub sounded: bool,
}

pub(super) struct Voice {
    state: Mutex<State>,
    changed: Condvar,
    out: mpsc::Sender<OutFrame>,
}

impl State {
    fn quiet(&self, now: Instant) -> bool {
        self.held.is_some_and(|since| now.saturating_duration_since(since) < HOLD_LIMIT)
    }

    fn sounding(&self, now: Instant) -> bool {
        !self.quiet(now) && (now < self.ends + ECHO_TAIL || self.open && !self.queue.is_empty())
    }

    fn payload(&mut self, adpcm: &[u8]) -> Vec<u8> {
        let mut payload = Vec::with_capacity(8 + adpcm.len());
        payload.extend_from_slice(&self.generation.to_be_bytes());
        payload.extend_from_slice(&self.seq.to_be_bytes());
        payload.extend_from_slice(adpcm);
        self.seq = self.seq.wrapping_add(1);
        payload
    }

    /// Quiet from now on, also what the phone has in its buffer. What it has not played goes back to the queue.
    fn hush(&mut self, now: Instant, out: &mpsc::Sender<OutFrame>) {
        if !self.open || now >= self.ends {
            return;
        }
        while let Some((_, frame)) = self.sent.pop_back_if(|(ends, _)| *ends + REWIND > now) {
            self.queue.push_front(frame);
        }
        self.sent.clear();
        self.played.cut(now);
        self.ends = now;
        self.generation = self.generation.wrapping_add(1);
        // The phone hears of it as of sound: an app that knows only an interruption would stop showing the answer.
        let silence = encode_adpcm(&[0; FRAME_SAMPLES], &mut 0);
        let payload = self.payload(&silence);
        let _ = out.try_send(OutFrame { tag: TAG_AUDIO_DOWN, payload });
    }

    fn hold(&mut self, now: Instant, out: &mpsc::Sender<OutFrame>) {
        if !self.hearing && self.waiting == 0 {
            self.held = None;
        } else if self.held.is_none() {
            self.held = Some(now);
            self.hush(now, out);
        }
    }

    /// False: the phone cannot take it now.
    fn send_next(&mut self, now: Instant, out: &mpsc::Sender<OutFrame>) -> bool {
        let Ok(place) = out.try_reserve() else { return false };
        let Some(frame) = self.queue.pop_front() else { return true };
        let length = Duration::from_secs_f64(frame.samples as f64 / f64::from(SAMPLE_RATE));
        self.ends = self.ends.max(now + PLAYBACK_DELAY) + length;
        self.played.push(self.ends, length, frame.level);
        let payload = self.payload(&frame.adpcm);
        place.send(OutFrame { tag: TAG_AUDIO_DOWN, payload });
        while self.sent.pop_front_if(|(ends, _)| *ends + REWIND <= now).is_some() {}
        self.sent.push_back((self.ends, frame));
        (self.told, self.sounded) = (true, true);
        true
    }
}

impl Voice {
    pub fn new(out: mpsc::Sender<OutFrame>) -> Self {
        let now = Instant::now();
        Self {
            state: Mutex::new(State {
                speech: 0, open: false, told: false, sounded: false, generation: 1, seq: 0, step: 0,
                queue: VecDeque::new(), sent: VecDeque::new(), played: Played::default(), ends: now, hearing: false, waiting: 0, held: None,
            }),
            changed: Condvar::new(),
            out,
        }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap()
    }

    /// Both native players discard generations older than the last live interruption.
    pub fn resume_after(&self, generation: u32) {
        self.state().generation = generation;
    }

    /// Starts a new answer. While someone makes a sound it waits with its first word.
    pub fn begin(&self) -> u64 {
        let mut s = self.state();
        s.speech += 1;
        s.generation = s.generation.wrapping_add(1);
        (s.open, s.told, s.sounded, s.step) = (true, false, false, 0);
        s.queue.clear();
        s.sent.clear();
        self.changed.notify_all();
        s.speech
    }

    /// The phone shows this answer already.
    pub fn tell(&self, speech: u64) {
        let mut s = self.state();
        if s.speech == speech && s.open {
            s.told = true;
        }
    }

    pub fn current(&self, speech: u64) -> bool {
        let s = self.state();
        s.speech == speech && s.open
    }

    /// An answer is being said, or waits to be.
    pub fn open(&self) -> bool {
        self.state().open
    }

    /// Ends whatever is being said or prepared.
    pub fn cut(&self) -> Cut {
        let mut s = self.state();
        let cut = Cut { speech: s.speech, open: s.open, told: s.open && s.told, sounded: s.open && s.sounded };
        s.speech += 1;
        s.open = false;
        // The phone counts an interruption too, and one more when the person taps.
        s.generation = s.generation.wrapping_add(2);
        s.queue.clear();
        s.sent.clear();
        let now = Instant::now();
        s.played.cut(now);
        s.ends = s.ends.min(now);
        if s.held.is_some() {
            s.held = Some(now);
        }
        self.changed.notify_all();
        cut
    }

    /// Ends one answer that could not be read.
    pub fn close(&self, speech: u64) {
        let mut s = self.state();
        if s.speech == speech {
            s.open = false;
            s.queue.clear();
            self.changed.notify_all();
        }
    }

    /// Says a piece of an answer (20 ms at most) once its turn comes. False: this answer is over.
    pub fn say(&self, speech: u64, pcm: &[i16], allowed: &dyn Fn() -> bool) -> bool {
        {
            let mut s = self.state();
            if s.speech != speech || !s.open {
                return false;
            }
            let adpcm = encode_adpcm(pcm, &mut s.step);
            let level = (pcm.iter().map(|s| (f32::from(*s) / 32768.0).powi(2)).sum::<f32>() / pcm.len().max(1) as f32).sqrt();
            s.queue.push_back(Frame { adpcm, samples: pcm.len(), level });
        }
        self.drain(speech, allowed)
    }

    /// Sends what waits. Sound sent far ahead would hold back what comes after it: an interruption, the check of the
    /// connection, the voice from the phone.
    pub fn drain(&self, speech: u64, allowed: &dyn Fn() -> bool) -> bool {
        loop {
            if !allowed() {
                return false;
            }
            let mut s = self.state();
            if s.speech != speech || !s.open {
                return false;
            }
            loop {
                if s.queue.is_empty() {
                    return true;
                }
                let now = Instant::now();
                if s.quiet(now) || s.ends > now + PLAYBACK_DELAY + SENT_AHEAD {
                    break;
                }
                if !s.sounded {
                    send_event(&self.out, json!({ "kind": "speaking", "gen": s.generation }));
                }
                if !s.send_next(now, &self.out) {
                    break;
                }
            }
            drop(self.changed.wait_timeout(s, Duration::from_millis(10)).unwrap());
        }
    }

    /// Says the rest and waits until the phone has played it: until then the person can interrupt, and Desk must not
    /// answer its own voice.
    pub fn finish(&self, speech: u64, allowed: &dyn Fn() -> bool) {
        while self.drain(speech, allowed) {
            let generation = self.state().generation;
            let _ = self.out.blocking_send(OutFrame { tag: TAG_SPEECH_END, payload: generation.to_be_bytes().to_vec() });
            loop {
                if !allowed() {
                    return;
                }
                let mut s = self.state();
                if s.speech != speech || !s.open {
                    return;
                }
                // A noise at the very end put something back.
                if !s.queue.is_empty() {
                    break;
                }
                if Instant::now() >= s.ends {
                    s.open = false;
                    send_event(&self.out, json!({ "kind": "listening" }));
                    return;
                }
                drop(self.changed.wait_timeout(s, Duration::from_millis(20)).unwrap());
            }
        }
    }

    /// The phone plays the voice of Desk now, or it may still come back from there.
    #[cfg(test)]
    pub fn sounding(&self) -> bool {
        self.state().sounding(Instant::now())
    }

    /// A block of sound from the phone, when Desk can be in it: is there someone else? `None`: Desk is quiet.
    #[cfg_attr(not(feature = "voice"), allow(dead_code))]
    pub fn listen_over(&self, ear: &mut CutIn, block: &[f32; 1024]) -> Option<Option<Found>> {
        let (s, now) = (self.state(), Instant::now());
        s.sounding(now).then(|| ear.hear(*block, &s.played, now))
    }

    /// Someone makes a sound, or stopped.
    pub fn hear(&self, hearing: bool) {
        let mut s = self.state();
        if s.hearing != hearing {
            s.hearing = hearing;
            s.hold(Instant::now(), &self.out);
            self.changed.notify_all();
        }
    }

    /// A sentence goes to be recognized, and `recognized` when that is done and its words are taken care of.
    pub fn recognizing(&self) {
        let mut s = self.state();
        s.waiting += 1;
        s.hold(Instant::now(), &self.out);
    }

    pub fn recognized(&self) {
        let mut s = self.state();
        s.waiting = s.waiting.saturating_sub(1);
        s.hold(Instant::now(), &self.out);
        self.changed.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    const FOREVER: Duration = Duration::from_secs(30);

    fn voice() -> (Arc<Voice>, mpsc::Receiver<OutFrame>) {
        let (tx, rx) = mpsc::channel(256);
        (Arc::new(Voice::new(tx)), rx)
    }

    fn tone(amp: i16) -> Vec<i16> {
        vec![amp; FRAME_SAMPLES]
    }

    /// Generation and first sample of every frame of sound sent so far.
    fn heard(rx: &mut mpsc::Receiver<OutFrame>) -> Vec<(u32, i16)> {
        std::iter::from_fn(|| rx.try_recv().ok())
            .filter(|frame| frame.tag == TAG_AUDIO_DOWN)
            .map(|frame| (u32::from_be_bytes(frame.payload[..4].try_into().unwrap()), i16::from_le_bytes(frame.payload[8..10].try_into().unwrap())))
            .collect()
    }

    #[test]
    fn desk_speaks_until_the_phone_has_played_everything() {
        let (voice, mut rx) = voice();
        let speech = voice.begin();
        let start = Instant::now();
        for _ in 0..20 {
            assert!(voice.say(speech, &tone(1), &|| true));
        }
        assert!(voice.state().ends >= start + PLAYBACK_DELAY + Duration::from_millis(400));
        assert!(voice.sounding(), "sent, and still playing on the phone");
        voice.state().ends = Instant::now() + FOREVER;
        let ending = std::thread::spawn({
            let voice = voice.clone();
            move || voice.finish(speech, &|| true)
        });
        while rx.blocking_recv().unwrap().tag != TAG_SPEECH_END {}
        assert!(voice.current(speech));
        assert_eq!(voice.cut(), Cut { speech, open: true, told: true, sounded: true });
        ending.join().unwrap();
        assert!(rx.try_recv().is_err(), "an interrupted voice does not report its end");
        assert!(!voice.say(speech, &tone(1), &|| true), "and says nothing more");
    }

    #[test]
    fn a_noise_quiets_the_phone_and_then_the_voice_goes_on_from_there() {
        let (voice, mut rx) = voice();
        let speech = voice.begin();
        for amp in 1..=30 {
            assert!(voice.say(speech, &tone(amp), &|| true)); // 600 ms, all of it still on the phone
        }
        let before = heard(&mut rx);
        assert_eq!(before.len(), 30);
        voice.hear(true);
        assert!(!voice.sounding());
        let hush = heard(&mut rx);
        assert_eq!(hush, [(before[0].0 + 1, 0)], "a higher generation empties the buffer of the phone");
        voice.recognizing();
        voice.hear(false);
        assert!(!voice.sounding(), "until it is known what that was");
        voice.recognized();
        assert!(voice.drain(speech, &|| true));
        let again = heard(&mut rx);
        assert_eq!(again.last().unwrap().1, 30);
        assert!(again.iter().map(|(_, amp)| *amp).eq(again[0].1..=30), "nothing is left out: {again:?}");
        assert!(again.iter().all(|(generation, _)| *generation == hush[0].0));
        assert!(voice.sounding());
    }

    #[test]
    fn a_noise_that_never_ends_does_not_silence_desk() {
        let (voice, mut rx) = voice();
        voice.hear(true);
        let speech = voice.begin();
        let saying = std::thread::spawn({
            let voice = voice.clone();
            move || voice.say(speech, &tone(7), &|| true)
        });
        while voice.state().queue.is_empty() {
            std::thread::yield_now();
        }
        assert_eq!(heard(&mut rx), [], "an answer waits with its first word");
        voice.state().held = Instant::now().checked_sub(HOLD_LIMIT);
        assert!(saying.join().unwrap());
        assert_eq!(heard(&mut rx).len(), 1);
        assert!(voice.sounding());
    }

    #[test]
    fn a_closed_connection_ends_a_voice_that_waits() {
        let (voice, _rx) = voice();
        voice.hear(true);
        let speech = voice.begin();
        assert!(!voice.say(speech, &tone(7), &|| false));
    }
}
