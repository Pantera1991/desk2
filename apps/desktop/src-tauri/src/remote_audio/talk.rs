//! The talk itself: what was said goes to the agent as a request, and what is said while it works changes that request.
//! One thread listens, so words keep their order; another one runs the turn and reads its answer.
//!
//! The work lock is taken before the one of the voice, and neither is held while the bridge is called.

use super::speech::Voice;
use super::{FRAME_SAMPLES, OutFrame, completed_sentences, f32_to_i16, send_event};
use crate::remote::{Added, Core, added_words};
use serde_json::json;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, mpsc as channel};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;

/// Sentences that may wait to be recognized. There are more only when recognition stands still.
pub(super) const WAITING_SENTENCES: usize = 8;

/// Something said, before it is known what.
pub(super) struct Sentence {
    pub audio: Vec<f32>,
    /// It began while Desk talked, and its sound was so much like Desk's own (1 at most).
    pub over_desk: Option<f32>,
    /// Milliseconds from first loud cut-in block to phone hush when this sentence interrupted Desk.
    pub cut_in_quiet_ms: Option<u32>,
    /// Set to `true` when call voice consent/choice changes mid-flight so stale audio is not sent to OpenAI.
    pub stt_cancel: Arc<AtomicBool>,
    /// Phone-side speech recognition sentence id when `ears` tracked this sentence.
    #[cfg(feature = "voice")]
    pub heard: Option<u32>,
    /// Monotonic timestamp when end-of-speech was detected by VAD.
    pub ended_at: Instant,
}

/// Captures local-only stage durations for one reply turn (no transcript text, no audio).
struct TimingProbe {
    route: &'static str,
    speech_end: Instant,
    recognized_at: Instant,
    first_reply: Mutex<Option<Instant>>,
    recorded: AtomicBool,
}

impl TimingProbe {
    fn new(route: &'static str, speech_end: Instant, recognized_at: Instant) -> Arc<Self> {
        Arc::new(Self {
            route,
            speech_end,
            recognized_at,
            first_reply: Mutex::new(None),
            recorded: AtomicBool::new(false),
        })
    }

    fn mark_reply(&self) {
        let mut guard = self.first_reply.lock().unwrap();
        if guard.is_none() {
            *guard = Some(Instant::now());
        }
    }

    fn mark_audio(&self, core: &Core, call_id: &str) {
        if self.recorded.swap(true, Ordering::AcqRel) {
            return;
        }
        let now = Instant::now();
        let first_reply = self.first_reply.lock().unwrap().unwrap_or(now);
        let to_ms = |d: Duration| d.as_millis().min(u32::MAX as u128) as u32;
        let stt_ms = to_ms(self.recognized_at.saturating_duration_since(self.speech_end));
        let agent_ms = to_ms(first_reply.saturating_duration_since(self.recognized_at));
        let tts_ms = to_ms(now.saturating_duration_since(first_reply));
        let total_ms = to_ms(now.saturating_duration_since(self.speech_end));
        let (agent, model) = core.bridge().call_agent_meta(call_id);
        core.bridge().call_record_timing(crate::call_timings::CallTimingEntry {
            ts: crate::remote::now(),
            route: self.route.into(),
            agent,
            model,
            stt_ms: Some(stt_ms),
            agent_ms: Some(agent_ms),
            tts_ms: Some(tts_ms),
            total_ms,
            kind: None,
        });
    }
}

/// So many of the last texts are compared with what the phone sends back.
const TEXTS_READ: usize = 3;

pub(super) struct Talk {
    core: Arc<Core>,
    policy: Option<tokio::sync::watch::Receiver<u64>>,
    peer: String,
    call_id: String,
    epoch: u64,
    stream_id: u64,
    stream_cancelled: Arc<AtomicBool>,
    external_stt_disabled: Arc<AtomicBool>,
    #[cfg(feature = "voice")]
    ears: Arc<super::ears::Ears>,
    out: mpsc::Sender<OutFrame>,
    pub voice: Voice,
    work: Mutex<Work>,
    changed: Condvar,
    /// The words of the last texts read out.
    read: Mutex<VecDeque<Vec<String>>>,
    /// The last one who seemed to interrupt was Desk itself (true), or there were no words.
    heard_nobody: Mutex<Option<bool>>,
}

