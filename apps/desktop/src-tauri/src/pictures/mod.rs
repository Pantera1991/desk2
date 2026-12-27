//! Pictures in a conversation. An agent describes one, and Desk has it made by a tool the person already has:
//! Antigravity, and when it is missing or its limit is used up, Codex. One at a time, and only so many in one
//! conversation, because they come out of the person's own limit.
pub mod host;
pub mod run;

use crate::artifacts::store::Draft;
use crate::artifacts::tools::Caller;
use crate::artifacts::{Artifact, Format};
use run::{Fail, Made, Order};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Mutex, TryLockError};
use std::time::Duration;

pub const TOOL: &str = "make_picture";
pub const DEFAULT_PER_CHAT: u32 = 5;
pub const MAX_PER_CHAT: u32 = 50;
pub const SHAPES: [&str; 5] = ["16:9", "1:1", "4:3", "3:4", "9:16"];
const MAX_DESCRIPTION: usize = 2000;
/// A reference for a model needs no more.
const REFERENCE_SIDE: u32 = 1600;
/// How long a used up limit is believed when nobody says when it ends.
const LIMIT_SECS: u64 = 60 * 60;
/// A conversation that made nothing for this long starts counting anew.
const REMEMBERED_MS: i64 = 30 * 86_400_000;
const FILE: &str = "pictures.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Way {
    Antigravity,
    Codex,
}

impl Way {
    const ALL: [Self; 2] = [Self::Antigravity, Self::Codex];

