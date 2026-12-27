//! Whole calls over a fake bridge: a phone that sends sound, a recognizer that says what the test wants, and an agent
//! whose turn ends when the test ends it.

use super::*;
use crate::remote::{Added, CallProgress, DeviceStore, PermissionRequest, RemoteSession, Request, Response, StartedCall, TurnWaiter, added_words};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Condvar, Mutex};
use tokio::io::{DuplexStream, ReadHalf, WriteHalf};

/// So many frames are out half a second after Desk began to speak: from then on it can be interrupted, also in a new call.
const SPEAKING: usize = 70;
const PATIENCE: Duration = Duration::from_secs(20);

#[derive(Default)]
struct Agent {
    turn: TurnWaiter,
    /// What recognition gives for each sentence, in order.
    words: Mutex<VecDeque<&'static str>>,
    recognized: AtomicUsize,
    /// Recognition stands still.
    slow: (Mutex<bool>, Condvar),
    /// What becomes of added words.
    adds: Mutex<VecDeque<Added>>,
    asked: Mutex<Vec<String>>,
    added: Mutex<Vec<String>>,
    stops: AtomicUsize,
    spoken: Mutex<Vec<String>>,
    /// Frames of 20 ms in every text that is read, or the sound itself.
    frames: AtomicUsize,
    sound: Mutex<Vec<f32>>,
    locked: AtomicBool,
}

impl Agent {
    fn recognition(&self, slow: bool) {
        *self.slow.0.lock().unwrap() = slow;
        self.slow.1.notify_all();
    }

    fn answer(&self, text: &str) {
        self.turn.push(text);
        self.turn.finish(false);
    }

    fn asked(&self) -> Vec<String> {
        self.asked.lock().unwrap().clone()
    }
}

impl crate::remote::Bridge for Agent {
    fn sessions(&self) -> Vec<RemoteSession> { vec![] }
    fn read_lines(&self, _: &str, _: u32) -> Result<String, String> { Ok(String::new()) }
    fn send_text(&self, _: &str, _: &str) -> Result<(), String> { Ok(()) }
    fn permissions(&self) -> Vec<PermissionRequest> { vec![] }
    fn answer_permission(&self, _: &str, _: bool) -> Result<(), String> { Ok(()) }
    fn locked(&self) -> bool { self.locked.load(Ordering::Acquire) }
    fn call_start(&self, _: Option<&str>, _: Option<&str>) -> Result<StartedCall, String> {
        Ok(StartedCall { call_id: "call-1".into(), project: None, greeting: None })
    }
    fn call_say(&self, _: &str, text: &str) -> Result<String, String> {
        let turn = if text.is_empty() {
            self.turn.running_turn().ok_or("no turn is running")?
        } else {
            let turn = self.turn.begin()?;
            self.asked.lock().unwrap().push(text.into());
            turn
        };
        self.turn.wait_turn(turn, Duration::from_millis(100))
    }
    fn call_add(&self, _: &str, text: &str) -> Result<Added, String> {
        if !self.turn.in_progress() {
            return Ok(Added::Later);
        }
        self.added.lock().unwrap().push(text.into());
        let how = self.adds.lock().unwrap().pop_front().expect("nobody expected added words");
        match how {
            Added::Taken => assert!(self.turn.give(self.turn.turn())),
            Added::Restart => self.turn.finish(true),
            Added::Later => {}
        }
        Ok(how)
    }
    fn call_stop(&self, _: &str) -> Result<(), String> {
        self.stops.fetch_add(1, Ordering::AcqRel);
        self.turn.finish(true);
        Ok(())
    }
    fn call_progress(&self, _: &str) -> Result<CallProgress, String> { Ok(self.turn.progress()) }
    fn call_audio_ready(&self) -> Option<&'static str> { Some("reverb") }
    fn call_audio_transcribe(&self, _: Vec<f32>) -> Result<String, String> {
        let words = self.words.lock().unwrap().pop_front().expect("nobody spoke");
        drop(self.slow.1.wait_while(self.slow.0.lock().unwrap(), |slow| *slow).unwrap());
        self.recognized.fetch_add(1, Ordering::AcqRel);
        Ok(words.into())
    }
    /// Every frame carries its number, so a gap or a repetition can be seen.
    fn call_audio_synthesize(&self, _call_id: &str, text: &str, alive: &(dyn Fn() -> bool + Sync), on_pcm: &mut dyn FnMut(&[f32]) -> Result<(), String>) -> Result<(), String> {
        self.spoken.lock().unwrap().push(text.into());
        let sound = self.sound.lock().unwrap().clone();
        if !sound.is_empty() {
            return sound.chunks(FRAME_SAMPLES).take_while(|_| alive()).try_for_each(on_pcm);
        }
        for number in 1..=self.frames.load(Ordering::Acquire).max(5) {
            if !alive() {
                break;
            }
            on_pcm(&[number as f32 / 32767.0; FRAME_SAMPLES])?;
        }
        Ok(())
    }
}