#[derive(Default)]
struct Work {
    turn: Option<Turn>,
    /// The speech that reads the last answer.
    answer: Option<u64>,
}

/// One request with everything added to it.
#[derive(Default)]
struct Turn {
    ask: String,
    /// Grows with every addition: what was read out before belongs to an older round.
    round: u64,
    /// The bridge is being told about new words or a stop, so the turn must not be closed yet.
    telling: bool,
    /// Words for which the agent was interrupted, and words that it gets after its turn. Only one of them is in use.
    again: Vec<String>,
    later: Vec<String>,
    stopped: bool,
}

impl Turn {
    /// The answer that comes now is not the one the person waits for.
    fn outdated(&self) -> bool {
        self.telling || self.stopped || !self.again.is_empty() || !self.later.is_empty()
    }

    fn join(&mut self, words: &str) {
        self.ask = format!("{}\n{words}", self.ask);
    }

    /// What to send when a turn of the agent has ended and more was said meanwhile.
    fn next(&mut self, ended_early: bool) -> Option<String> {
        let restart = !self.again.is_empty() && ended_early;
        let words = [std::mem::take(&mut self.again), std::mem::take(&mut self.later)].concat().join("\n");
        if words.is_empty() {
            return None;
        }
        self.round += 1;
        if std::mem::take(&mut self.stopped) {
            self.ask = words;
            return Some(self.ask.clone());
        }
        self.join(&words);
        Some(if restart { self.ask.clone() } else { added_words(&words) })
    }
}

/// How much of an answer was read out while the agent was still writing it.
#[derive(Default)]
struct Reading {
    round: Option<u64>,
    speech: u64,
    sentences: usize,
}

enum Told {
    Ask(String),
    Add,
    Stop,
    Nothing,
}