    /// Whose limit it uses, as the person reads it under the picture.
    pub fn from(self) -> &'static str {
        match self {
            Self::Antigravity => "Google (Antigravity)",
            Self::Codex => "ChatGPT (Codex)",
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Antigravity => "Antigravity",
            Self::Codex => "Codex",
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Settings {
    pub on: bool,
    pub per_chat: u32,
}

pub fn definition() -> Value {
    json!({
        "name": TOOL,
        "description": "Make one picture from a description and show it to the person in this conversation. Use it when an illustration, an example photo or a background says more than words, or when the person asks for a picture. Never for numbers, charts, diagrams, screens or anything with text: pictures get those wrong, so use a card or an SVG. Never alter photos of real people and never picture a real person: not their face, body, clothes, or a place they were not at. It uses the person's own limit at Google (Antigravity) or ChatGPT (Codex) and takes about a minute; the description is sent there, nothing else of this conversation is, so leave names and private details out of it. One picture for one call, a few in one conversation. When it answers that a limit is used up, do not call it again. No approval.",
        "inputSchema": {
            "type": "object",
            "required": ["description"],
            "properties": {
                "description": { "type": "string", "minLength": 1, "maxLength": MAX_DESCRIPTION, "description": "What the picture shows: subject, setting, light, style. English works best." },
                "name": { "type": "string", "maxLength": 120, "description": "A short caption for the person, in their language." },
                "shape": { "type": "string", "enum": SHAPES, "description": "Width to height; 16:9 when left out." },
                "like": { "type": "string", "description": "A picture to follow the look of: a .png, .jpg or .webp file in the folder of this session. Never a photo of a real person." }
            },
            "additionalProperties": false
        }
    })
}

/// What a call needs from the rest of Desk. The tests give their own.
pub trait World {
    fn settings(&self) -> Settings;
    /// Until when the limit of a tool is used up, Unix seconds, when that is known without a try.
    fn spent(&self, way: Way) -> Option<u64>;
    fn run(&self, way: Way, order: &Order) -> Result<Made, Fail>;
    fn save(&self, name: &str, draft: Draft) -> Result<Artifact, String>;
    /// The agent that asked was stopped.
    fn stopped(&self) -> bool;
    fn locked(&self) -> bool;
    fn now(&self) -> u64;
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Count {
    made: u32,
    at_ms: i64,
}

pub struct Pictures {
    support: PathBuf,
    /// Held while a picture is made: one at a time.
    turn: Mutex<()>,
    /// Limits met by a try, Unix seconds until which nobody asks again.
    spent: Mutex<BTreeMap<Way, u64>>,
}

impl Pictures {
    pub fn new(support: PathBuf) -> Self {
        Self { support, turn: Mutex::new(()), spent: Mutex::default() }
    }

    pub fn make(&self, who: &Caller, args: &Value, world: &dyn World) -> Result<Value, String> {
        let settings = world.settings();
        if !settings.on {
            return Err(tr!("Obrazki w rozmowie są wyłączone w ustawieniach Deska.", "Pictures in conversations are switched off in Desk's settings.").to_string() + instead());
        }
        let (order, name) = order(who, args)?;
        let left = self.reserve(&who.session, settings.per_chat, world.now())?;
        let made = self.first(&order, world);
        // Nothing was drawn, so nothing is counted. A run that ended with no picture may have used the limit.
        if matches!(made, Err((_, false))) {
            self.give_back(&who.session);
        }
        let (way, made) = made.map_err(|(why, _)| why)?;
        let draft = Draft { bytes: made.bytes, format: made.format, note: order.description.clone(), author: who.author(), token: None };
        let artifact = world.save(&name, draft)?;
        Ok(json!({
            "picture": artifact.id, "version": artifact.latest().n, "name": artifact.name, "shape": order.shape,
            "from": way.from(), "leftInChat": left,
            "next": tr!(
                "Obrazek jest już pokazany w rozmowie. Nie wklejaj go drugi raz i nie opisuj, co na nim jest.",
                "The picture is already shown in the conversation. Do not paste it again or describe what is on it."
            ),
        }))
    }

    /// The first tool that can. The flag of an error: whether a tool worked on the picture.
    fn first(&self, order: &Order, world: &dyn World) -> Result<(Way, Made), (String, bool)> {
        let _turn = loop {
            match self.turn.try_lock() {
                Ok(turn) => break turn,
                Err(TryLockError::Poisoned(turn)) => break turn.into_inner(),
                Err(TryLockError::WouldBlock) => {
                    may_start(world)?;
                    std::thread::sleep(Duration::from_millis(100));
                }
            }
        };
        let mut reasons = vec![];
        for way in Way::ALL {
            // Desk may have been locked while this one waited for its turn.
            may_start(world)?;
            let now = world.now();
            let met = self.spent.lock().unwrap_or_else(|e| e.into_inner()).get(&way).copied();
            if let Some(until) = met.filter(|until| *until > now).or_else(|| world.spent(way)) {
                reasons.push(limit(way, Some(until)));
                continue;
            }
            match world.run(way, order) {
                Ok(made) => return Ok((way, made)),
                Err(Fail::Missing) => reasons.push(tr!(format!("{} nie jest zainstalowany", way.name()), format!("{} is not installed", way.name()))),
                Err(Fail::SignedOut) => reasons.push(tr!(format!("{} nie ma zalogowanego konta z planem", way.name()), format!("{} has no signed in account with a plan", way.name()))),
                Err(Fail::Limit(until)) => {
                    let until = until.filter(|u| *u > now);
                    self.spent.lock().unwrap_or_else(|e| e.into_inner()).insert(way, until.unwrap_or(now + LIMIT_SECS));
                    reasons.push(limit(way, until));
                }
                // The other tool would only repeat the cost. A run that was stopped counts too: the order was already sent,
                // and an agent that stops its own calls must not get more of them.
                Err(fail) => return Err((failed(way, &fail), true)),
            }
        }
        let reasons = reasons.join("; ");
        Err((tr!(format!("Nie da się teraz zrobić obrazka: {reasons}."), format!("No picture can be made now: {reasons}.")) + instead(), false))
    }

    fn counts<T>(&self, change: impl FnOnce(&mut BTreeMap<String, Count>) -> T) -> Result<T, String> {
        let path = self.support.join(FILE);
        crate::accounts::with_store_lock(&self.support, FILE, || {
            let mut all = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
            let out = change(&mut all);
            crate::accounts::write_atomic(&path, &serde_json::to_vec(&all).map_err(|e| e.to_string())?)?;
            Ok(out)
        })
    }

    /// Counts a picture before it is made, so that several calls at once cannot go over. Answers how many are left.
    fn reserve(&self, chat: &str, most: u32, now: u64) -> Result<u32, String> {
        let now = now as i64 * 1000;
        let left = self.counts(|all| {
            all.retain(|_, c| now - c.at_ms < REMEMBERED_MS);
            let count = all.entry(chat.into()).or_insert(Count { made: 0, at_ms: now });
            let left = most.checked_sub(count.made + 1)?;
            *count = Count { made: count.made + 1, at_ms: now };
            Some(left)
        })?;
        left.ok_or_else(|| {
            tr!(
                format!("W tej rozmowie są już wszystkie obrazki, na które pozwalają ustawienia Deska ({most})."),
                format!("This conversation already has all the pictures that Desk's settings allow ({most}).")
            ) + instead()
        })
    }

    fn give_back(&self, chat: &str) {
        let _ = self.counts(|all| all.get_mut(chat).map(|c| c.made = c.made.saturating_sub(1)));
    }
}

/// The first line is for the person, this one for the agent.
fn instead() -> &'static str {
    tr!(
        "\nNie próbuj ponownie. Jeśli rysunek jest potrzebny, narysuj kartę albo SVG; jeśli nie, odpowiedz słowami.",
        "\nDo not try again. If a drawing is needed, draw a card or an SVG; if not, answer in words."
    )
}

/// Like other work that an agent hands over, a picture is not started while Desk is locked.
pub fn locked() -> String {
    tr!("Desk jest zablokowany, więc nie zamawia obrazków.", "Desk is locked, so it orders no pictures.").to_string() + instead()
}

fn may_start(world: &dyn World) -> Result<(), (String, bool)> {
    if world.stopped() {
        Err((stopped(), false))
    } else if world.locked() {
        Err((locked(), false))
    } else {
        Ok(())
    }
}

fn stopped() -> String {
    tr!("Przerwano rysowanie obrazka.", "The picture was stopped.").into()
}

fn limit(way: Way, until: Option<u64>) -> String {
    use chrono::TimeZone;
    let at = until.and_then(|u| chrono::Local.timestamp_opt(u as i64, 0).single()).map(|t| {
        let today = t.date_naive() == chrono::Local::now().date_naive();
        t.format(if today { "%H:%M" } else { "%d.%m %H:%M" }).to_string()
    });
    let name = way.from();
    match at {
        Some(at) => tr!(format!("limit {name} jest wykorzystany do {at}"), format!("the limit of {name} is used up until {at}")),
        None => tr!(format!("limit {name} jest wykorzystany"), format!("the limit of {name} is used up")),
    }
}

fn failed(way: Way, fail: &Fail) -> String {
    let name = way.name();
    let what = match fail {
        Fail::Stopped => return stopped(),
        Fail::Timeout => tr!(format!("{name} nie skończył obrazka w {} s.", run::TIMEOUT.as_secs()), format!("{name} did not finish the picture in {} s.", run::TIMEOUT.as_secs())),
        Fail::Strayed(_) => tr!(
            format!("Desk zatrzymał {name}: zamiast rysować, chciał zrobić coś innego."),
            format!("Desk stopped {name}: it wanted to do something else than draw.")
        ),
        Fail::NoPicture => tr!(format!("{name} nie zrobił obrazka z tego opisu."), format!("{name} made no picture from this description.")),
        Fail::NotAPicture(why) => tr!(format!("Plik od {name} nie nadaje się do pokazania: {why}"), format!("The file from {name} cannot be shown: {why}")),
        _ => tr!(format!("{name} zakończył się błędem."), format!("{name} ended with an error.")),
    };
    what + instead()
}

fn order(who: &Caller, args: &Value) -> Result<(Order, String), String> {
    let known = ["description", "name", "shape", "like"];
    if let Some(strange) = args.as_object().into_iter().flatten().map(|(k, _)| k).find(|k| !known.contains(&k.as_str())) {
        return Err(tr!(format!("Nieznane pole: {strange}."), format!("Unknown field: {strange}.")));
    }
    let text = |key: &str, most: usize| match &args[key] {
        Value::Null => Ok(String::new()),
        Value::String(s) if s.chars().count() <= most => {
            let clean: String = s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
            Ok(clean.split_whitespace().collect::<Vec<_>>().join(" "))
        }
        _ => Err(tr!(format!("Pole „{key}” musi być tekstem do {most} znaków."), format!("The field \"{key}\" must be text of at most {most} characters."))),
    };
    let description = text("description", MAX_DESCRIPTION)?;
    if description.is_empty() {
        return Err(tr!("Opisz, co ma być na obrazku.", "Describe what the picture shows.").into());
    }
    let shape = match text("shape", 10)? {
        s if s.is_empty() => SHAPES[0].to_string(),
        s if SHAPES.contains(&s.as_str()) => s,
        _ => return Err(tr!(format!("Pole „shape” może mieć wartość: {}.", SHAPES.join(", ")), format!("The field \"shape\" can be: {}.", SHAPES.join(", ")))),
    };
    let like = match text("like", 4000)? {
        file if file.is_empty() => None,
        file => {
            let (bytes, format) = crate::artifacts::tools::read_file(&who.folder, &file)?;
            if !matches!(format, Format::Png | Format::Jpeg | Format::Webp) {
                return Err(tr!("Wzorem może być plik .png, .jpg albo .webp.", "The reference can be a .png, .jpg or .webp file.").into());
            }
            // Made anew: the place and the camera written in a photo do not leave the computer.
            Some(crate::phone::picture::jpeg(&bytes, REFERENCE_SIDE)?)
        }
    };
    let mut name = text("name", 120)?;
    if name.is_empty() {
        name = description.chars().take(60).collect();
    }
    Ok((Order { description, shape, like }, name))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::artifacts::Kind;
    use crate::artifacts::store::Store;
    use run::tests::Fake;
    use std::cell::{Cell, RefCell};
    use std::sync::atomic::{AtomicUsize, Ordering};

    const DRAWS: &str = "cp \"$T/a.png\" \"$BRAIN/desk_picture.png\"\necho '{\"event\":\"result\",\"result\":{\"status\":\"SUCCESS\"}}'";
    const SPENT: &str = "echo '{\"event\":\"result\",\"result\":{\"status\":\"ERROR\",\"error\":\"quota\"}}'";
    const DRAWS_TOO: &str = "cp \"$T/b.png\" \"$MADE/b.png\"";

    struct Desk {
        fake: Fake,
        store: Store,
        settings: Cell<Settings>,
        known: Cell<Option<u64>>,
        now: Cell<u64>,
        runs: RefCell<Vec<Way>>,
    }

    impl World for Desk {
        fn settings(&self) -> Settings {
            self.settings.get()
        }
        fn spent(&self, way: Way) -> Option<u64> {
            self.known.get().filter(|_| way == Way::Antigravity)
        }
        fn run(&self, way: Way, order: &Order) -> Result<Made, Fail> {
            self.runs.borrow_mut().push(way);
            self.fake.run(way, order, Duration::from_secs(20), &|| false)
        }
        fn save(&self, name: &str, draft: Draft) -> Result<Artifact, String> {
            self.store.create("/p", name, Kind::Other, draft)
        }
        fn stopped(&self) -> bool {
            false
        }
        fn locked(&self) -> bool {
            false
        }
        fn now(&self) -> u64 {
            self.now.get()
        }
    }

    impl Desk {
        fn new() -> Self {
            let fake = Fake::new();
            Self {
                store: Store::new(fake.path("artifacts")),
                settings: Cell::new(Settings { on: true, per_chat: 2 }),
                known: Cell::default(),
                now: Cell::new(1_900_000_000),
                runs: RefCell::default(),
                fake,
            }
        }

        fn pictures(&self) -> Pictures {
            Pictures::new(self.fake.path("support"))
        }

        fn who(&self, chat: &str) -> Caller {
            Caller {
                agent: "claude".into(), session: chat.into(), tile: None, lead: None,
                folder: self.fake.tmp.path().into(), project: "/p".into(), token: "fixture".into(),
            }
        }
    }

    fn kite() -> Value {
        json!({ "description": "A red kite over a field", "name": "Latawiec" })
    }

    #[test]
    fn a_picture_is_saved_as_an_artifact_and_says_whose_limit_it_used() {
        let desk = Desk::new();
        desk.fake.agy(DRAWS);
        let out = desk.pictures().make(&desk.who("a"), &kite(), &desk).unwrap();
        assert_eq!((&out["name"], &out["from"], &out["leftInChat"], &out["shape"]), (&json!("Latawiec"), &json!("Google (Antigravity)"), &json!(1), &json!("16:9")));
        let (artifact, bytes) = desk.store.read(out["picture"].as_str().unwrap(), None).unwrap();
        assert_eq!((artifact.kind, artifact.format, artifact.latest().note.as_str()), (Kind::Other, Format::Png, "A red kite over a field"));
        assert_eq!(bytes, std::fs::read(desk.fake.path("a.png")).unwrap());
        // It must not look like an answer of save_artifact, which has a card of its own.
        assert!(out.get("artifact").is_none() && out.get("card").is_none());
    }

    #[test]
    fn codex_draws_when_antigravity_cannot_and_a_used_up_limit_is_not_asked_again() {
        let desk = Desk::new();
        let pictures = desk.pictures();
        desk.settings.set(Settings { on: true, per_chat: 9 });
        desk.fake.codex(DRAWS_TOO);
        let from = |chat: &str| pictures.make(&desk.who(chat), &kite(), &desk).unwrap()["from"].clone();
        assert_eq!(from("a"), "ChatGPT (Codex)", "no Antigravity");
        desk.fake.agy(SPENT);
        assert_eq!(from("a"), "ChatGPT (Codex)");
        desk.runs.borrow_mut().clear();
        assert_eq!(from("b"), "ChatGPT (Codex)");
        assert_eq!(*desk.runs.borrow(), [Way::Codex], "also another conversation does not ask again");
        // Later it is asked again, unless its own numbers already say that it is empty.
        desk.now.set(desk.now.get() + LIMIT_SECS + 1);
        desk.fake.agy(DRAWS);
        assert_eq!(from("a"), "Google (Antigravity)");
        desk.known.set(Some(desk.now.get() + 60));
        assert_eq!(from("a"), "ChatGPT (Codex)");
    }

    #[test]
    fn with_no_tool_the_agent_hears_why_and_what_to_do_and_nothing_is_counted() {
        let desk = Desk::new();
        let pictures = desk.pictures();
        for _ in 0..3 {
            let said = pictures.make(&desk.who("a"), &kite(), &desk).unwrap_err();
            assert!(said.contains("Antigravity nie jest zainstalowany") && said.contains("Codex nie jest") && said.contains("SVG"), "{said}");
        }
        desk.fake.agy(SPENT);
        let said = pictures.make(&desk.who("a"), &kite(), &desk).unwrap_err();
        assert!(said.lines().next().unwrap().contains("limit Google (Antigravity) jest wykorzystany"), "{said}");
        assert_eq!(desk.store.list().len(), 0);
        // Codex refuses too: the next call asks neither.
        desk.fake.codex(r#"echo '{"type":"turn.failed","error":{"message":"usage limit"}}'"#);
        pictures.make(&desk.who("a"), &kite(), &desk).unwrap_err();
        desk.runs.borrow_mut().clear();
        pictures.make(&desk.who("a"), &kite(), &desk).unwrap_err();
        assert!(desk.runs.borrow().is_empty());
    }

    #[test]
    fn a_conversation_has_its_own_number_of_pictures_also_after_a_restart() {
        let desk = Desk::new();
        desk.fake.agy(DRAWS);
        let make = |chat: &str| desk.pictures().make(&desk.who(chat), &kite(), &desk);
        assert_eq!(make("a").unwrap()["leftInChat"], 1);
        assert_eq!(make("a").unwrap()["leftInChat"], 0);
        assert!(make("a").unwrap_err().contains("(2)"));
        assert!(make("b").is_ok());
        // A run that ended without a picture counts: it may have used the limit.
        desk.fake.agy("rm \"$BRAIN\"/*\necho '{\"event\":\"result\",\"result\":{\"status\":\"SUCCESS\"}}'");
        assert!(make("b").unwrap_err().contains("nie zrobił obrazka"));
        desk.runs.borrow_mut().clear();
        assert!(make("b").unwrap_err().contains("(2)"));
        desk.settings.set(Settings { on: false, per_chat: 9 });
        assert!(make("c").unwrap_err().contains("wyłączone"));
        assert!(desk.runs.borrow().is_empty());
    }

    #[test]
    fn what_the_agent_sends_is_checked_before_anything_runs() {
        let desk = Desk::new();
        desk.fake.agy(DRAWS);
        std::fs::write(desk.fake.path("note.md"), "x").unwrap();
        for args in [
            json!({}),
            json!({ "description": " \n" }),
            json!({ "description": "x".repeat(MAX_DESCRIPTION + 1) }),
            json!({ "description": "x", "shape": "2:1" }),
            json!({ "description": "x", "tool": "codex" }),
            json!({ "description": "x", "like": "../../etc/hosts" }),
            json!({ "description": "x", "like": "note.md" }),
            json!({ "description": ["x"] }),
        ] {
            assert!(desk.pictures().make(&desk.who("a"), &args, &desk).is_err(), "{args}");
        }
        assert!(desk.runs.borrow().is_empty());
        let args = json!({ "description": "Two\nlines\u{7}", "like": "b.png", "shape": "1:1" });
        let out = desk.pictures().make(&desk.who("a"), &args, &desk).unwrap();
        assert_eq!((&out["name"], &out["shape"]), (&json!("Two lines"), &json!("1:1")));
    }

    #[test]
    fn two_agents_at_once_get_their_pictures_one_after_the_other() {
        /// Stopped at once, or while it draws.
        struct Slow<'a>(&'a AtomicUsize, &'a AtomicUsize, bool, bool);
        /// Desk is locked while this one waits.
        struct Night;
        impl World for Night {
            fn settings(&self) -> Settings {
                Settings { on: true, per_chat: 9 }
            }
            fn spent(&self, _: Way) -> Option<u64> {
                None
            }
            fn run(&self, _: Way, _: &Order) -> Result<Made, Fail> {
                panic!("nothing starts while Desk is locked")
            }
            fn save(&self, _: &str, _: Draft) -> Result<Artifact, String> {
                Err(String::new())
            }
            fn stopped(&self) -> bool {
                false
            }
            fn locked(&self) -> bool {
                true
            }
            fn now(&self) -> u64 {
                1_900_000_000
            }
        }
        impl World for Slow<'_> {
            fn settings(&self) -> Settings {
                Settings { on: true, per_chat: 9 }
            }
            fn spent(&self, _: Way) -> Option<u64> {
                None
            }
            fn run(&self, _: Way, _: &Order) -> Result<Made, Fail> {
                self.1.fetch_max(self.0.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
                std::thread::sleep(Duration::from_millis(50));
                self.0.fetch_sub(1, Ordering::SeqCst);
                Err(if self.3 { Fail::Stopped } else { Fail::NoPicture })
            }
            fn save(&self, _: &str, _: Draft) -> Result<Artifact, String> {
                Err(String::new())
            }
            fn stopped(&self) -> bool {
                self.2
            }
            fn locked(&self) -> bool {
                false
            }
            fn now(&self) -> u64 {
                1_900_000_000
            }
        }
        let desk = Desk::new();
        let pictures = desk.pictures();
        let (now, most) = (AtomicUsize::new(0), AtomicUsize::new(0));
        let who: Vec<Caller> = ["a", "b", "c"].map(|chat| desk.who(chat)).into();
        std::thread::scope(|s| {
            for who in &who {
                let (pictures, world) = (&pictures, Slow(&now, &most, false, false));
                s.spawn(move || pictures.make(who, &kite(), &world).unwrap_err());
            }
        });
        assert_eq!(most.load(Ordering::SeqCst), 1);
        // An agent stopped while it waits for its turn leaves the line, and its picture is not counted.
        let turn = pictures.turn.lock().unwrap();
        assert!(pictures.make(&who[0], &kite(), &Slow(&now, &most, true, false)).unwrap_err().contains("Przerwano"));
        assert!(pictures.make(&who[0], &kite(), &Night).unwrap_err().contains("zablokowany"));
        drop(turn);
        assert!(pictures.make(&who[0], &kite(), &Night).unwrap_err().contains("zablokowany"));
        let counted = || pictures.counts(|all| all["a"].made).unwrap();
        assert_eq!(counted(), 1);
        // Stopped in the middle it is counted: the order was sent, and stopping must not be a way around the number.
        assert!(pictures.make(&who[0], &kite(), &Slow(&now, &most, false, true)).unwrap_err().contains("Przerwano"));
        assert_eq!(counted(), 2);
    }

    #[test]
    fn the_tool_says_what_it_is_for_and_leaves_real_people_alone() {
        let tool = definition();
        let text = tool["description"].as_str().unwrap();
        for word in ["illustration", "background", "charts", "real people", "Google", "ChatGPT", "do not call it again"] {
            assert!(text.contains(word), "{word}");
        }
        assert_eq!(tool["inputSchema"]["additionalProperties"], false);
    }
}
