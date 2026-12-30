//! Claude Code's own spoken conversation (`/voice call`): Claude listens and speaks by itself, and passes what it is
//! asked to do to the session. Desk reads the state from the line under the composer and the words from the
//! transcript. The program tells neither in another way.

use serde_json::Value;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const START: &str = "/voice call";
/// Ctrl+X, then a letter: works also while Claude works, and leaves the composer alone.
pub const MUTE_KEYS: [&str; 2] = ["C-x", "m"];
pub const HANG_UP_KEYS: [&str; 2] = ["C-x", "h"];
/// Signing in and opening the microphone took about 2.5 s when tried.
pub const CONNECT_LIMIT: Duration = Duration::from_secs(20);
/// Said by Desk once Claude listens: a call begins in silence, so nobody would know that they can speak.
pub const READY: &str = "Słucham.";
/// Typed into the session as the call begins. The model that speaks takes the language from what it hears first, and one
/// short word ("Siemano") made it answer in English; Claude Code has no setting for that.
pub const IN_POLISH: &str = "Rozmawiamy wyłącznie po polsku, od pierwszego słowa, także wtedy, gdy powiem coś krótkiego albo niewyraźnego. Na to nie odpowiadaj głosem, napisz tylko: OK";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Connecting,
    Listening,
    Thinking,
    Speaking,
    Muted,
}
impl Phase {
    /// `LiveMode` of the page.
    pub fn mode(self) -> &'static str {
        match self {
            Self::Connecting | Self::Thinking => "thinking",
            Self::Listening => "listening",
            Self::Speaking => "speaking",
            Self::Muted => "muted",
        }
    }
}

/// What stands in the composer now: the last line with its prompt sign.
pub fn composer(screen: &str) -> Option<&str> {
    screen.lines().rev().find_map(|l| l.trim_start().strip_prefix('❯')).map(str::trim)
}

/// The state of the call, from `✔ Call · listening · ctrl+x m to mute · ctrl+x h to hang up`. None: no call.
pub fn phase(screen: &str) -> Option<Phase> {
    // Only below the composer: the same words may stand in the conversation.
    // In a narrow tile the end of it, with the keys, is cut off.
    let line = screen
        .lines()
        .rev()
        .filter(|l| !l.trim().is_empty())
        .take_while(|l| !l.trim_start().starts_with(['❯', '─']))
        .take(4)
        .find(|l| l.contains("Call · "))?;
    let state = line.split("Call · ").nth(1)?.split('·').next()?.trim().to_lowercase();
    Some(match state.trim_end_matches('…') {
        "connecting" | "reconnecting" => Phase::Connecting,
        "listening" => Phase::Listening,
        "speaking" => Phase::Speaking,
        "muted" => Phase::Muted,
        _ => Phase::Thinking,
    })
}