impl Talk {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        core: Arc<Core>,
        peer: String,
        call_id: String,
        epoch: u64,
        stream_id: u64,
        stream_cancelled: Arc<AtomicBool>,
        external_stt_disabled: Arc<AtomicBool>,
        #[cfg(feature = "voice")] ears: Arc<super::ears::Ears>,
        out: mpsc::Sender<OutFrame>,
    ) -> Arc<Self> {
        let voice = Voice::new(out.clone());
        Arc::new(Self {
            policy: core.bridge().call_voice_changed_rx(),
            core,
            peer,
            call_id,
            epoch,
            stream_id,
            stream_cancelled,
            external_stt_disabled,
            #[cfg(feature = "voice")]
            ears,
            out,
            voice,
            work: Mutex::default(),
            changed: Condvar::new(),
            read: Mutex::default(),
            heard_nobody: Mutex::default(),
        })
    }

    /// The call is still this phone's, and Desk is not locked. Asks the bridge, so it is never called under a lock.
    fn allowed(&self) -> bool {
        !self.out.is_closed()
            && !self.stream_cancelled.load(Ordering::Acquire)
            && self
                .core
                .audio_stream_allowed_for(&self.peer, &self.call_id, self.epoch, self.stream_id)
    }

    /// The thread that listens. It ends when the sender is dropped.
    pub fn listen(self: &Arc<Self>) -> channel::SyncSender<Sentence> {
        let (tx, rx) = channel::sync_channel::<Sentence>(WAITING_SENTENCES);
        let talk = self.clone();
        std::thread::spawn(move || {
            while let Ok(sentence) = rx.recv() {
                #[cfg(feature = "voice")]
                let heard = sentence.heard;
                talk.hear(sentence);
                #[cfg(feature = "voice")]
                talk.ears.discard(heard);
                talk.voice.recognized();
            }
        });
        tx
    }

    /// The first words of a call.
    pub fn greet(&self, text: &str) {
        let speech = self.voice.begin();
        self.voice.tell(speech); // the phone shows them since the call began
        match self.read(speech, text, None) {
            Ok(()) => self.voice.finish(speech, &|| self.allowed()),
            Err(_) => self.cannot_speak(speech),
        }
    }

    /// The person tapped: the answer is not read any further.
    pub fn quiet(&self) {
        let cut = self.voice.cut();
        if cut.open {
            self.core.bridge().call_audio_cancel_tts(&self.call_id);
        }
    }

    pub fn cannot_hear(&self) {
        send_event(&self.out, json!({ "kind": "fallback", "reason": "stt_unavailable" }));
    }

    fn cannot_speak(&self, speech: u64) {
        self.voice.close(speech);
        send_event(&self.out, json!({ "kind": "fallback", "reason": "reverb_unavailable" }));
    }

    /// Once after each time.
    #[cfg_attr(not(feature = "voice"), allow(dead_code))]
    pub fn heard_nobody(&self) -> Option<bool> {
        self.heard_nobody.lock().unwrap().take()
    }

    fn hear(self: &Arc<Self>, sentence: Sentence) {
        if !self.allowed() || sentence.stt_cancel.load(Ordering::Acquire) {
            return;
        }
        let stt_cancel = sentence.stt_cancel;
        let allow_openai_send = || {
            self.allowed()
                && !stt_cancel.load(Ordering::Acquire)
                && !self.external_stt_disabled.load(Ordering::Acquire)
                && self.policy.as_ref().is_none_or(|rx| !rx.has_changed().unwrap_or(true))
                && self.core.bridge().call_voice_allows_openai_for(&self.call_id)
        };
        let mut other_script: Option<String> = None;
        let codex_text = if allow_openai_send() {
            match self
                .core
                .bridge()
                .call_audio_transcribe_codex(&sentence.audio, &allow_openai_send)
            {
                Some(Ok(text)) => {
                    #[cfg(feature = "voice")]
                    let non_latin = crate::voice::native_dictate::other_alphabet(&text);
                    #[cfg(not(feature = "voice"))]
                    let non_latin = false;
                    if non_latin {
                        other_script = Some(text);
                        None
                    } else {
                        Some(text)
                    }
                }
                Some(Err(_)) => {
                    if !self.allowed() || stt_cancel.load(Ordering::Acquire) {
                        return;
                    }
                    // Transition Tier 2 (CodexStt) -> Tier 3 (PhoneEars) -> Tier 4 (LocalWhisper)
                    // without dropping the call; disable Codex STT for the rest of this call.
                    self.external_stt_disabled.store(true, Ordering::Release);
                    #[cfg(feature = "voice")]
                    self.ears.hand_over_from_codex();
                    None
                }
                None => None,
            }
        } else {
            None
        };
        if !self.allowed() || stt_cancel.load(Ordering::Acquire) {
            return;
        }
        let speech_end = sentence.ended_at;
        let (heard, route): (Result<String, String>, &'static str) = match codex_text {
            Some(text) => (Ok(text), "codex_stt"),
            None => {
                #[cfg(feature = "voice")]
                let (fallback, src) = self.ears.words_with_source(sentence.heard, || {
                    self.core.bridge().call_audio_transcribe(sentence.audio)
                });
                #[cfg(not(feature = "voice"))]
                let (fallback, src) = (self.core.bridge().call_audio_transcribe(sentence.audio), "whisper");
                match fallback {
                    Ok(text) => (Ok(text), src),
                    Err(why) => match other_script {
                        Some(text) => (Ok(text), "codex_stt"),
                        None => (Err(why), src),
                    },
                }
            }
        };
        if !self.allowed() || stt_cancel.load(Ordering::Acquire) {
            return;
        }
        let recognized_at = Instant::now();
        match heard {
            // Then the voice goes on, as after any other noise.
            Ok(text) if sentence.over_desk.is_some_and(|alike| !has_words(&text) || is_own(&text, alike, &self.read.lock().unwrap())) => {
                *self.heard_nobody.lock().unwrap() = Some(has_words(&text));
            }
            Ok(text) if has_words(&text) && self.allowed() => {
                self.words(
                    text.trim(),
                    TimingProbe::new(route, speech_end, recognized_at),
                    sentence.cut_in_quiet_ms,
                );
            }
            Ok(_) => {}
            Err(_) => self.cannot_hear(),
        }
    }

    /// Where words go is decided when they are known: a turn that ran when they were said may have ended.
    fn words(self: &Arc<Self>, text: &str, probe: Arc<TimingProbe>, cut_in_quiet_ms: Option<u32>) {
        let stop = is_stop(text);
        let (cut, told) = {
            let mut work = self.work.lock().unwrap();
            if is_murmur(text) && (work.turn.is_some() || self.voice.open()) {
                return;
            }
            let cut = self.voice.cut();
            if cut.told {
                send_event(&self.out, json!({ "kind": "barge_in" }));
                if let Some(quiet_ms) = cut_in_quiet_ms {
                    let ts = crate::remote::now();
                    let route = probe.route;
                    eprintln!("call: cut-in detected at {ts} ({route}), quiet after {quiet_ms} ms");
                    let (agent, model) = self.core.bridge().call_agent_meta(&self.call_id);
                    self.core.bridge().call_record_timing(crate::call_timings::CallTimingEntry {
                        ts,
                        route: route.into(),
                        agent,
                        model,
                        stt_ms: None,
                        agent_ms: None,
                        tts_ms: None,
                        total_ms: quiet_ms,
                        kind: Some(crate::call_timings::CALL_TIMING_KIND_BARGE_IN.into()),
                    });
                }
            }
            let unheard = work.answer == Some(cut.speech) && cut.open && !cut.sounded;
            let told = match work.turn.as_mut() {
                // Said to an answer that is only being read: quiet was all the person wanted.
                None if stop && cut.open => Told::Nothing,
                None => {
                    let ask = if unheard { added_words(text) } else { text.to_string() };
                    work.turn = Some(Turn { ask: ask.clone(), ..Turn::default() });
                    Told::Ask(ask)
                }
                Some(turn) if turn.stopped => {
                    if !stop {
                        turn.later.push(text.into());
                    }
                    Told::Nothing
                }
                Some(turn) => {
                    turn.round += 1;
                    if stop {
                        turn.stopped = true;
                        turn.telling = true;
                        turn.again.clear();
                        turn.later.clear();
                        Told::Stop
                    } else if let Some(waiting) = [&mut turn.again, &mut turn.later].into_iter().find(|words| !words.is_empty()) {
                        waiting.push(text.into());
                        Told::Nothing
                    } else {
                        turn.telling = true;
                        Told::Add
                    }
                }
            };
            if work.turn.is_some() {
                send_event(&self.out, json!({ "kind": "final", "text": text }));
            }
            (cut, told)
        };
        if cut.open {
            self.core.bridge().call_audio_cancel_tts(&self.call_id);
        }
        match told {
            Told::Ask(ask) => {
                let talk = self.clone();
                std::thread::spawn(move || talk.run(ask, None, Some(probe)));
            }
            Told::Add => {
                let added = self.core.call_add(&self.call_id, text);
                self.told(|turn| match added {
                    Ok(Added::Taken) => turn.join(text),
                    Ok(Added::Restart) => turn.again.push(text.into()),
                    Ok(Added::Later) | Err(_) => turn.later.push(text.into()),
                });
            }
            Told::Stop => {
                let stopped = self.core.bridge().call_stop(&self.call_id);
                if let Err(why) = &stopped {
                    // The screen of the phone goes on showing the work, because it goes on.
                    let text = tr!(format!("Nie udało się przerwać: {why}"), format!("It could not be stopped: {why}"));
                    send_event(&self.out, json!({ "kind": "activity", "text": text }));
                }
                self.told(|turn| turn.stopped = stopped.is_ok());
            }
            Told::Nothing => {}
        }
    }

    fn told(&self, change: impl FnOnce(&mut Turn)) {
        if let Some(turn) = self.work.lock().unwrap().turn.as_mut() {
            change(turn);
            turn.telling = false;
        }
        self.changed.notify_all();
    }

    /// The live connection closed while the agent was answering. Register the turn
    /// before listening for additions and let the local voice read the existing result.
    pub fn resume(self: &Arc<Self>, pending: crate::remote_audio_codex::PendingHandoff, opening: Option<String>) {
        let ask = pending.request();
        self.work.lock().unwrap().turn = Some(Turn { ask: ask.clone(), ..Turn::default() });
        let talk = self.clone();
        std::thread::spawn(move || {
            if let Some(greeting) = opening { talk.greet(&greeting); }
            talk.run(ask, Some(pending), None);
        });
    }

    /// Runs one request to its answer, with everything that is added to it on the way.
    fn run(&self, mut ask: String, mut pending: Option<crate::remote_audio_codex::PendingHandoff>, mut probe: Option<Arc<TimingProbe>>) {
        let (reply, reading) = loop {
            let (reply, reading) = if let Some(existing) = pending.take() {
                let (reply, mut words, restart) = existing.wait();
                if let Some(turn) = self.work.lock().unwrap().turn.as_mut().filter(|t| !t.stopped) {
                    let queue = if restart { &mut turn.again } else { &mut turn.later };
                    words.append(queue);
                    *queue = words;
                }
                (reply, Reading::default())
            } else {
                self.ask(&ask, probe.as_deref())
            };
            let allowed = self.allowed();
            let mut work = self.changed.wait_while(self.work.lock().unwrap(), |work| work.turn.as_ref().is_some_and(|turn| turn.telling)).unwrap();
            let Some(turn) = work.turn.as_mut().filter(|_| allowed) else {
                work.turn = None;
                return;
            };
            if let Some(next) = turn.next(reply.is_err()) {
                ask = next;
                probe = None;
                continue;
            }
            let (stopped, round) = (turn.stopped, turn.round);
            work.turn = None;
            // From here on words are a new request, so the answer is announced before the lock is given back.
            let reading = if reading.round == Some(round) { reading } else { Reading { speech: self.voice.begin(), ..Reading::default() } };
            let reply = match reply {
                Err(_) if stopped => Ok(tr!("Przerwane.", "Stopped.").to_string()),
                Ok(_) if stopped => Ok(tr!("Ta praca była już skończona.", "That work was already done.").to_string()),
                reply => reply,
            };
            match &reply {
                Ok(text) => {
                    let text = text.trim();
                    if let Some(p) = probe.as_deref()
                        && !text.is_empty()
                    {
                        p.mark_reply();
                    }
                    send_event(&self.out, json!({ "kind": "reply", "text": text, "final": true }));
                    if !text.is_empty() {
                        self.voice.tell(reading.speech);
                        work.answer = (!stopped).then_some(reading.speech);
                    }
                }
                Err(why) => {
                    self.voice.close(reading.speech);
                    send_event(&self.out, json!({ "kind": "error", "message": why, "fatal": false }));
                    send_event(&self.out, json!({ "kind": "listening" }));
                }
            }
            break (reply, reading);
        };
        let Ok(reply) = reply else { return };
        let reply = reply.trim();
        let sentences = completed_sentences(&format!("{reply} "));
        let rest = match reading.sentences {
            0 => reply.to_string(),
            read => sentences.get(read..).unwrap_or_default().join(" "),
        };
        if !rest.is_empty() && self.read(reading.speech, &rest, probe.as_deref()).is_err() {
            return self.cannot_speak(reading.speech);
        }
        self.voice.finish(reading.speech, &|| self.allowed());
    }

    /// Sends the words through the bridge (`call_say` knows Desk, bots and sessions) and waits for the reply. The first
    /// complete sentences are read out before the reply is whole.
    fn ask(&self, words: &str, probe: Option<&TimingProbe>) -> (Result<String, String>, Reading) {
        let ended = AtomicBool::new(false);
        std::thread::scope(|scope| {
            let follower = scope.spawn(|| self.follow(&ended, probe));
            let mut words = words;
            let reply = loop {
                match self.core.call_say(&self.call_id, words) {
                    Err(why) if (why == "timeout" || why == "collecting") && self.allowed() => {
                        words = "";
                        if why == "collecting" {
                            std::thread::sleep(Duration::from_millis(100));
                        }
                    }
                    reply => break reply,
                }
            };
            ended.store(true, Ordering::Release);
            follower.thread().unpark();
            (reply, follower.join().unwrap_or_default())
        })
    }

    fn follow(&self, ended: &AtomicBool, probe: Option<&TimingProbe>) -> Reading {
        const WAIT_SPEECH_DELAY: Duration = Duration::from_secs(2);
        let mut reading = Reading::default();
        let (mut last_activity, mut last_text) = (None, String::new());
        let mut wait_since = Instant::now();
        let mut spoke_waiting = false;
        while !ended.load(Ordering::Acquire) {
            if let Some(turn) = self.work.lock().unwrap().turn.as_ref()
                && !turn.outdated()
                && reading.round != Some(turn.round)
            {
                reading = Reading { round: Some(turn.round), speech: self.voice.begin(), sentences: 0 };
                last_text.clear();
                wait_since = Instant::now();
                spoke_waiting = false;
            }
            std::thread::park_timeout(Duration::from_millis(250));
            // What a noise put back must not wait for the next sentence. An answer that was cut off says nothing more.
            if ended.load(Ordering::Acquire) || !self.voice.drain(reading.speech, &|| self.allowed()) {
                continue;
            }
            let Ok(progress) = self.core.bridge().call_progress(&self.call_id) else { continue };
            if self.work.lock().unwrap().turn.as_ref().is_none_or(|turn| turn.outdated() || reading.round != Some(turn.round)) {
                continue;
            }
            if progress.activity != last_activity {
                last_activity = progress.activity.clone();
                send_event(&self.out, json!({ "kind": "activity", "text": progress.activity }));
            }
            if let Some(partial) = progress.text.filter(|text| !text.trim().is_empty()) {
                if let Some(p) = probe {
                    p.mark_reply();
                }
                if partial != last_text {
                    last_text = partial.clone();
                    send_event(&self.out, json!({ "kind": "reply", "text": partial, "final": false }));
                }
                let ready = completed_sentences(&partial);
                if ready.len() > reading.sentences {
                    let next = ready[reading.sentences..].join(" ");
                    reading.sentences = ready.len();
                    if self.read(reading.speech, &next, probe).is_err() {
                        send_event(&self.out, json!({ "kind": "fallback", "reason": "reverb_unavailable" }));
                        break;
                    }
                }
            } else if !spoke_waiting
                && reading.sentences == 0
                && wait_since.elapsed() >= WAIT_SPEECH_DELAY
            {
                spoke_waiting = true;
                let cue = last_activity
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| tr!("Sprawdzam.", "Checking."));
                let _ = self.read(reading.speech, cue, None);
                if !ended.load(Ordering::Acquire) {
                    send_event(&self.out, json!({ "kind": "activity", "text": cue }));
                }
            }
        }
        reading
    }

    /// Reads a text out in 20 ms frames, as fast as the phone may have them.
    fn read(&self, speech: u64, text: &str, probe: Option<&TimingProbe>) -> Result<(), String> {
        let allowed = || self.allowed();
        let alive = || self.voice.current(speech) && self.allowed();
        if !alive() {
            return Ok(());
        }
        {
            let mut read = self.read.lock().unwrap();
            if read.len() == TEXTS_READ {
                read.pop_front();
            }
            read.push_back(plain_words(text));
        }
        let mut rest: Vec<i16> = Vec::with_capacity(FRAME_SAMPLES * 2);
        let result = self.core.bridge().call_audio_synthesize(&self.call_id, text, &alive, &mut |samples| {
            if let Some(p) = probe
                && !samples.is_empty()
            {
                p.mark_audio(&self.core, &self.call_id);
            }
            rest.extend_from_slice(&f32_to_i16(samples));
            let whole = rest.len() - rest.len() % FRAME_SAMPLES;
            for frame in rest.drain(..whole).as_slice().chunks(FRAME_SAMPLES) {
                if !self.voice.say(speech, frame, &allowed) {
                    break;
                }
            }
            Ok(())
        });
        if result.is_ok() && !rest.is_empty() {
            self.voice.say(speech, &rest, &allowed);
        }
        result
    }
}

