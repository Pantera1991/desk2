//! Desk's tools for one live conversation (Głos, "Hej Desk", the bar), whichever assistant leads it.
use super::computer_session::{AGY_CONFIG, AGY_WORDS};
use super::*;

/// Its own name: Antigravity remembers the tools of a server by the name (see `AGY_SERVER`).
const AGY_LIVE_SERVER: &str = "desk-live";

impl McpEngine {
    /// `sees_screen`: with `look_at_screen`, which needs no consent. Without it the tool is not there at all.
    /// `notes_for`: the chat that the conversation was started from; `note_for_session` writes to it and to no other.
    /// `words`: what the assistant is told. Only Antigravity takes them here, because it has no argument for them.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn register_live_voice(
        self: &Arc<Self>,
        agent: &str,
        project_path: &str,
        home: &Path,
        sees_screen: bool,
        notes_for: Option<&str>,
        words: &str,
    ) -> Result<Option<(ChatMcp, ChatProcessSession)>, String> {
        let chat = ChatIdentity {
            id: format!("voice-live-{agent}-{}", std::process::id()),
            permission: crate::chat::Permission::Ask,
            sees_screen,
            notes_for: notes_for.map(str::to_owned),
        };
        let Some((mut mcp, session)) = self.register_chat(chat, agent, project_path, home, &[])? else {
            return Ok(None);
        };
        // Its key must not be in the settings that every other session of Antigravity reads: they would see the screen
        // too. A folder added to this one process holds it, and goes away with the conversation.
        if let Some(acp) = mcp.acp.take() {
            let folder = sessions_dir(&self.support_dir).join(session.slug());
            let path = folder.join(AGY_CONFIG);
            if let Some(active) = self.inner.lock().unwrap_or_else(|e| e.into_inner()).sessions.get_mut(session.slug()) {
                active.config_path = Some(path.clone());
            }
            let guard = self.fs_lock.lock().unwrap_or_else(|e| e.into_inner());
            let written = write_json(
                &path,
                &json!({"mcpServers": {AGY_LIVE_SERVER: {
                    "serverUrl": acp["url"],
                    "timeoutSeconds": CLIENT_TIMEOUT_SECS,
                    "headers": {"Authorization": acp["headers"][0]["value"]},
                }}}),
            )
            .and_then(|()| write_atomic(&folder.join(AGY_WORDS), words.as_bytes()));
            // Ending the session takes the same lock.
            drop(guard);
            written?;
            mcp.args = vec!["--add-dir".into(), folder.to_string_lossy().into_owned()];
        }
        Ok(Some((mcp, session)))
    }
}
