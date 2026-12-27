//! Calls from the chat of a session. It has an agent of its own beside the terminal: no pane and no hooks. What happens
//! in it comes as chat events, and the window, which leads the chat, says the words in it as in the call of a bot.
use super::runtime::{Active, call_back, check_call_active, observe_and_ring, sessions};
use super::*;
use crate::chat::{ChatEvent, TILE_CHAT};
use crate::remote::Added;
use tauri::{AppHandle, Manager};

struct Ask {
    since: u64,
    /// What it asks consent for, when the agent describes it.
    what: Option<String>,
}

/// What the chats of the sessions do now, as far as a call is concerned.
#[derive(Default)]
pub(super) struct Watch {
    /// By session and request.
    asks: BTreeMap<(String, String), Ask>,
    /// Commands that run, by session and tool call.
    commands: BTreeMap<(String, String), serde_json::Value>,
}

impl Watch {
    /// The end of tests or of a deployment comes back as an event of the rules.
    fn see(&mut self, slug: &str, event: &ChatEvent, now: u64) -> Option<Event> {
        let key = |id: &str| (slug.to_string(), id.to_string());
        match event {
            ChatEvent::PermissionRequest { id, tool, summary, .. } => {
                let input: serde_json::Value = serde_json::from_str(summary).unwrap_or_default();
                let what = input["description"].as_str().filter(|words| !words.trim().is_empty()).map(str::to_string);
                self.asks.insert(key(id), Ask { since: now, what: what.or_else(|| Some(format!("zgodę na narzędzie {tool}"))) });
            }
            ChatEvent::PermissionCancelled { id } => self.answered(slug, id),
            ChatEvent::ToolCall { id, name, input, .. } if name == "Bash" => {
                if let Ok(input) = serde_json::from_str(input) {
                    self.commands.insert(key(id), input);
                }
            }
            ChatEvent::ToolResult { id, ok, output, .. } => {
                let input = self.commands.remove(&key(id))?;
                // Without an exit code it did not run to its end: refused or stopped.
                if !ok && !output.trim_start().starts_with("Exit code ") {
                    return None;
                }
                return command_event(id, &input, *ok);
            }
            ChatEvent::TurnStart | ChatEvent::TurnEnd { .. } => {
                self.asks.retain(|(of, _), _| of != slug);
                self.commands.retain(|(of, _), _| of != slug);
            }
            _ => {}
        }
        None
    }

    fn answered(&mut self, slug: &str, request: &str) {
        self.asks.remove(&(slug.to_string(), request.to_string()));
    }

    fn oldest(&self, slug: &str) -> Option<&Ask> {
        self.asks.iter().filter(|((of, _), _)| of == slug).map(|(_, ask)| ask).min_by_key(|ask| ask.since)
    }
}

fn watch<T>(app: &AppHandle, work: impl FnOnce(&mut Watch) -> T) -> Option<T> {
    let calls = app.try_state::<Calls>()?;
    let mut watch = calls.chats.lock().unwrap_or_else(|e| e.into_inner());
    Some(work(&mut watch))
}

/// Comes under the lock of the chat: whatever takes longer goes on in another thread.
pub(crate) fn chat_event<R: tauri::Runtime>(app: &AppHandle<R>, chat: &str, event: &ChatEvent) {
    let Some(slug) = chat.strip_prefix(TILE_CHAT) else { return };
    let Some(calls) = app.try_state::<Calls>() else { return };
    let result = calls.chats.lock().unwrap_or_else(|e| e.into_inner()).see(slug, event, crate::remote::now());
    if let Some(result) = result {
        let _ = calls.results.lock().unwrap_or_else(|e| e.into_inner()).send((slug.to_string(), result));
    }
}

/// Rings for the results that the chats have sent, one after another.
pub(super) fn follow_results(app: AppHandle, results: std::sync::mpsc::Receiver<(String, Event)>) {
    std::thread::spawn(move || {
        for (slug, event) in results {
            if let Some(session) = session(&app, &slug) {
                observe_and_ring(&app, &session, event);
            }
        }
    });
}

pub(crate) fn chat_answered(app: &AppHandle, chat: &str, request: &str) {
    if let Some(slug) = chat.strip_prefix(TILE_CHAT) {
        watch(app, |w| w.answered(slug, request));
    }
}

/// Since when the chat of this session waits for a consent.
pub(super) fn asks_since(app: &AppHandle, slug: &str) -> Option<u64> {
    watch(app, |w| w.oldest(slug).map(|ask| ask.since))?
}

pub(super) fn asks_for(app: &AppHandle, slug: &str) -> Option<String> {
    watch(app, |w| w.oldest(slug).and_then(|ask| ask.what.clone()))?
}

/// The session as its chat: the person can have switched the chat to another agent than the terminal's.
pub(super) fn session(app: &AppHandle, slug: &str) -> Option<Session> {
    sessions(app).into_iter().find(|s| s.slug == slug).map(|s| as_chat(app, s))
}

pub(super) fn as_chat(app: &AppHandle, mut session: Session) -> Session {
    if let Some((agent, ..)) = app.state::<crate::chat::Chats>().info(&format!("{TILE_CHAT}{}", session.slug)) {
        session.agent = match agent {
            crate::chat::Agent::Claude => "claude".into(),
            crate::chat::Agent::Codex => "codex".into(),
            crate::chat::Agent::Opencode => "opencode".into(),
            crate::chat::Agent::Gemini | crate::chat::Agent::Acp => session.agent,
        };
    }
    session.chat = true;
    session
}