pub(crate) fn plain_words(text: &str) -> Vec<String> {
    text.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|word| !word.is_empty()).map(str::to_string).collect()
}

/// Recognition of a noise gives nothing, or only punctuation.
pub(crate) fn has_words(text: &str) -> bool {
    text.chars().any(char::is_alphanumeric)
}

/// Desk's own words, back from the phone. A person can repeat them too, so the sound has to be like Desk as well, and one
/// or two words need more of that. "Stop" is never Desk.
pub(crate) fn is_own(text: &str, alike: f32, read: &VecDeque<Vec<String>>) -> bool {
    let words = plain_words(text);
    let read: Vec<&String> = read.iter().flatten().collect();
    let alike = alike >= if words.len() < 3 { 0.8 } else { 0.7 };
    alike && !is_stop(text) && !words.is_empty() && read.windows(words.len()).any(|part| part.iter().copied().eq(words.iter()))
}

/// A sound people make while they listen or clear their throat.
pub(crate) fn is_murmur(text: &str) -> bool {
    plain_words(text).iter().all(|word| {
        let mut letters: Vec<char> = word.chars().collect();
        letters.dedup();
        matches!(letters.into_iter().collect::<String>().as_str(), "a" | "aha" | "ah" | "e" | "eh" | "ehe" | "ekhm" | "hm" | "khm" | "m" | "mhm" | "uh" | "uhm" | "um" | "y" | "yhm")
    })
}

