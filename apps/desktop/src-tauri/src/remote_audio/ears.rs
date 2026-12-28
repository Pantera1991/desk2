//! Who turns the sound of a phone call into words, and the talk with the phone when it is the phone.
//!
//! Desk decides where a sentence begins and ends, whoever listens. When the phone can listen, Desk gives the sentence
//! a number (`ears_open`, `ears_close`) and waits for its words (`TAG_WORDS`). The computer keeps the same sound and
//! recognizes it itself when no words come, so nothing is lost and no sentence counts twice.
//!
//! A phone says that it can listen only after `ears_offer`. An older app skips that event, and an older Desk never
//! sends it, so neither of them meets anything it does not know.

use super::{FRAME_SAMPLES, OutFrame, SAMPLE_RATE, send_event};
use crate::voice::vad::N;
use serde_json::json;
use std::collections::HashMap;
use std::sync::{Condvar, Mutex};
use std::time::Duration;
use tokio::sync::mpsc;

/// Whisper and the voice of Desk are Polish, whatever the language of the screens.
const LANGUAGE: &str = "pl-PL";
/// The words usually come 0.7 to 1.6 s after the end of a sentence (Google's recognition on a busy emulator).
const PATIENCE: Duration = Duration::from_millis(2500);
/// After that many sentences in a row without an answer the phone is not asked again in this call.
const MAX_MISSES: u8 = 2;
/// A sentence longer than this began before the phone could listen, and the phone no longer has its beginning.
const JUST_BEGUN: usize = 3 * SAMPLE_RATE as usize;

// The first byte of `TAG_WORDS`: `[what][number of the sentence: u32 be][text]`.
const READY: u8 = 0;
const WORDS: u8 = 1;
const NOTHING: u8 = 2;
const FAILED: u8 = 3;
const OFF: u8 = 4;

/// Canonical four-tier order of phone call voice/speech sources, defined in ONE place:
/// 1. `CodexLive` — ChatGPT live voice over WebRTC (when Codex subscription is ready & consented once),
/// 2. `CodexStt` — ChatGPT listens via Codex transcription, Desk call agent answers, Reverb speaks,
/// 3. `PhoneEars` — phone-side speech recognition (`PhoneEars` / `TAG_WORDS`), Desk agent answers, Reverb speaks,
/// 4. `LocalWhisper` — local offline Whisper/Parakeet on this computer, Desk agent answers, Reverb speaks.
/// Failure of one source transitions to the next without dropping the call.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CallSource {
    CodexLive,
    CodexStt,
    PhoneEars,
    LocalWhisper,
}

pub(crate) const CALL_SOURCE_ORDER: [CallSource; 4] = [
    CallSource::CodexLive,
    CallSource::CodexStt,
    CallSource::PhoneEars,
    CallSource::LocalWhisper,
];

/// Single source of truth for picking the active call source in `CALL_SOURCE_ORDER`.
pub(crate) fn select_call_source(codex_live: bool, codex_stt: bool, phone: bool) -> CallSource {
    for source in CALL_SOURCE_ORDER {
        let ready = match source {
            CallSource::CodexLive => codex_live,
            CallSource::CodexStt => codex_stt,
            CallSource::PhoneEars => phone,
            CallSource::LocalWhisper => true,
        };
        if ready {
            return source;
        }
    }
    CallSource::LocalWhisper
}