/// Why there is no call (any more), for the person. None: the screen says nothing about it.
/// Matches only Claude Code program status lines (`⎿ ...`) or full program diagnostic sentences,
/// never ordinary conversation lines (`●`, `❯`, or prose discussing API limits or tools).
pub fn trouble(screen: &str) -> Option<&'static str> {
    const MIC_DENIED: &str = if cfg!(target_os = "macos") {
        "Claude nie ma zgody na mikrofon. Włącz ją w Ustawieniach systemowych → Prywatność i bezpieczeństwo → Mikrofon."
    } else if cfg!(windows) {
        "Claude nie ma zgody na mikrofon. Włącz ją w Ustawieniach Windows → Prywatność i zabezpieczenia → Mikrofon."
    } else {
        "Claude nie ma zgody na mikrofon. Sprawdź ustawienia mikrofonu (PipeWire / PulseAudio)."
    };
    const SOX_MISSING: &str = if cfg!(target_os = "macos") {
        "Claude wymaga narzędzia SoX do nagrywania głosu (brew install sox)."
    } else if cfg!(windows) {
        "Claude wymaga narzędzia SoX do nagrywania głosu (zainstaluj SoX i dodaj do PATH)."
    } else {
        "Claude wymaga narzędzia SoX do nagrywania głosu (sudo apt install sox)."
    };
    // Full program sentences that may appear with or without a `⎿` prefix, matched at the start of
    // a trimmed program line (never inside conversation turns).
    const PROGRAM_PREFIXES: [(&str, &str); 18] = [
        ("Voice mode needs a claude.ai login", "Rozmowa z Claude wymaga zalogowania na konto claude.ai."),
        ("Your login has expired", "Logowanie Claude wygasło. Uruchom w terminalu: claude auth login."),
        ("Voice mode is turned off", "Administrator konta Claude wyłączył rozmowy głosowe."),
        ("No microphone found", "Claude nie widzi mikrofonu."),
        ("No speaker found", "Claude nie widzi głośnika."),
        ("Claude Code can't use the microphone", MIC_DENIED),
        ("Microphone access is denied", MIC_DENIED),
        ("No audio detected from microphone", "Claude nie ma zgody na mikrofon lub mikrofon jest wyciszony."),
        ("Couldn't open the microphone", "Nie udało się włączyć mikrofonu lub głośnika."),
        ("No audio recording tool found", SOX_MISSING),
        ("You've hit your limit", "Skończył się limit konta Claude."),
        ("You've hit your usage limit", "Skończył się limit konta Claude."),
        ("Rate limit reached", "Skończył się limit konta Claude."),
        ("The voice service is busy", "Usługa głosowa Claude jest zajęta. Spróbuj za chwilę."),
        ("Call ended after a long silence", "Claude rozłączył się po dłuższej ciszy."),
        ("Voice mode is not available", "Rozmowy głosowe Claude nie są dostępne na tym koncie lub komputerze."),
        ("Unknown skill: voice", "Rozmowy głosowe Claude nie są dostępne na tym koncie lub komputerze."),
        ("Couldn't start the call", "Nie udało się połączyć z Claude. Sprawdź internet."),
    ];
    // Phrases matched ONLY inside an explicit Claude Code tool/status line (`⎿ ...`).
    const STATUS_ONLY: [(&str, &str); 7] = [
        ("needs a claude.ai login", "Rozmowa z Claude wymaga zalogowania na konto claude.ai."),
        ("can't use the microphone", MIC_DENIED),
        ("Please install sox", SOX_MISSING),
        ("usage limit", "Skończył się limit konta Claude."),
        ("rate limit", "Skończył się limit konta Claude."),
        ("Voice calls", "Rozmowy głosowe Claude nie są dostępne na tym koncie lub komputerze."),
        ("Call ended", "Połączenie z Claude zostało przerwane."),
    ];
    // The newest message counts: an earlier call in the same window may have ended badly too.
    screen.lines().rev().find_map(|raw| {
        let trimmed = raw.trim_start();
        if trimmed.is_empty() || trimmed.starts_with(['●', '❯']) {
            return None;
        }
        let (is_status, line) = match trimmed.strip_prefix('⎿') {
            Some(rest) => (true, rest.trim_start()),
            None => (false, trimmed),
        };
        if let Some((_, reason)) = PROGRAM_PREFIXES.iter().find(|(prefix, _)| line.starts_with(prefix)) {
            return Some(*reason);
        }
        if is_status {
            let lower = line.to_ascii_lowercase();
            if let Some((_, reason)) = STATUS_ONLY
                .iter()
                .find(|(words, _)| lower.contains(&words.to_ascii_lowercase()))
            {
                return Some(*reason);
            }
        } else if line.starts_with("Voice calls aren't available") {
            return Some("Rozmowy głosowe Claude nie są dostępne na tym koncie lub komputerze.");
        } else if line.starts_with("Call ended") {
            return Some("Połączenie z Claude zostało przerwane.");
        }
        None
    })
}