/// The whole sentence only asks to stop. "Stop the server" is a request.
fn is_stop(text: &str) -> bool {
    let mut words = plain_words(text);
    words.retain(|word| !matches!(word.as_str(), "desk" | "hej" | "hey" | "ok" | "okej" | "okay" | "no" | "dobra" | "proszę" | "please" | "już" | "now"));
    let one = |word: &String| {
        matches!(
            word.as_str(),
            "stop" | "przestań" | "anuluj" | "przerwij" | "zatrzymaj" | "dość" | "wystarczy" | "cancel" | "abort" | "nevermind" | "enough"
        )
    };
    let more = [
        "anuluj to", "przerwij to", "zatrzymaj to", "zatrzymaj się", "stop it", "stop that", "cancel it", "cancel that", "never mind", "that s enough",
    ];
    !words.is_empty() && (words.iter().all(one) || more.contains(&words.join(" ").as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_whole_sentence_stops_the_work() {
        for stop in ["Stop.", "Stop, stop!", "Przestań.", "Dobra, przestań już.", "Anuluj.", "Desk, stop.", "Cancel that, please.", "Never mind."] {
            assert!(is_stop(stop), "{stop}");
        }
        for words in ["Stop the server.", "Anuluj zamówienie z wczoraj.", "Przestań używać tabel i pisz krócej.", "Nie przerywaj.", "No.", "Proszę."] {
            assert!(!is_stop(words), "{words}");
        }
    }

    #[test]
    fn only_what_also_sounds_like_desk_is_its_own_voice() {
        let read = VecDeque::from([plain_words("Testy przeszły."), plain_words("Mam zacząć od opisu, czy od poprawki? Zatrzymaj albo popraw.")]);
        assert!(is_own("Zacząć od opisu.", 0.9, &read));
        assert!(is_own("przeszły, mam zacząć", 0.8, &read), "also over the end of a text");
        assert!(!is_own("Zacząć od opisu.", 0.6, &read), "a person who picks one of the two");
        assert!(is_own("Od poprawki.", 0.9, &read) && !is_own("Od poprawki.", 0.75, &read));
        assert!(!is_own("Zacząć od testów.", 0.9, &read) && !is_own("Zatrzymaj.", 0.9, &read) && !is_own("", 0.9, &read));
    }

    #[test]
    fn a_murmur_is_not_an_addition() {
        for sound in ["Hmm.", "Mhm, mhm.", "Eee...", "Ekhm!", "Uh, um."] {
            assert!(has_words(sound) && is_murmur(sound), "{sound}");
        }
        assert!(!has_words("... !"));
        for words in ["Tak.", "Nie.", "Hmm, na niebiesko.", "A jutro?"] {
            assert!(!is_murmur(words), "{words}");
        }
    }

    #[test]
    fn everything_said_meanwhile_goes_out_once_and_in_order() {
        let turn = || Turn { ask: "Zmień kolor.".into(), ..Turn::default() };
        assert_eq!(turn().next(false), None);

        let mut restarted = turn();
        restarted.again = vec!["Na niebieski.".into(), "I pogrub.".into()];
        assert_eq!(restarted.next(true).unwrap(), "Zmień kolor.\nNa niebieski.\nI pogrub.");
        assert_eq!((restarted.next(true), restarted.round), (None, 1));
        restarted.again = vec!["Tylko nagłówek.".into()];
        assert!(restarted.next(true).unwrap().ends_with("I pogrub.\nTylko nagłówek."), "an earlier addition stays");

        // The agent had answered before it could be interrupted.
        let mut late = turn();
        late.again = vec!["Na niebieski.".into()];
        assert_eq!(late.next(false).unwrap(), added_words("Na niebieski."));

        let mut stopped = turn();
        (stopped.stopped, stopped.later) = (true, vec!["Pokaż mi testy.".into()]);
        assert_eq!(stopped.next(true).unwrap(), "Pokaż mi testy.", "what was stopped does not come back");
        assert!(!stopped.stopped);
    }
}