/// Next source to transition to without dropping the call when `failed` fails.
pub(crate) fn next_call_source_after_failure(
    failed: CallSource,
    can_codex_stt: bool,
    phone: bool,
) -> Option<CallSource> {
    match failed {
        CallSource::CodexLive => Some(select_call_source(false, can_codex_stt, phone)),
        CallSource::CodexStt => Some(select_call_source(false, false, phone)),
        CallSource::PhoneEars => Some(CallSource::LocalWhisper),
        CallSource::LocalWhisper => None,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Listener {
    /// ChatGPT through Codex: live voice or Codex transcription.
    Codex,
    /// The speech recognition of Android or iOS.
    Phone,
    /// The local model on this computer.
    Computer,
}

/// Delegates to `select_call_source` so there is only ONE place with the order.
pub(super) fn listener(codex: bool, phone: bool) -> Listener {
    match select_call_source(false, codex, phone) {
        CallSource::CodexLive | CallSource::CodexStt => Listener::Codex,
        CallSource::PhoneEars => Listener::Phone,
        CallSource::LocalWhisper => Listener::Computer,
    }
}

pub(super) fn valid(payload: &[u8]) -> bool {
    payload.len() >= 5 && payload[0] <= OFF
}

enum Answer {
    Words(String),
    Nothing,
    Failed,
}

#[derive(Default)]
struct State {
    /// True while Codex STT owns recognition for this stream (phone is not asked until handover).
    codex: bool,
    /// True once `ears_offer` has been sent to the phone.
    offered: bool,
    /// The phone said that it can listen, and has not failed since.
    phone: bool,
    misses: u8,
    last_id: u32,
    /// The sentence that the phone hears now.
    open: Option<u32>,
    /// Sentences whose words nobody has taken yet.
    asked: HashMap<u32, Option<Answer>>,
    /// How much sound without a gap the gate has got. Before the gap Desk was speaking.
    whole: usize,
}

pub(super) struct Ears {
    state: Mutex<State>,
    answered: Condvar,
    out: mpsc::Sender<OutFrame>,
    patience: Duration,
}

impl Ears {
    pub fn new(out: mpsc::Sender<OutFrame>, codex: bool) -> Self {
        let offered = listener(codex, true) == Listener::Phone;
        let ears = Self {
            state: Mutex::new(State { codex, offered, ..State::default() }),
            answered: Condvar::new(),
            out,
            patience: PATIENCE,
        };
        if offered {
            send_event(&ears.out, json!({ "kind": "ears_offer", "lang": LANGUAGE }));
        }
        ears
    }

    /// Transitions from Codex STT to PhoneEars -> LocalWhisper mid-call without dropping the call.
    /// Sends `ears_offer` once if it was deferred while Codex STT was active.
    pub fn hand_over_from_codex(&self) {
        let should_offer = {
            let mut state = self.state.lock().unwrap();
            state.codex = false;
            if !state.offered {
                state.offered = true;
                true
            } else {
                false
            }
        };
        if should_offer {
            send_event(&self.out, json!({ "kind": "ears_offer", "lang": LANGUAGE }));
        }
    }

    /// Sound was kept from the gate; only the last `blocks` of it may still reach the gate.
    pub fn gap(&self, blocks: usize) {
        self.state.lock().unwrap().whole = blocks * N;
    }

    /// The person muted the microphone: the sentence that was being said is thrown away.
    pub fn forget(&self) {
        let mut state = self.state.lock().unwrap();
        state.whole = 0;
        if let Some(id) = state.open {
            self.close(&mut state, id, true);
        }
    }

    /// After every block that the gate got. `sentence`: how long the one it collects is; `ended`: it has just given one
    /// out. `after` samples came behind this block, the last of them in the frame `frame`.
    /// Returns the number of the ended sentence when the phone has heard it.
    pub fn follow(&self, sentence: Option<usize>, ended: bool, after: usize, frame: u32) -> Option<u32> {
        let mut state = self.state.lock().unwrap();
        state.whole += N;
        match (state.open, sentence) {
            (None, Some(length)) if length < JUST_BEGUN
                && state.asked.len() < super::talk::WAITING_SENTENCES + 2
                && listener(state.codex, state.phone) == Listener::Phone => {
                state.last_id += 1;
                let id = state.last_id;
                state.open = Some(id);
                state.asked.insert(id, None);
                let back = (length.min(state.whole) + after).div_ceil(FRAME_SAMPLES) as u32;
                send_event(&self.out, json!({ "kind": "ears_open", "id": id, "from": frame.saturating_add(1).saturating_sub(back) }));
                None
            }
            (Some(id), None) => {
                self.close(&mut state, id, !ended);
                ended.then_some(id)
            }
            _ => None,
        }
    }

    fn close(&self, state: &mut State, id: u32, drop: bool) {
        state.open = None;
        if drop {
            state.asked.remove(&id);
        }
        send_event(&self.out, json!({ "kind": "ears_close", "id": id, "drop": drop }));
    }

    /// `TAG_WORDS` from the phone, already checked with `valid`.
    pub fn told(&self, payload: &[u8]) {
        let id = u32::from_be_bytes([payload[1], payload[2], payload[3], payload[4]]);
        let mut state = self.state.lock().unwrap();
        let answer = match payload[0] {
            READY => {
                state.phone = state.misses < MAX_MISSES;
                return;
            }
            OFF => {
                state.phone = false;
                self.answered.notify_all();
                return;
            }
            WORDS => match std::str::from_utf8(&payload[5..]).map(str::trim) {
                Ok("") => Answer::Nothing,
                Ok(text) => Answer::Words(text.into()),
                Err(_) => Answer::Failed,
            },
            NOTHING => Answer::Nothing,
            _ => Answer::Failed,
        };
        // Only the first answer counts, and none for a sentence that the computer has already taken over.
        if let Some(waiting @ None) = state.asked.get_mut(&id) {
            *waiting = Some(answer);
            self.answered.notify_all();
        }
    }

    /// The words of one sentence: from the phone when it heard them, from the `computer` otherwise. Never from both.
    pub fn words(&self, heard: Option<u32>, computer: impl FnOnce() -> Result<String, String>) -> Result<String, String> {
        self.words_with_source(heard, computer).0
    }

    /// Same as `words`, also reporting whether recognition came from `"phone"` or `"whisper"`.
    pub fn words_with_source(
        &self,
        heard: Option<u32>,
        computer: impl FnOnce() -> Result<String, String>,
    ) -> (Result<String, String>, &'static str) {
        match heard.and_then(|id| self.wait(id)) {
            Some(text) => (Ok(text), "phone"),
            None => (computer(), "whisper"),
        }
    }

    /// A cancelled or rejected recognition job will never call wait().
    pub fn discard(&self, heard: Option<u32>) {
        if let Some(id) = heard {
            self.state.lock().unwrap().asked.remove(&id);
        }
    }

    fn wait(&self, id: u32) -> Option<String> {
        let state = self.state.lock().unwrap();
        let (mut state, _) = self
            .answered
            .wait_timeout_while(state, self.patience, |s| s.phone && matches!(s.asked.get(&id), Some(None)))
            .unwrap();
        match state.asked.remove(&id).flatten() {
            Some(Answer::Words(text)) => {
                state.misses = 0;
                Some(text)
            }
            // A cough, or words too quiet for the phone. That is no fault of its recognition.
            Some(Answer::Nothing) => None,
            Some(Answer::Failed) | None => {
                state.misses = state.misses.saturating_add(1);
                state.phone &= state.misses < MAX_MISSES;
                None
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote_audio::*;
    use std::sync::{Arc, atomic::AtomicUsize};

    fn ears(codex: bool) -> (Ears, mpsc::Receiver<OutFrame>) {
        let (tx, rx) = mpsc::channel(64);
        let mut ears = Ears::new(tx, codex);
        ears.patience = Duration::from_millis(40);
        (ears, rx)
    }

    fn event(rx: &mut mpsc::Receiver<OutFrame>) -> Option<serde_json::Value> {
        rx.try_recv().ok().map(|frame| serde_json::from_slice(&frame.payload).unwrap())
    }

    fn told(what: u8, id: u32, text: &str) -> Vec<u8> {
        [&[what][..], &id.to_be_bytes(), text.as_bytes()].concat()
    }

    /// One sentence that the phone hears from its beginning to its end.
    fn sentence(ears: &Ears) -> Option<u32> {
        ears.gap(0);
        ears.follow(None, false, 0, 9);
        ears.follow(Some(2 * N), false, 0, 12);
        ears.follow(None, true, 0, 60)
    }

    const WHISPER: fn() -> Result<String, String> = || Ok("F23".into());

    #[test]
    fn codex_comes_first_then_the_phone_then_the_computer() {
        assert_eq!(listener(true, true), Listener::Codex);
        assert_eq!(listener(true, false), Listener::Codex);
        assert_eq!(listener(false, true), Listener::Phone);
        assert_eq!(listener(false, false), Listener::Computer);

        // Canonical 4-tier cascade order: CodexLive -> CodexStt -> PhoneEars -> LocalWhisper.
        assert_eq!(
            CALL_SOURCE_ORDER,
            [
                CallSource::CodexLive,
                CallSource::CodexStt,
                CallSource::PhoneEars,
                CallSource::LocalWhisper,
            ]
        );
        assert_eq!(select_call_source(true, true, true), CallSource::CodexLive);
        assert_eq!(select_call_source(false, true, true), CallSource::CodexStt);
        assert_eq!(select_call_source(false, false, true), CallSource::PhoneEars);
        assert_eq!(select_call_source(false, false, false), CallSource::LocalWhisper);
        assert_eq!(next_call_source_after_failure(CallSource::CodexLive, true, true), Some(CallSource::CodexStt));
        assert_eq!(next_call_source_after_failure(CallSource::CodexLive, false, true), Some(CallSource::PhoneEars));
        assert_eq!(next_call_source_after_failure(CallSource::CodexLive, false, false), Some(CallSource::LocalWhisper));
        assert_eq!(next_call_source_after_failure(CallSource::CodexStt, false, true), Some(CallSource::PhoneEars));
        assert_eq!(next_call_source_after_failure(CallSource::PhoneEars, false, false), Some(CallSource::LocalWhisper));
        assert_eq!(next_call_source_after_failure(CallSource::LocalWhisper, false, false), None);

        let (with_codex, mut rx) = ears(true);
        assert_eq!(event(&mut rx), None, "the phone is not asked when Codex listens");
        with_codex.told(&told(READY, 0, ""));
        assert_eq!(sentence(&with_codex), None);

        // Handing over from Codex STT immediately offers phone recognition without dropping the call.
        with_codex.hand_over_from_codex();
        assert_eq!(event(&mut rx).unwrap()["kind"], "ears_offer");
        assert_eq!(sentence(&with_codex), Some(1));
    }

    #[test]
    fn the_words_of_the_phone_replace_those_of_the_computer() {
        let (ears, mut rx) = ears(false);
        assert_eq!(event(&mut rx).unwrap()["kind"], "ears_offer");
        assert_eq!(sentence(&ears), None, "an older app never says that it can listen");
        assert_eq!(event(&mut rx), None);
        assert_eq!(ears.words(None, WHISPER), Ok("F23".into()));

        ears.told(&told(READY, 0, ""));
        let id = sentence(&ears);
        assert_eq!(id, Some(1));
        assert_eq!(event(&mut rx).unwrap()["kind"], "ears_open");
        assert_eq!(event(&mut rx).unwrap(), json!({ "kind": "ears_close", "id": 1, "drop": false }));
        ears.told(&told(WORDS, 1, " raz dwa trzy "));
        ears.told(&told(WORDS, 1, "raz dwa trzy cztery"));
        assert_eq!(ears.words(id, || panic!("the computer must not listen too")), Ok("raz dwa trzy".into()));
    }

    #[test]
    fn dropped_recognition_jobs_cannot_grow_the_answer_map() {
        let (ears, _rx) = ears(false);
        ears.told(&told(READY, 0, ""));
        for _ in 0..1000 {
            if let Some(id) = sentence(&ears) {
                ears.told(&told(WORDS, id, "test"));
            }
        }
        // One in recognition, eight queued and at most one currently being captured.
        assert!(ears.state.lock().unwrap().asked.len() <= 10);
    }

    #[test]
    fn repeated_ready_cannot_restart_a_failed_recognizer_or_overflow_misses() {
        let (ears, _rx) = ears(false);
        for _ in 0..300 {
            ears.told(&told(READY, 0, ""));
            let id = sentence(&ears);
            if let Some(id) = id {
                ears.told(&told(FAILED, id, ""));
            }
            assert_eq!(ears.words(id, WHISPER), Ok("F23".into()));
        }
        let state = ears.state.lock().unwrap();
        assert_eq!(state.last_id, u32::from(MAX_MISSES));
        assert!(state.asked.is_empty());
    }

    #[test]
    fn the_computer_listens_when_the_phone_does_not_answer() {
        let (ears, _rx) = ears(false);
        ears.told(&told(READY, 0, ""));
        // Silence of the phone; its late words belong to nobody.
        let id = sentence(&ears);
        assert_eq!(ears.words(id, WHISPER), Ok("F23".into()));
        ears.told(&told(WORDS, id.unwrap(), "raz dwa trzy"));
        assert!(ears.state.lock().unwrap().asked.is_empty());
        // Noise is not a failure, however often it comes.
        for _ in 0..5 {
            let id = sentence(&ears);
            ears.told(&told(NOTHING, id.unwrap(), ""));
            assert_eq!(ears.words(id, WHISPER), Ok("F23".into()));
        }
        // Words begin the count of failures again; two in a row end it.
        for (answer, still) in [(WORDS, true), (FAILED, true), (WORDS, true), (FAILED, true), (FAILED, false)] {
            let id = sentence(&ears);
            ears.told(&told(answer, id.unwrap(), "tak"));
            ears.words(id, WHISPER).unwrap();
            assert_eq!(ears.state.lock().unwrap().phone, still);
        }
        assert_eq!(sentence(&ears), None);
    }

    #[test]
    fn a_phone_that_gives_up_does_not_make_the_person_wait() {
        let (mut ears, _rx) = ears(false);
        ears.patience = Duration::from_secs(60);
        ears.told(&told(READY, 0, ""));
        let id = sentence(&ears);
        std::thread::scope(|s| {
            let words = s.spawn(|| ears.words(id, WHISPER));
            ears.told(&told(OFF, 0, ""));
            assert_eq!(words.join().unwrap(), Ok("F23".into()));
        });
    }

    #[test]
    fn the_phone_gets_the_beginning_of_the_sentence_but_not_the_voice_of_desk() {
        let (ears, mut rx) = ears(false);
        event(&mut rx);
        ears.told(&told(READY, 0, ""));
        // The gate gives 24 blocks from before the sentence, 77 frames.
        for frame in 0..100 {
            ears.follow(None, false, 0, frame);
        }
        ears.follow(Some(24 * N), false, 0, 499);
        assert_eq!(event(&mut rx).unwrap()["from"], 500 - 77);
        ears.follow(None, true, 0, 600);
        event(&mut rx);
        // The person interrupts: 7 blocks were kept and one came after them. Desk was speaking before that.
        ears.gap(7);
        ears.follow(Some(24 * N), false, 320, 999);
        assert_eq!(event(&mut rx).unwrap()["from"], 1000 - 27);
        ears.forget();
        assert_eq!(event(&mut rx).unwrap(), json!({ "kind": "ears_close", "id": 2, "drop": true }));
        assert_eq!(ears.follow(None, false, 0, 1010), None);
        // A sentence that began long ago stays with the computer.
        ears.follow(Some(JUST_BEGUN), false, 0, 2000);
        assert_eq!(ears.follow(None, true, 0, 2001), None);
        assert_eq!(event(&mut rx), None);
    }

    struct Computer(AtomicUsize, Mutex<Vec<String>>);
    impl crate::remote::Bridge for Computer {
        fn sessions(&self) -> Vec<crate::remote::RemoteSession> { vec![] }
        fn read_lines(&self, _: &str, _: u32) -> Result<String, String> { Ok(String::new()) }
        fn send_text(&self, _: &str, _: &str) -> Result<(), String> { Ok(()) }
        fn permissions(&self) -> Vec<crate::remote::PermissionRequest> { vec![] }
        fn answer_permission(&self, _: &str, _: bool) -> Result<(), String> { Ok(()) }
        fn call_audio_ready(&self) -> Option<&'static str> { Some("reverb") }
        fn call_start(&self, _: Option<&str>, _: Option<&str>) -> Result<crate::remote::StartedCall, String> {
            Ok(crate::remote::StartedCall { call_id: "c".into(), project: None, greeting: None })
        }
        fn call_say(&self, _: &str, text: &str) -> Result<String, String> {
            self.1.lock().unwrap().push(text.into());
            Ok("Dobrze.".into())
        }
        fn call_audio_transcribe(&self, _: Vec<f32>) -> Result<String, String> {
            self.0.fetch_add(1, Ordering::SeqCst);
            Ok("F23".into())
        }
        fn call_audio_synthesize(&self, _: &str, _: &str, _: &(dyn Fn() -> bool + Sync), _: &mut dyn FnMut(&[f32]) -> Result<(), String>) -> Result<(), String> {
            Ok(())
        }
    }

    /// One sentence through a whole call. Returns what the agent got and how often the computer listened.
    async fn call(new_app: bool, answers: bool) -> (Vec<String>, usize) {
        let dir = tempfile::tempdir().unwrap();
        let mut store = crate::remote::DeviceStore::load(&dir.path().join("devices.json"));
        store.add("Phone", "p", 100).unwrap();
        store.set_terminal_access("p", true).unwrap();
        let bridge = Arc::new(Computer(AtomicUsize::new(0), Mutex::default()));
        let core = Core::new(store, bridge.clone(), Box::new(|_| {}));
        core.handle("p", crate::remote::Request::CallStart { project: None, incoming_id: None }, 101);
        let (epoch, ..) = core.authorize_call_audio("p", "c", CODEC_ADPCM, SAMPLE_RATE, 102).unwrap();
        let (mut phone, desk) = tokio::io::duplex(256 * 1024);
        let (r, w) = tokio::io::split(desk);
        let served = tokio::spawn(serve_stream(core, "p".into(), "c".into(), epoch, None, r, w));
        if new_app {
            write_binary_frame(&mut phone, TAG_WORDS, &told(READY, 0, "")).await.unwrap();
        }
        let loud: Vec<i16> = (0..FRAME_SAMPLES).map(|i| ((i as f32 * 0.17).sin() * 14000.0) as i16).collect();
        for seq in 0..80u32 {
            let sound = if seq < 25 { loud.clone() } else { vec![0; FRAME_SAMPLES] };
            let payload = [&seq.to_be_bytes()[..], &encode_adpcm(&sound, &mut 0)].concat();
            write_binary_frame(&mut phone, TAG_AUDIO_UP, &payload).await.unwrap();
        }
        loop {
            let raw = tokio::time::timeout(Duration::from_secs(10), read_binary_frame(&mut phone)).await.unwrap().unwrap().unwrap();
            if raw[0] != TAG_EVENT {
                continue;
            }
            let event: serde_json::Value = serde_json::from_slice(&raw[1..]).unwrap();
            if event["kind"] == "ears_open" {
                assert!(new_app, "an older app must not be asked to listen");
                assert_eq!(event["from"], 0);
            }
            if event["kind"] == "ears_close" && answers {
                let id = event["id"].as_u64().unwrap() as u32;
                write_binary_frame(&mut phone, TAG_WORDS, &told(WORDS, id, "raz dwa trzy")).await.unwrap();
            }
            if event["kind"] == "reply" && event["final"] == true {
                break;
            }
        }
        drop(phone);
        served.await.unwrap();
        let said = bridge.1.lock().unwrap().clone();
        (said, bridge.0.load(Ordering::SeqCst))
    }

    #[tokio::test]
    async fn the_agent_gets_every_sentence_once_with_an_old_and_a_new_app() {
        let (heard, silent, old) = tokio::join!(call(true, true), call(true, false), call(false, false));
        assert_eq!(heard, (vec!["raz dwa trzy".to_string()], 0));
        assert_eq!(silent, (vec!["F23".to_string()], 1));
        assert_eq!(old, (vec!["F23".to_string()], 1));
    }
}
