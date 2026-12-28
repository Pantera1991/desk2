//! Notes when Desk stood still, so that a report "it hangs" has a time and a cause. The file `stalls.jsonl` in Desk's
//! support folder never leaves the computer: it holds only times, lengths, and names of commands and events.

use std::io::Write;
use std::path::Path;
use std::sync::Mutex;
use std::sync::mpsc;
use std::time::{Duration, Instant};
use tauri::ipc::Invoke;
use tauri::{AppHandle, Runtime};

const STALL: Duration = Duration::from_millis(250);
/// How often the main thread is asked whether it answers. Each question wakes it, so not more often.
const ASK_EVERY: Duration = Duration::from_secs(2);
/// Longer than this is a computer that slept.
const TOO_LONG: Duration = Duration::from_secs(600);
const MAX_BYTES: u64 = 256 * 1024;
const FILE: &str = "stalls.jsonl";
/// What the window may say it stood still on.
const EVENTS: [&str; 10] = ["tick", "keydown", "keyup", "keypress", "input", "beforeinput", "click", "pointerdown", "pointerup", "mousedown"];

/// The command that came last and when.
static LAST: Mutex<(String, Option<Instant>)> = Mutex::new((String::new(), None));

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Note<'a> {
    at: String,
    ms: u64,
    /// "command": this one held the main thread. "main": the main thread did not answer. "window": the page did not.
    place: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    event: Option<&'a str>,
    /// The last command, which need not be the cause.
    command: String,
    command_ago_ms: u64,
}

fn note(place: &'static str, event: Option<&'static str>, took: Duration) {
    if !(STALL..TOO_LONG).contains(&took) {
        return;
    }
    let (command, came) = LAST.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let ago = came.map_or(0, |at| at.elapsed().as_millis() as u64);
    let at = chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, false);
    // The disk may be what is slow.
    std::thread::spawn(move || {
        let line = Note { at, ms: took.as_millis() as u64, place, event, command, command_ago_ms: ago };
        let _ = append(&crate::env::support_dir(), &line);
    });
}

fn append(dir: &Path, line: &Note) -> std::io::Result<()> {
    static WRITING: Mutex<()> = Mutex::new(());
    let _writing = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let path = dir.join(FILE);
    if std::fs::metadata(&path).is_ok_and(|m| m.len() > MAX_BYTES) {
        let old = std::fs::read_to_string(&path)?;
        let half = old.lines().count() / 2;
        std::fs::write(&path, old.lines().skip(half).flat_map(|l| [l, "\n"]).collect::<String>())?;
    }
    let mut text = serde_json::to_string(line)?;
    text.push('\n');
    std::fs::OpenOptions::new().create(true).append(true).open(path)?.write_all(text.as_bytes())
}

/// Times every command where the main thread takes it. One marked `(async)` only starts there.
pub fn timed<R: Runtime>(handler: impl Fn(Invoke<R>) -> bool + Send + Sync + 'static) -> impl Fn(Invoke<R>) -> bool + Send + Sync + 'static {
    move |invoke| {
        let start = Instant::now();
        {
            let command = invoke.message.command();
            // Its own note says nothing about the cause.
            if command != "stall_note" {
                let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
                last.0.clear();
                last.0.push_str(command);
                last.1 = Some(start);
            }
        }
        let known = handler(invoke);
        note("command", None, start.elapsed());
        known
    }
}

/// Finds what is not a command: AppKit, menus, work sent to the main thread. A stall shorter than `ASK_EVERY` can fall
/// between two questions, and one that began before the question is noted as shorter than it was.
pub fn watch(app: &AppHandle) {
    let app = app.clone();
    let _ = std::thread::Builder::new().name("stall-watch".into()).spawn(move || {
        loop {
            std::thread::sleep(ASK_EVERY);
            let (answer, answered) = mpsc::channel();
            let asked = Instant::now();
            let ask = app.run_on_main_thread(move || {
                let _ = answer.send(());
            });
            if ask.is_err() || answered.recv().is_err() {
                return; // Desk is closing
            }
            note("main", None, asked.elapsed());
        }
    });
}

/// The page stood still (`src/lib/stalls.ts`).
#[tauri::command(async)]
pub fn stall_note(event: String, ms: u64) {
    if let Some(event) = EVENTS.into_iter().find(|e| *e == event) {
        note("window", Some(event), Duration::from_millis(ms));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_file_stays_small_and_keeps_the_newest() {
        let dir = tempfile::tempdir().unwrap();
        let line = |ms| Note { at: "2026-12-28T22:00:00.000+01:00".into(), ms, place: "command", event: None, command: "x".repeat(500), command_ago_ms: 0 };
        for ms in 0..1200 {
            append(dir.path(), &line(ms)).unwrap();
        }
        let text = std::fs::read_to_string(dir.path().join(FILE)).unwrap();
        assert!(text.len() as u64 <= MAX_BYTES + 1024, "{}", text.len());
        let last: serde_json::Value = serde_json::from_str(text.lines().last().unwrap()).unwrap();
        assert_eq!(last["ms"], 1199);
    }
}