/// `spoken`: the answer is read out.
fn ask_to_say(call: &str, slug: &str, text: &str, spoken: bool) -> serde_json::Value {
    let (note, words) = crate::conversations::split_note(text);
    serde_json::json!({ "kind": "botCallSay", "call": call, "id": "", "chat": slug, "text": words, "note": note, "greeting": null, "written": !spoken })
}

pub(super) fn say(app: &AppHandle, id: &str, a: &Active, text: &str, spoken: bool) -> Result<u64, String> {
    let words = crate::mirror::sanitize(text);
    if words.len() > 16 * 1024 || words.trim().is_empty() {
        return Err("Wiadomość jest pusta lub zbyt długa.".into());
    }
    let turn = a.waiter.begin()?;
    let ask = ask_to_say(id, &a.session.slug, &words, spoken);
    let (app, a) = (app.clone(), a.clone());
    std::thread::spawn(move || {
        let reply = crate::phone_window::ask(&app, &ask, super::runtime::WORK_LIMIT).map_err(String::from);
        if a.is_left(turn) {
            // The person has hung up: the agent calls back with what it has done.
            if let Ok(said) = reply {
                call_back(&app, &a.session, said["text"].as_str().unwrap_or_default());
            }
            return;
        }
        if a.is_over(turn) {
            return;
        }
        match reply {
            Ok(said) => a.waiter.set_text(said["text"].as_str().unwrap_or_default().to_string()),
            Err(error) => a.waiter.fail(error),
        }
        a.waiter.finish(false);
    });
    Ok(turn)
}

pub(super) fn add(app: &AppHandle, id: &str, a: &Active, text: &str) -> Added {
    if a.waiter.in_progress() { crate::bot_calls::add_in_window(app, id, text) } else { Added::Later }
}

/// The window reports what the agent does and what it has written so far.
pub(crate) fn progress_in_chat(app: &AppHandle, id: &str, activity: Option<String>, text: Option<String>) {
    let waiter = app.state::<Calls>().active.lock().unwrap().get(id).map(|a| a.waiter.clone());
    if let Some(waiter) = waiter {
        waiter.set_activity(activity);
        if let Some(text) = text {
            waiter.set_text(text);
        }
    }
}

pub(crate) fn is_live(app: &AppHandle, id: &str) -> bool {
    check_call_active(app, id).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asks(id: &str, input: &str) -> ChatEvent {
        ChatEvent::PermissionRequest { id: id.into(), tool: "Bash".into(), summary: input.into(), cwd: None, always_rule: None, brake: vec![] }
    }
    fn runs(id: &str, command: &str) -> ChatEvent {
        let input = serde_json::json!({ "command": command }).to_string();
        ChatEvent::ToolCall { id: id.into(), name: "Bash".into(), input, file_paths: vec![], recorded_at: None, parent: None, changes: vec![] }
    }
    fn ends(id: &str, ok: bool, output: &str) -> ChatEvent {
        ChatEvent::ToolResult { id: id.into(), ok, output: output.into(), file_paths: vec![], changes: vec![], ms: None }
    }
    fn turn_end() -> ChatEvent {
        ChatEvent::TurnEnd { session_id: None, interrupted: false }
    }

    #[test]
    fn a_chat_waits_for_consent_from_the_request_until_the_answer() {
        let mut w = Watch::default();
        assert!(w.see("a", &asks("1", r#"{"description":"Usuwa folder dist"}"#), 10).is_none());
        w.see("a", &asks("2", "{}"), 20);
        w.see("b", &asks("1", "{}"), 5);
        assert_eq!(w.oldest("a").map(|a| (a.since, a.what.clone())), Some((10, Some("Usuwa folder dist".into()))));
        w.answered("a", "1");
        assert_eq!(w.oldest("a").map(|a| (a.since, a.what.clone())), Some((20, Some("zgodę na narzędzie Bash".into()))));
        w.see("a", &ChatEvent::PermissionCancelled { id: "2".into() }, 30);
        assert!(w.oldest("a").is_none());
        assert!(w.oldest("b").is_some(), "another session still waits");
        w.see("b", &turn_end(), 31);
        assert!(w.oldest("b").is_none());
    }

    #[test]
    fn tests_and_deployments_of_a_chat_count_as_those_of_a_terminal() {
        let mut w = Watch::default();
        w.see("a", &runs("1", "cd web && pnpm test"), 1);
        assert!(matches!(w.see("a", &ends("1", false, "Exit code 1\n2 failed"), 2), Some(Event::TestResult { ok: false, .. })));
        w.see("a", &runs("2", "pnpm deploy"), 3);
        assert!(matches!(w.see("a", &ends("2", true, "ok"), 4), Some(Event::Deployment { ok: true, .. })));
        // Refused by the person, not a failed run; and nothing that is not tests.
        w.see("a", &runs("3", "pnpm test"), 5);
        assert!(w.see("a", &ends("3", false, "The user doesn't want to proceed"), 6).is_none());
        w.see("a", &runs("4", "ls"), 7);
        assert!(w.see("a", &ends("4", true, ""), 8).is_none());
        assert!(w.see("a", &ends("unknown", true, ""), 9).is_none());
    }

    #[test]
    fn the_window_is_asked_to_speak_in_the_chat_of_the_session() {
        let ask = ask_to_say("agent-call-1", "p-claude-2", "Co robisz?", true);
        assert_eq!((&ask["kind"], &ask["chat"], &ask["text"], &ask["written"]), (&"botCallSay".into(), &"p-claude-2".into(), &"Co robisz?".into(), &false.into()));
    }
}