/// True when the error means `/voice call` simply is not enabled on this account/CLI,
/// so falling back to Claude dictation (`/voice hold`) makes sense.
/// False for microphone, login, rate-limit, or network failures where a second PTY would also fail.
pub fn can_fall_back_to_dictation(reason: &str) -> bool {
    reason.contains("nie są dostępne")
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Said {
    Person(String),
    Claude(String),
    /// Written by the session itself: Claude does not read this aloud when the question was typed.
    Written(String),
    TurnEnd,
}

/// One line of the transcript.
pub fn said(line: &str) -> Option<Said> {
    let v: Value = serde_json::from_str(line).ok()?;
    if v["isSidechain"] == true {
        return None;
    }
    if v["type"] == "assistant" {
        let text: Vec<_> = v["message"]["content"].as_array()?.iter().filter_map(|b| b["text"].as_str()).collect();
        return (!text.is_empty()).then(|| Said::Written(text.join("\n")));
    }
    match v["subtype"].as_str()? {
        "turn_duration" => Some(Said::TurnEnd),
        "voice_call_talk" if v["origin"]["kind"] == "voice-call" => {
            let talk = v["content"].as_str()?.split_once('\n')?.1.trim();
            if let Some(words) = talk.strip_prefix("User (voice):") {
                Some(Said::Person(words.trim().into()))
            } else {
                talk.strip_prefix("Claude (voice):").map(|words| Said::Claude(words.trim().into()))
            }
        }
        _ => None,
    }
}

/// `<config>/projects/<folder>/<id>.jsonl`. The name of the folder is Claude Code's own business.
pub fn transcript(config: &Path, id: &str) -> Option<PathBuf> {
    let name = format!("{id}.jsonl");
    std::fs::read_dir(config.join("projects")).ok()?.flatten().map(|dir| dir.path().join(&name)).find(|p| p.is_file())
}

/// Reads what was added to a transcript, whole lines only.
#[derive(Default)]
pub struct Tail {
    pos: u64,
    rest: Vec<u8>,
}
impl Tail {
    pub fn from_end(path: &Path) -> Self {
        Self { pos: std::fs::metadata(path).map_or(0, |m| m.len()), rest: Vec::new() }
    }

    pub fn read(&mut self, path: &Path) -> Vec<Said> {
        let Ok(mut file) = std::fs::File::open(path) else { return Vec::new() };
        if file.seek(SeekFrom::Start(self.pos)).is_err() {
            return Vec::new();
        }
        let before = self.rest.len();
        let _ = file.take(4 * 1024 * 1024).read_to_end(&mut self.rest);
        self.pos += (self.rest.len() - before) as u64;
        let Some(end) = self.rest.iter().rposition(|b| *b == b'\n') else { return Vec::new() };
        let done: Vec<u8> = self.rest.drain(..=end).collect();
        String::from_utf8_lossy(&done).lines().filter_map(said).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn screen(footer: &str) -> String {
        format!("❯ /voice call\n  ⎿  Started a call with Claude.\n──────────\n❯ \n──────────\n  Opus 5.6 | desk\n  ⏵⏵ auto mode on (shift+tab to cycle)\n{footer}\n\n\n")
    }

    #[test]
    fn the_line_under_the_composer_tells_the_state() {
        let at = |state: &str| phase(&screen(&format!("  ✔ Call · {state} · ctrl+x m to mute · ctrl+x h to hang up")));
        assert_eq!(at("connecting…"), Some(Phase::Connecting));
        assert_eq!(at("listening"), Some(Phase::Listening));
        assert_eq!(at("speaking"), Some(Phase::Speaking));
        assert_eq!(at("muted"), Some(Phase::Muted));
        assert_eq!(at("working on it"), Some(Phase::Thinking));
        // "Started a call" comes before the call can hear anything.
        assert_eq!(phase(&screen("")), None);
        assert_eq!(phase(&screen("  ✔ Call · listening · ctr…")), Some(Phase::Listening));
        assert_eq!(composer(&screen("")), Some(""));
        assert_eq!(composer("❯ /voice call\n ⎿ x\n──\n❯ mój szkic/voice call\n──\n  Opus"), Some("mój szkic/voice call"));
        let quoted = format!("● ✔ Call · listening · ctrl+x h to hang up\n{}", screen(""));
        assert_eq!(phase(&quoted), None);
    }

    #[test]
    fn says_why_there_is_no_call() {
        assert_eq!(trouble(&screen("")), None);
        assert!(trouble("  ⎿  Voice calls aren't available yet.").unwrap().contains("nie są dostępne"));
        assert!(trouble("Claude Code can't use the microphone. Allow it in system settings.").unwrap().contains("zgody na mikrofon"));
        assert!(trouble("Microphone access is denied.").unwrap().contains("zgody na mikrofon"));
        assert!(trouble("  ⎿  You've hit your usage limit.").unwrap().contains("limit"));
        assert!(trouble("You've hit your limit · resets 3pm").unwrap().contains("limit"));
        assert!(trouble("  ⎿  Rate limit reached.").unwrap().contains("limit"));
        assert!(trouble("No audio recording tool found. Please install sox.").unwrap().contains("SoX"));
        assert!(trouble("  ⎿  Please install sox to record audio.").unwrap().contains("SoX"));
        assert!(trouble("Call ended because the conversation got too long.\n  ⎿  Call ended after a long silence.").unwrap().contains("ciszy"));
        assert!(can_fall_back_to_dictation(trouble("Voice calls aren't available yet.").unwrap()));
        assert!(!can_fall_back_to_dictation(trouble("You've hit your usage limit.").unwrap()));
        assert!(!can_fall_back_to_dictation(trouble("Microphone access is denied.").unwrap()));

        // Ordinary conversation text mentioning rate limits or tools must NOT end the call.
        assert_eq!(trouble("● Obsłużymy błąd rate limit i usage limit w kliencie HTTP."), None);
        assert_eq!(trouble("❯ Jak obsłużyć rate limit i kiedy warto install sox w CI?"), None);
        assert_eq!(trouble("  When the API returns a rate limit or usage limit error, retry later."), None);
        assert_eq!(trouble("  If users hit your limit in the app, show a friendly message."), None);
        assert_eq!(trouble("  We can install sox in the container for audio tests."), None);
    }

    #[test]
    fn the_transcript_tells_who_said_what() {
        let talk = |words: &str| {
            serde_json::json!({"type":"system","subtype":"voice_call_talk","origin":{"kind":"voice-call"},
                "content":format!("[TALK FROM A VOICE CALL - NOT USER INPUT]\n{words}")}).to_string()
        };
        assert_eq!(said(&talk("User (voice): Zrób testy.")), Some(Said::Person("Zrób testy.".into())));
        assert_eq!(said(&talk("Claude (voice): Już robię.\nChwila.")), Some(Said::Claude("Już robię.\nChwila.".into())));
        let own = |v: Value| said(&v.to_string());
        assert_eq!(own(serde_json::json!({"type":"assistant","message":{"content":[{"type":"text","text":"OK"}]}})), Some(Said::Written("OK".into())));
        assert_eq!(own(serde_json::json!({"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash"}]}})), None);
        assert_eq!(own(serde_json::json!({"type":"assistant","isSidechain":true,"message":{"content":[{"type":"text","text":"x"}]}})), None);
        assert_eq!(own(serde_json::json!({"type":"system","subtype":"turn_duration"})), Some(Said::TurnEnd));
        // The same words typed by the person are no talk.
        assert_eq!(own(serde_json::json!({"type":"user","message":{"content":"User (voice): x"}})), None);
    }

    #[test]
    fn a_line_still_being_written_waits() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("projects/-tmp-x");
        std::fs::create_dir_all(&folder).unwrap();
        let path = folder.join("abc.jsonl");
        let line = r#"{"type":"system","subtype":"turn_duration","who":"ż"}"#;
        std::fs::write(&path, format!("{line}\n{}", &line[..20])).unwrap();
        assert_eq!(transcript(dir.path(), "abc"), Some(path.clone()));
        assert_eq!(transcript(dir.path(), "other"), None);
        let mut tail = Tail::default();
        assert_eq!(tail.read(&path), [Said::TurnEnd]);
        std::fs::write(&path, format!("{line}\n{line}\n")).unwrap();
        assert_eq!(tail.read(&path), [Said::TurnEnd]);
        assert_eq!(Tail::from_end(&path).read(&path), []);
    }
}
