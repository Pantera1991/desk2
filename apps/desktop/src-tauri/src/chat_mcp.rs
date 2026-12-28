//! Attach Desk's local MCP server to headless Rozmowa chats, and the host
//! actions those chats request: create a project, hand the conversation to a
//! session, and switch the Desk view.

use crate::discovery::Project;
use crate::mcp::{HandoffRequest, HandoffResult};
use crate::phone_host::{Opener, StartChoice};
use crate::phone_window::Miss;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager};

pub const FOCUS_EVENT: &str = "desk://focus-session";
/// A session that has nothing to do with one that had the same slug before.
pub const OPENED_EVENT: &str = "desk://session-opened";
/// A session that an agent or the phone closed, not the window.
pub const CLOSED_EVENT: &str = "desk://session-closed";
pub const HANDOFF_EVENT: &str = "desk://handoff";
pub const PROJECTS_EVENT: &str = "desk://projects-changed";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusSessionEvent {
    pub slug: String,
    pub project_path: String,
    pub from_chat: String,
    pub project_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoffRecord {
    pub slug: String,
    pub project_path: String,
    pub project_name: String,
    pub from_chat: String,
    pub title: String,
}

pub fn projects_parent(app: &AppHandle) -> PathBuf {
    let layout_path = app.state::<crate::App>().layout_path.clone();
    crate::layout::load(&layout_path)
        .projects_dir
        .filter(|p| !p.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| crate::new_project::default_parent(&crate::env::home()))
}

pub fn create_project(app: &AppHandle, name: &str) -> Result<Project, String> {
    if app.state::<crate::lock::Lock>().is_locked() {
        return Err("desk is locked".into());
    }
    let parent = projects_parent(app);
    std::fs::create_dir_all(&parent).map_err(|e| e.to_string())?;
    let path = crate::new_project::create(&parent, name, true)?;
    let path = crate::discovery::strip_verbatim_on_windows(
        path.canonicalize().unwrap_or(path),
    );
    register_folder(app, &path)?;
    let _ = app.emit_to("main", PROJECTS_EVENT, path.display().to_string());
    Ok(Project {
        path: path.display().to_string(),
        name: name.trim().to_string(),
        last_active_ms: 0,
        is_git: true,
        worktree_of: None,
        claude_sessions: 0,
    })
}

fn register_folder(app: &AppHandle, path: &Path) -> Result<(), String> {
    let layout_path = app.state::<crate::App>().layout_path.clone();
    let mut layout = crate::layout::load(&layout_path);
    let shown = path.display().to_string();
    if !layout.extra_folders.iter().any(|p| p == &shown) {
        layout.extra_folders.push(shown);
        crate::layout::save(&layout_path, &layout.normalized()).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn agent_id(agent: crate::chat::Agent) -> &'static str {
    match agent {
        crate::chat::Agent::Claude => "claude",
        crate::chat::Agent::Codex => "codex",
        crate::chat::Agent::Gemini => "gemini",
        crate::chat::Agent::Opencode => "opencode",
        crate::chat::Agent::Acp => "",
    }
}

fn source_selection(app: &AppHandle, from_chat: &str, target_agent: &str) -> StartChoice {
    if let Some((agent, model, effort)) = app.state::<crate::chat::Chats>().model_selection(from_chat) {
        if agent_id(agent) == target_agent {
            return StartChoice { model, effort: None, usual_effort: effort };
        }
        return StartChoice::default();
    }
    let state = app.state::<crate::App>();
    let term = state.sessions.list().into_iter().find(|s| s.slug == from_chat);
    if let Some(session) = term && session.agent == target_agent {
        let (mut model, effort) = app
            .try_state::<crate::restore::Saver>()
            .map(|saver| saver.selection(from_chat))
            .unwrap_or((None, None));
        if model.is_none() && target_agent == "claude" {
            model = crate::hooks::last_model(&state.hooks.state_dir, from_chat);
        }
        return StartChoice { model, effort: None, usual_effort: effort };
    }
    StartChoice::default()
}

pub fn handoff_conversation(app: &AppHandle, req: HandoffRequest) -> Result<HandoffResult, String> {
    if app.state::<crate::lock::Lock>().is_locked() {
        return Err("desk is locked".into());
    }
    let from_session = req.from_chat.starts_with("seschat:")
        || req.from_chat.starts_with("tile:")
        || app.state::<crate::App>().sessions.has(&req.from_chat);
    let inherited = source_selection(app, &req.from_chat, &req.agent);
    let choice = StartChoice {
        model: req.model.clone().or(inherited.model),
        effort: req.effort.clone(),
        usual_effort: if req.effort.is_some() { None } else { inherited.usual_effort },
    };
    hand_over(app, req, from_session, choice, |record| {
        save_handoff(app, record)?;
        let _ = app.emit_to("main", HANDOFF_EVENT, record.clone());
        Ok(())
    })
}

/// `keep` notes where the conversation went, before the window turns to the new session and asks for it.
fn hand_over(
    desk: &impl Opener,
    req: HandoffRequest,
    from_session: bool,
    choice: StartChoice,
    keep: impl FnOnce(&HandoffRecord) -> Result<(), String>,
) -> Result<HandoffResult, String> {
    // Without the window that is not known: the conversation in the terminal under an empty chat would look lost.
    let in_chat = desk.starts_in_chat(&req.agent).map_err(|miss| format!("nothing was opened, try again in a moment: {}", String::from(miss)))?;
    let dir = PathBuf::from(&req.project_path).join(".desk");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // The first message names this file, so it is there before the session.
    let transcript_path = dir.join(format!("handoff-{}.md", chrono::Utc::now().format("%Y%m%d-%H%M%S-%3f")));
    let has_transcript = !req.transcript.trim().is_empty();
    let body = if has_transcript {
        req.transcript.clone()
    } else {
        req.summary.clone()
    };
    std::fs::write(&transcript_path, body).map_err(|e| e.to_string())?;
    let prompt = crate::mcp::build_handoff_prompt_for(
        &req.summary,
        &req.last_messages,
        &transcript_path.display().to_string(),
        from_session,
        has_transcript,
    );
    let (slug, missed) = crate::phone_host::open_and_tell(desk, in_chat, &req.project_path, &req.agent, Some(prompt.clone()), None, choice, |slug| {
        keep(&HandoffRecord {
            slug: slug.to_string(),
            project_path: req.project_path.clone(),
            project_name: Path::new(&req.project_path)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| req.project_path.clone()),
            from_chat: req.from_chat.clone(),
            title: req.summary.chars().take(80).collect(),
        })
    })?;
    match missed {
        None => {}
        // The chat may have it: a second handoff would start the work twice.
        Some(Miss::Silent) => return Err(format!("session {slug} is open, but Desk's window did not confirm that it got the conversation; check it with read_conversation before you hand over again")),
        Some(Miss::Failed(why)) => return Err(format!("session {slug} is open, but the conversation did not reach it: {why}. Its text is in {}", transcript_path.display())),
    }
    Ok(HandoffResult {
        slug,
        prompt,
        transcript_path: transcript_path.display().to_string(),
        project_path: req.project_path,
    })
}

pub(crate) fn next_instance(app: &AppHandle, project_path: &str, agent: &str) -> u32 {
    // Also a session whose terminal is gone while its agent still works.
    let state = app.state::<crate::App>();
    let live: Vec<_> = state.tiles(&app.state::<crate::chat::Chats>()).into_iter().map(|tile| tile.info).collect();
    free_instance(&live, &crate::layout::load(&state.layout_path), project_path, agent, 0, 65)
}

/// The first number from `from` that no open and no sleeping session has. `limit`: the last one tried, which may be taken.
pub(crate) fn free_instance(live: &[crate::tmux::SessionInfo], layout: &crate::layout::Layout, path: &str, agent: &str, from: u32, limit: u32) -> u32 {
    let mut instance = from;
    while instance < limit && instance_taken(live, layout, path, agent, instance) {
        instance += 1;
    }
    instance
}

pub(crate) fn instance_taken(live: &[crate::tmux::SessionInfo], layout: &crate::layout::Layout, path: &str, agent: &str, instance: u32) -> bool {
    layout.sleeps(path, agent, instance) || live.iter().any(|s| s.path == path && s.agent == agent && s.instance == instance)
}

pub fn focus_session(
    app: &AppHandle,
    slug: &str,
    project_path: &str,
    from_chat: &str,
    project_name: &str,
) -> Result<(), String> {
    if slug.trim().is_empty() {
        return Err("slug is required".into());
    }
    let known = app
        .state::<crate::App>()
        .sessions
        .list()
        .into_iter()
        .find(|s| s.slug == slug);
    let path = if project_path.is_empty() {
        known.as_ref().map(|s| s.path.clone()).unwrap_or_default()
    } else {
        project_path.to_string()
    };
    let name = if project_name.is_empty() {
        Path::new(&path)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default()
    } else {
        project_name.to_string()
    };
    let _ = app.emit_to(
        "main",
        FOCUS_EVENT,
        FocusSessionEvent {
            slug: slug.to_string(),
            project_path: path,
            from_chat: from_chat.to_string(),
            project_name: name,
        },
    );
    Ok(())
}

fn handoffs_path(app: &AppHandle) -> PathBuf {
    let _ = app;
    crate::env::support_dir().join("handoffs.json")
}

fn load_handoffs(app: &AppHandle) -> Vec<HandoffRecord> {
    let Ok(text) = std::fs::read_to_string(handoffs_path(app)) else {
        return Vec::new();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

fn save_handoff(app: &AppHandle, record: &HandoffRecord) -> Result<(), String> {
    let mut items = load_handoffs(app);
    items.retain(|h| h.slug != record.slug);
    items.push(record.clone());
    let text = serde_json::to_string_pretty(&items).map_err(|e| e.to_string())?;
    crate::accounts::write_atomic(&handoffs_path(app), text.as_bytes())
}

pub fn handoff_for_session(app: &AppHandle, slug: &str) -> Option<HandoffRecord> {
    load_handoffs(app).into_iter().find(|h| h.slug == slug)
}

pub fn write_chat_instructions(dir: &Path) -> Result<(), String> {
    let md = dir.join("CLAUDE.md");
    if !md.exists() {
        std::fs::write(&md, crate::CHAT_MD).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn temp_chat_create(id: String) -> Result<crate::temp_chat::CreatedTempChat, String> {
    let created = crate::temp_chat::create(&crate::env::support_dir(), &id)?;
    write_chat_instructions(Path::new(&created.cwd))?;
    Ok(created)
}

#[tauri::command]
pub fn temp_chat_keep(chats: tauri::State<crate::chat::Chats>, id: String) -> Result<(), String> {
    let support = crate::env::support_dir();
    crate::temp_chat::keep(&support, &id)?;
    chats.background_kept(&id);
    // From now on it is a conversation like any other, also when nothing more is said in it.
    if let Some(session) = chats.session_id(&id) {
        crate::conversations::history::remember(&support, &session, &id).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command(async)]
pub fn temp_chat_close(id: String) -> Result<(), String> {
    crate::temp_chat::close(&crate::env::support_dir(), &crate::env::home(), &id)
}

#[tauri::command]
pub fn temp_chat_list() -> Vec<crate::temp_chat::TempChat> {
    crate::temp_chat::list(&crate::env::support_dir())
}

#[tauri::command]
pub fn handoff_for_session_cmd(handle: AppHandle, slug: String) -> Option<HandoffRecord> {
    handoff_for_session(&handle, &slug)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::McpEngine;
    use std::cell::RefCell;
    use std::time::Duration;

    /// Desk with a window that answers `chat` and `begin`, and notes what happens in order.
    struct FakeDesk {
        chat: Result<bool, Miss>,
        begin: Result<(), Miss>,
        did: RefCell<Vec<String>>,
    }

    impl FakeDesk {
        fn new(chat: Result<bool, Miss>, begin: Result<(), Miss>) -> Self {
            Self { chat, begin, did: RefCell::default() }
        }
        fn note(&self, what: String) {
            self.did.borrow_mut().push(what);
        }
    }

    impl Opener for FakeDesk {
        fn starts_in_chat(&self, _: &str) -> Result<bool, Miss> {
            self.chat.clone()
        }
        fn open(&self, _: &str, agent: &str, _: Option<String>, model: Option<String>, effort: Option<String>, extra: &[String]) -> Result<String, String> {
            let sel = match (model, effort) {
                (Some(m), Some(e)) => format!(" [{m}/{e}]"),
                (Some(m), None) => format!(" [{m}]"),
                (None, Some(e)) => format!(" [/{e}]"),
                (None, None) => String::new(),
            };
            self.note(format!("open{sel} {}", extra.concat()));
            Ok(format!("sklep-{agent}-1"))
        }
        fn paste(&self, _: &str, text: String) {
            self.note(format!("paste {text}"));
        }
        fn focus(&self, _: &str, _: &str) {
            self.note("focus".into());
        }
        fn begin(&self, _: &str, text: &str, choice: &StartChoice) -> Result<(), Miss> {
            let sel = match (&choice.model, &choice.effort, &choice.usual_effort) {
                (Some(m), Some(e), _) | (Some(m), None, Some(e)) => format!(" [{m}/{e}]"),
                (Some(m), None, None) => format!(" [{m}]"),
                (None, Some(e), _) | (None, None, Some(e)) => format!(" [/{e}]"),
                (None, None, None) => String::new(),
            };
            self.note(format!("chat{sel} {text}"));
            self.begin.clone()
        }
    }

    fn hand(desk: &FakeDesk, dir: &Path, agent: &str, summary: &str) -> Result<HandoffResult, String> {
        let req = HandoffRequest {
            project_path: dir.display().to_string(),
            agent: agent.into(),
            summary: summary.into(),
            last_messages: vec!["ostatnia wiadomość".into()],
            transcript: "pełny zapis".into(),
            from_chat: "loose-1".into(),
            model: None,
            effort: None,
        };
        hand_over(desk, req, false, StartChoice::default(), |record| {
            desk.note(format!("keep {}", record.slug));
            Ok(())
        })
    }

    #[test]
    fn a_handoff_from_a_project_session_without_transcript_speaks_honestly_and_inherits_model() {
        let dir = tempfile::tempdir().unwrap();
        let desk = FakeDesk::new(Ok(true), Ok(()));
        let req = HandoffRequest {
            project_path: dir.path().display().to_string(),
            agent: "claude".into(),
            summary: "Tylko streszczenie".into(),
            last_messages: vec![],
            transcript: String::new(),
            from_chat: "seschat:sklep-claude-1".into(),
            model: None,
            effort: None,
        };
        let choice = StartChoice {
            model: Some("claude-haiku-5-5".into()),
            effort: None,
            usual_effort: Some("low".into()),
        };
        let out = hand_over(&desk, req, true, choice, |_| Ok(())).unwrap();
        assert!(out.prompt.contains("poprzedniej sesji projektu"), "{}", out.prompt);
        assert!(!out.prompt.contains("luźnej rozmowy"), "{}", out.prompt);
        assert!(out.prompt.contains("Zapisane streszczenie rozmowy:"), "{}", out.prompt);
        assert!(!out.prompt.contains("Pełny zapis rozmowy:"), "{}", out.prompt);
        assert!(desk.did.borrow().iter().any(|line| line.starts_with("chat [claude-haiku-5-5/low] ")), "{:?}", desk.did.borrow());
    }

    /// The window turns to the chat of the new session, so work given to the terminal under it stays unseen.
    #[test]
    fn a_handoff_goes_on_in_the_chat_that_the_window_shows() {
        let dir = tempfile::tempdir().unwrap();
        let desk = FakeDesk::new(Ok(true), Ok(()));
        let out = hand(&desk, dir.path(), "claude", "Ustalenia").unwrap();
        assert_eq!(*desk.did.borrow(), ["open ".to_string(), "keep sklep-claude-1".into(), "focus".into(), format!("chat {}", out.prompt.trim())]);
        assert!(out.prompt.contains(&out.transcript_path));
        assert_eq!(std::fs::read_to_string(&out.transcript_path).unwrap(), "pełny zapis");
    }

    #[test]
    fn a_handoff_to_an_agent_in_the_terminal_goes_to_the_terminal() {
        let dir = tempfile::tempdir().unwrap();
        let first = |agent: &str, summary: &str| {
            let desk = FakeDesk::new(Ok(false), Ok(()));
            let prompt = hand(&desk, dir.path(), agent, summary).unwrap().prompt;
            let did = desk.did.into_inner();
            assert!(!did.iter().any(|d| d.starts_with("chat ")), "{did:?}");
            (did, prompt.trim().to_string())
        };
        let (did, prompt) = first("claude", "Ustalenia");
        assert_eq!(did[0], format!("open {prompt}"));
        let (did, prompt) = first("gemini", "Ustalenia");
        assert_eq!(did[..2], ["open ".to_string(), format!("paste {prompt}")]);
        // Too long for the command of a new tmux session.
        let (did, prompt) = first("claude", &"ż".repeat(8000));
        assert_eq!(did[..2], ["open ".to_string(), format!("paste {prompt}")]);
    }

    #[test]
    fn a_handoff_says_when_the_window_did_not_take_it() {
        let dir = tempfile::tempdir().unwrap();
        let quiet = FakeDesk::new(Err(Miss::Silent), Ok(()));
        assert!(hand(&quiet, dir.path(), "claude", "S").unwrap_err().contains("nothing was opened"));
        assert!(quiet.did.borrow().is_empty());

        let late = hand(&FakeDesk::new(Ok(true), Err(Miss::Silent)), dir.path(), "claude", "S").unwrap_err();
        assert!(late.contains("sklep-claude-1") && late.contains("read_conversation"), "{late}");
        let failed = hand(&FakeDesk::new(Ok(true), Err(Miss::Failed("no tile".into()))), dir.path(), "claude", "S").unwrap_err();
        assert!(failed.contains("sklep-claude-1") && failed.contains("no tile"), "{failed}");
    }

    #[test]
    fn loose_chat_registration_issues_a_desk_mcp_token_and_claude_config() {
        let tmp = tempfile::tempdir().unwrap();
        let support = tmp.path().join("support");
        let home = tmp.path().join("home");
        let cwd = support.join("rozmowa");
        std::fs::create_dir_all(&cwd).unwrap();
        std::fs::create_dir_all(&home).unwrap();
        let host = crate::mcp::test_host(tmp.path());
        let engine = McpEngine::with_timeout(support.clone(), host, true, 50, Duration::from_secs(5));
        let _ = engine.bind_loopback().unwrap();

        let (attached, lease) = engine.register_chat_session(
            "loose-9", "claude", &cwd.to_string_lossy(), &home, &[], crate::chat::Permission::Yolo,
        )
            .unwrap()
            .unwrap();
        assert!(attached.env.iter().any(|(k, _)| k == "DESK_MCP_TOKEN"));
        let cfg = attached.args[0].strip_prefix("--mcp-config=").expect("claude mcp config");
        let text = std::fs::read_to_string(&cfg).unwrap();
        assert!(text.contains("\"desk\""), "{text}");
        assert!(engine.status().active_sessions >= 1);

        drop(lease);
        assert!(!Path::new(cfg).exists());
        assert_eq!(engine.status().active_sessions, 0);
        engine.shutdown();
    }
}