#[derive(Default)]
struct Seen {
    events: Vec<serde_json::Value>,
    /// Generation and number of every frame of voice; 0 is the silence that empties the buffer.
    voice: Vec<(u32, i16)>,
    /// What the phone still has to play, and when Desk went quiet.
    buffer: VecDeque<Vec<f32>>,
    hushed: Option<Instant>,
    closed: bool,
}

impl Seen {
    fn count(&self, kind: &str) -> usize {
        self.events.iter().filter(|event| event["kind"] == kind).count()
    }

    fn answers(&self) -> Vec<&str> {
        self.events.iter().filter(|event| event["kind"] == "reply" && event["final"] == true).filter_map(|event| event["text"].as_str()).collect()
    }
}

struct Phone {
    agent: Arc<Agent>,
    seen: Arc<Mutex<Seen>>,
    up: WriteHalf<DuplexStream>,
    seq: u32,
    _dir: tempfile::TempDir,
}

impl Phone {
    async fn call() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let mut store = DeviceStore::load(&dir.path().join("devices.json"));
        store.add("Phone", "phone", 100).unwrap();
        store.set_terminal_access("phone", true).unwrap();
        let agent = Arc::new(Agent::default());
        let core = Core::new(store, agent.clone(), Box::new(|_| {}));
        let Response::CallStarted { call_id, .. } = core.handle("phone", Request::CallStart { project: None, incoming_id: None }, now()) else { panic!("call") };
        let (epoch, ..) = core.authorize_call_audio("phone", &call_id, CODEC_ADPCM, SAMPLE_RATE, now()).unwrap();
        let (client, server) = tokio::io::duplex(64 * 1024);
        let (recv, send) = tokio::io::split(server);
        tokio::spawn(serve_stream(core, "phone".into(), call_id, epoch, None, recv, send));
        let (down, up) = tokio::io::split(client);
        let seen = Arc::new(Mutex::new(Seen::default()));
        tokio::spawn(Self::listen(down, seen.clone()));
        let phone = Self { agent, seen, up, seq: 0, _dir: dir };
        phone.until("Desk listens", |seen| seen.count("listening") == 1).await;
        phone
    }

    async fn listen(mut down: ReadHalf<DuplexStream>, seen: Arc<Mutex<Seen>>) {
        while let Ok(Some(raw)) = read_binary_frame(&mut down).await {
            let mut seen = seen.lock().unwrap();
            match raw[0] {
                TAG_EVENT => seen.events.push(serde_json::from_slice(&raw[1..]).unwrap()),
                TAG_AUDIO_DOWN => {
                    let generation = u32::from_be_bytes(raw[1..5].try_into().unwrap());
                    if seen.voice.last().is_some_and(|(last, _)| *last != generation) {
                        seen.buffer.clear();
                        seen.hushed = Some(Instant::now());
                    }
                    seen.voice.push((generation, i16::from_le_bytes(raw[9..11].try_into().unwrap())));
                    seen.buffer.push_back(decode_adpcm_f32(&raw[9..]).unwrap());
                }
                _ => {}
            }
        }
        seen.lock().unwrap().closed = true;
    }

    async fn wait(what: &str, ready: impl Fn() -> bool) {
        let started = Instant::now();
        while !ready() {
            assert!(started.elapsed() < PATIENCE, "{what}");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    async fn until(&self, what: &str, ready: impl Fn(&Seen) -> bool) {
        Self::wait(what, || ready(&self.seen.lock().unwrap())).await;
    }

    async fn sound(&mut self, frames: usize, amp: f32) {
        let pcm: Vec<i16> = (0..FRAME_SAMPLES).map(|i| ((i as f32 * std::f32::consts::TAU * 440.0 / SAMPLE_RATE as f32).sin() * amp) as i16).collect();
        let sound = encode_adpcm(&pcm, &mut 0);
        for _ in 0..frames {
            let payload = [self.seq.to_be_bytes().as_slice(), &sound].concat();
            self.seq += 1;
            if write_binary_frame(&mut self.up, TAG_AUDIO_UP, &payload).await.is_err() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(12)).await; // more than 100 a second is a flood
        }
    }

    /// A sentence, or a noise, and the silence after it.
    async fn say(&mut self, recognized_as: &'static str) {
        self.agent.words.lock().unwrap().push_back(recognized_as);
        self.sound(20, 14_000.0).await;
        self.sound(50, 0.0).await;
    }

    async fn ask(&mut self, words: &'static str) {
        let before = self.agent.asked().len();
        self.say(words).await;
        let agent = self.agent.clone();
        Self::wait("the request reaches the agent", move || agent.asked().len() == before + 1).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn words_said_while_desk_works_change_its_work_and_give_one_answer() {
    let mut phone = Phone::call().await;
    let agent = phone.agent.clone();
    *agent.adds.lock().unwrap() = [Added::Taken, Added::Later].into();
    phone.ask("Zmień kolor.").await;
    agent.turn.push("Będzie zielony. ");
    phone.say("Na niebieski.").await;
    phone.say("I pogrub.").await;
    phone.say("Mhm.").await;
    phone.say("Tylko nagłówek.").await;
    Phone::wait("all is recognized", || agent.recognized.load(Ordering::Acquire) == 5).await;
    agent.turn.taken();
    agent.answer("Jest niebieski.");
    Phone::wait("what had to wait goes out", || agent.asked().len() == 2).await;
    agent.answer("Nagłówek jest niebieski i pogrubiony.");
    phone.until("it is read", |seen| seen.count("listening") == 2).await;

    assert_eq!(agent.asked(), ["Zmień kolor.".to_string(), added_words("I pogrub.\nTylko nagłówek.")]);
    assert_eq!(*agent.added.lock().unwrap(), ["Na niebieski.", "I pogrub."], "nothing is given twice, and the order stays");
    assert_eq!(phone.seen.lock().unwrap().answers(), ["Nagłówek jest niebieski i pogrubiony."]);
    assert_eq!(agent.spoken.lock().unwrap().last().unwrap(), "Nagłówek jest niebieski i pogrubiony.");
    assert!(!agent.spoken.lock().unwrap().iter().any(|text| text.contains("Jest niebieski")));

    phone.ask("Dzięki, co dalej?").await;
    assert_eq!(agent.asked()[2], "Dzięki, co dalej?", "a new request after the answer is only that");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_that_was_interrupted_gets_both_together() {
    let mut phone = Phone::call().await;
    let agent = phone.agent.clone();
    agent.adds.lock().unwrap().push_back(Added::Restart);
    phone.ask("Zmień kolor.").await;
    phone.ask("Na niebieski.").await;
    assert_eq!(agent.asked()[1], "Zmień kolor.\nNa niebieski.");
    agent.answer("Jest niebieski.");
    phone.until("it is read", |seen| seen.count("listening") == 2).await;
    let seen = phone.seen.lock().unwrap();
    assert_eq!((seen.answers(), seen.count("error")), (vec!["Jest niebieski."], 0));
}

#[tokio::test(flavor = "multi_thread")]
async fn words_recognized_after_the_turn_come_before_its_answer_is_heard() {
    let mut phone = Phone::call().await;
    let agent = phone.agent.clone();
    phone.ask("Zmień kolor.").await;
    agent.recognition(true);
    phone.say("Na niebieski.").await;
    Phone::wait("recognition has it", || agent.words.lock().unwrap().is_empty()).await;
    agent.answer("Jest zielony.");
    phone.until("the turn has ended", |seen| !seen.answers().is_empty()).await;
    assert!(phone.seen.lock().unwrap().voice.is_empty(), "the answer waits for what was said");
    agent.recognition(false);
    Phone::wait("a new request", || agent.asked().len() == 2).await;
    assert_eq!(agent.asked()[1], added_words("Na niebieski."));
    assert!(agent.added.lock().unwrap().is_empty());
    agent.answer("Jest niebieski.");
    phone.until("it is read", |seen| seen.count("listening") == 2).await;
    let seen = phone.seen.lock().unwrap();
    assert_eq!(seen.count("barge_in"), 1, "the phone showed the first answer already");
    let generations: std::collections::BTreeSet<_> = seen.voice.iter().map(|(generation, _)| generation).collect();
    assert_eq!((generations.len(), seen.voice.len()), (1, 5), "only the second answer was heard");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_cough_quiets_desk_and_words_end_its_answer() {
    let mut phone = Phone::call().await;
    let agent = phone.agent.clone();
    agent.frames.store(200, Ordering::Release); // four seconds
    phone.ask("Opowiedz.").await;
    agent.answer("Długa odpowiedź.");
    phone.until("Desk speaks", |seen| seen.voice.len() > SPEAKING).await;
    phone.sound(10, 0.0).await;
    phone.say("").await;
    phone.until("Desk goes on to the end", |seen| seen.count("listening") == 2).await;
    {
        let seen = phone.seen.lock().unwrap();
        let hush = seen.voice.iter().position(|(_, number)| *number == 0).expect("Desk went quiet");
        assert!(seen.voice[..hush].iter().map(|(_, number)| *number).eq(1..=hush as i16));
        let again: Vec<i16> = seen.voice[hush + 1..].iter().map(|(_, number)| *number).filter(|number| *number != 0).collect();
        assert!(again[0] <= hush as i16 + 1 && hush as i16 - again[0] < 75, "{hush} {}", again[0]);
        assert!(again.iter().copied().eq(again[0]..=200), "nothing is left out");
        assert_eq!(seen.count("barge_in"), 0, "an answer that goes on was not interrupted");
    }
    assert_eq!(agent.asked().len(), 1);

    phone.ask("Jeszcze raz.").await;
    agent.answer("Druga odpowiedź.");
    let before = phone.seen.lock().unwrap().voice.len();
    phone.until("Desk speaks again", |seen| seen.voice.len() > before + SPEAKING).await;
    phone.sound(10, 0.0).await;
    phone.ask("A jutro?").await;
    let seen = phone.seen.lock().unwrap();
    assert_eq!((seen.count("barge_in"), agent.asked()[2].as_str()), (1, "A jutro?"));
    assert!(seen.voice.last().unwrap().1 < 200, "the interrupted answer does not go on");
}

/// Far below what was needed once, and with gaps between the syllables: two frames of silence after every four.
#[tokio::test(flavor = "multi_thread")]
async fn a_quiet_voice_with_gaps_interrupts_desk_and_a_knock_does_not() {
    let mut phone = Phone::call().await;
    let agent = phone.agent.clone();
    agent.frames.store(300, Ordering::Release);
    phone.ask("Opowiedz.").await;
    agent.answer("Długa odpowiedź.");
    phone.until("Desk speaks", |seen| seen.voice.len() > SPEAKING).await;
    phone.sound(26, 0.0).await;
    phone.sound(3, 14_000.0).await;
    phone.sound(20, 0.0).await;
    assert!(phone.seen.lock().unwrap().voice.iter().all(|(_, number)| *number != 0), "a knock");
    agent.words.lock().unwrap().push_back("A jutro?");
    for _ in 0..5 {
        phone.sound(4, 700.0).await;
        phone.sound(2, 0.0).await;
    }
    phone.until("Desk is quiet before the words end", |seen| seen.voice.last().unwrap().1 == 0).await;
    phone.sound(50, 0.0).await;
    Phone::wait("the words reach the agent", || agent.asked().len() == 2).await;
    assert_eq!((agent.asked()[1].as_str(), phone.seen.lock().unwrap().count("barge_in")), ("A jutro?", 1));
}

/// The phone plays Desk aloud in real time and sends a part of it back, 100 ms later. After six seconds a person talks, or
/// more of Desk comes back. The call, and how long it took then until Desk went quiet.
async fn aloud(back: f32, later: f32, person: f32, recognized_as: &'static str) -> (Phone, Duration) {
    let mut phone = Phone::call().await;
    let agent = phone.agent.clone();
    phone.ask("Opowiedz.").await;
    *agent.sound.lock().unwrap() = super::cut_in::tests::voice(17, 0.11, 12.0);
    agent.answer("Długa odpowiedź.");
    phone.until("Desk speaks", |seen| !seen.voice.is_empty()).await;
    let person: Vec<f32> = super::cut_in::tests::voice(23, person, 3.0);
    let mut air: VecDeque<Vec<f32>> = std::iter::repeat_n(vec![0.0; FRAME_SAMPLES], 5).collect();
    let mut clock = tokio::time::interval(Duration::from_millis(20));
    let begins = 300; // six seconds
    let mut began = Instant::now();
    for frame in 0..begins + 150 {
        clock.tick().await;
        if frame == begins {
            assert_eq!(phone.seen.lock().unwrap().hushed, None, "Desk interrupted itself, {back} of it came back");
            agent.words.lock().unwrap().push_back(recognized_as);
            began = Instant::now();
        }
        air.push_back(phone.seen.lock().unwrap().buffer.pop_front().unwrap_or_else(|| vec![0.0; FRAME_SAMPLES]));
        let echo = air.pop_front().unwrap();
        let from = |frame: usize| person.iter().skip(frame * FRAME_SAMPLES).copied().chain(std::iter::repeat(0.0));
        let mine: Vec<f32> = if frame < begins { vec![0.0; FRAME_SAMPLES] } else { from(frame - begins).take(FRAME_SAMPLES).collect() };
        let back = if frame < begins { back } else { later };
        let pcm: Vec<f32> = (0..FRAME_SAMPLES).map(|i| echo.get(i).copied().unwrap_or(0.0) * back + mine[i]).collect();
        let payload = [phone.seq.to_be_bytes().as_slice(), &encode_adpcm(&f32_to_i16(&pcm), &mut 0)].concat();
        phone.seq += 1;
        write_binary_frame(&mut phone.up, TAG_AUDIO_UP, &payload).await.unwrap();
        let hushed = phone.seen.lock().unwrap().hushed;
        if let Some(hushed) = hushed {
            return (phone, hushed - began);
        }
    }
    panic!("Desk went on, {back} of it came back");
}

/// At the ear little of Desk comes back, on the loudspeaker much; a person at the ear is quiet too.
#[tokio::test(flavor = "multi_thread")]
async fn desk_does_not_hear_itself_but_a_person() {
    let ((_, ear), (_, loudspeaker)) = tokio::join!(aloud(0.02, 0.02, 0.025, "A jutro?"), aloud(0.22, 0.22, 0.12, "A jutro?"));
    eprintln!("quiet after {ear:?} at the ear and {loudspeaker:?} on the loudspeaker");
    // The sound of the test is exact, the clock of a busy computer is not.
    assert!(ear < Duration::from_millis(600) && loudspeaker < Duration::from_millis(600), "{ear:?} {loudspeaker:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn desk_on_the_loudspeaker_does_not_answer_its_own_words() {
    let (mut phone, _) = aloud(0.02, 0.3, 0.0, "Długa odpowiedź").await;
    let agent = phone.agent.clone();
    let before = phone.seen.lock().unwrap().voice.len();
    phone.sound(60, 0.0).await;
    Phone::wait("it is recognized", || agent.recognized.load(Ordering::Acquire) == 2).await;
    phone.until("Desk goes on", |seen| seen.voice.len() > before + 20).await;
    assert_eq!((agent.asked().len(), phone.seen.lock().unwrap().count("barge_in")), (1, 0));
}

#[tokio::test(flavor = "multi_thread")]
async fn stop_ends_the_work_and_is_not_a_request() {
    let mut phone = Phone::call().await;
    let agent = phone.agent.clone();
    phone.ask("Zmień kolor.").await;
    phone.say("Stop, przestań!").await;
    phone.until("Desk says so", |seen| seen.count("listening") == 2).await;
    assert_eq!((agent.stops.load(Ordering::Acquire), agent.asked().len()), (1, 1));
    assert_eq!(*agent.spoken.lock().unwrap(), [tr!("Przerwane.", "Stopped.")]);
}

#[tokio::test(flavor = "multi_thread")]
async fn stop_said_to_an_answer_only_quiets_it() {
    let mut phone = Phone::call().await;
    let agent = phone.agent.clone();
    agent.frames.store(200, Ordering::Release);
    phone.ask("Opowiedz.").await;
    agent.answer("Długa odpowiedź.");
    phone.until("Desk speaks", |seen| seen.voice.len() > SPEAKING).await;
    phone.sound(10, 0.0).await;
    phone.say("Stop.").await;
    phone.until("it is quiet", |seen| seen.count("barge_in") == 1).await;
    assert_eq!((agent.stops.load(Ordering::Acquire), agent.asked().len(), agent.spoken.lock().unwrap().len()), (0, 1, 1));
    assert_eq!(phone.seen.lock().unwrap().count("final"), 1, "the phone goes back to listening");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_locked_desk_and_a_closed_call_take_no_more_words() {
    for lock in [true, false] {
        let mut phone = Phone::call().await;
        let agent = phone.agent.clone();
        phone.ask("Zmień kolor.").await;
        agent.recognition(true);
        phone.say("Na niebieski.").await;
        Phone::wait("recognition has it", || agent.words.lock().unwrap().is_empty()).await;
        if lock {
            agent.locked.store(true, Ordering::Release);
            phone.until("the stream is closed", |seen| seen.closed).await;
        } else {
            phone.up.shutdown().await.unwrap();
            phone.until("the stream is closed", |seen| seen.closed).await;
        }
        let bridge = Arc::downgrade(&agent);
        agent.recognition(false);
        Phone::wait("the words are recognized", || agent.recognized.load(Ordering::Acquire) == 2).await;
        agent.answer("Jest zielony.");
        drop(phone);
        drop(agent);
        // Nothing of the call is left: no thread that listens, asks or speaks.
        Phone::wait("the call is cleaned up", || bridge.strong_count() == 0 || bridge.upgrade().is_some_and(|agent| {
            assert!(agent.added.lock().unwrap().is_empty() && agent.asked().len() == 1 && agent.spoken.lock().unwrap().is_empty());
            false
        })).await;
    }
}
