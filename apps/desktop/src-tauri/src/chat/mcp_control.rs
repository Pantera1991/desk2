//! The session's MCP control channel. Raw responses stay in Rust.
use super::{Agent, Chat, Chats, Permission};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::Duration;
use tauri::State;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum McpAction {
    Reconnect,
    Enable,
    Disable,
    Authenticate,
}

impl McpAction {
    pub(super) fn request(self, name: &str) -> Value {
        match self {
            Self::Reconnect => json!({"subtype":"mcp_reconnect", "serverName":name}),
            Self::Enable | Self::Disable => json!({
                "subtype":"mcp_toggle", "serverName":name, "enabled":matches!(self, Self::Enable)
            }),
            Self::Authenticate => json!({"subtype":"mcp_authenticate", "serverName":name}),
        }
    }
}

#[derive(Deserialize)]
pub struct Operation {
    action: McpAction,
    name: String,
}

#[derive(Serialize)]
pub struct Server {
    name: String,
    status: &'static str,
    reason: Option<&'static str>,
}

fn server_name(name: &str) -> bool {
    // Includes scoped/plugin and claude.ai names. Never forward a URL, query or control characters.
    !name.is_empty() && name.len() <= 240
        && name.chars().all(|c| c.is_alphanumeric() || " _-.:".contains(c))
        && name.chars().any(char::is_alphanumeric)
}

/// Claude's `error_code` is only a broad class (`NETWORK_UNREACHABLE`) or absent; the cause is in the
/// text. The text may quote commands, URLs or headers, so only a recognized category leaves Rust.
fn reason(row: &Value) -> &'static str {
    let text = format!("{} {}", row["error_code"].as_str().unwrap_or_default(), row["error"].as_str().unwrap_or_default())
        .to_ascii_lowercase();
    let has = |words: &[&str]| words.iter().any(|word| text.contains(word));
    if has(&["econnrefused"]) {
        "refused"
    } else if has(&["enotfound", "eai_again"]) {
        "host"
    } else if has(&["etimedout", "timed out", "timeout"]) {
        "timeout"
    } else if has(&["enoent"]) {
        "missing"
    } else if has(&["connection closed"]) {
        "closed"
    } else {
        "connection"
    }
}

fn servers(answer: &Value) -> Option<Vec<Server>> {
    Some(answer["mcpServers"].as_array()?.iter().filter_map(|row| {
        let name = row["name"].as_str().filter(|name| server_name(name))?;
        let status = match row["status"].as_str().unwrap_or_default() {
            "connected" => "connected",
            "pending" => "pending",
            "needs-auth" => "auth",
            "failed" => "failed",
            "disabled" => "disabled",
            _ => "unknown",
        };
        let reason = (status == "failed").then(|| reason(row));
        Some(Server { name: name.into(), status, reason })
    }).collect())
}

fn open_auth(answer: &Value) -> Result<(), String> {
    let bad_link = || tr!("Nie można otworzyć logowania. Uruchom /mcp w terminalu Claude i zaloguj się tam.",
        "The sign-in page could not be opened. Run /mcp in the Claude terminal and sign in there.").to_owned();
    if answer["requiresUserAction"] == false {
        return Ok(());
    }
    let raw = answer["authUrl"].as_str().ok_or_else(bad_link)?;
    let url = url::Url::parse(raw).map_err(|_| bad_link())?;
    if !matches!(url.scheme(), "https" | "http") || url.host().is_none()
        || !url.username().is_empty() || url.password().is_some() {
        return Err(bad_link());
    }
    crate::preview::open_external(url.as_str(), "auto").map_err(|_| bad_link())
}

#[tauri::command(async)]
pub fn chat_mcp_live(
    chats: State<Chats>,
    lock: State<crate::lock::Lock>,
    chat_id: String,
    operation: Option<Operation>,
) -> Result<Vec<Server>, String> {
    super::unlocked(&lock)?;
    let unavailable = || tr!("Stan sesji MCP jest niedostępny. Wyślij wiadomość w tym czacie i odśwież panel.",
        "Session MCP status is unavailable. Send a message in this chat and refresh the panel.").to_owned();
    let chat = chats.get(&chat_id).map_err(|_| unavailable())?;
    {
        let chat = chat.lock().unwrap();
        if chat.config.agent != Agent::Claude {
            return Err(unavailable());
        }
        if operation.is_some() && chat.config.permission == Permission::Read {
            return Err(tr!("W trybie Tylko odczyt można sprawdzać stan MCP. Zmień tryb czatu, aby zarządzać połączeniami.",
                "Read-only mode can inspect MCP status. Change the chat mode to manage connections.").into());
        }
    }
    chats.warm(&chat_id).map_err(|_| unavailable())?;
    let status = || Chat::ask(&chat, "mcp_status", Duration::from_secs(8))?
        .and_then(|answer| servers(&answer)).ok_or_else(unavailable);
    if let Some(Operation { action, name }) = operation {
        let refused = || tr!("Claude odrzucił tę operację. Sprawdź serwer poleceniem /mcp w terminalu Claude.",
            "Claude declined this operation. Check the server with /mcp in the Claude terminal.").to_owned();
        if !status()?.iter().any(|server| server.name == name) {
            return Err(tr!("W tej sesji nie ma serwera o tej nazwie. Wybierz serwer z listy.",
                "This session has no server by that name. Choose a server from the list.").into());
        }
        let answer = Chat::request(&chat, action.request(&name), Duration::from_secs(30))
            .map_err(|_| refused())?.ok_or_else(unavailable)?;
        if matches!(action, McpAction::Authenticate) {
            open_auth(&answer)?;
        }
    }
    status()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_keeps_only_safe_fields() {
        let rows = servers(&json!({"mcpServers":[
            {"name":"demo", "status":"failed", "error_code":"NETWORK_UNREACHABLE",
             "error":"ECONNREFUSED: Bearer secret", "config":{"url":"https://example.test/?token=secret"}},
            {"name":"plugin:example:server", "status":"needs-auth"},
            {"name":"https://example.test/?token=secret", "status":"pending"}
        ]})).unwrap();
        assert_eq!(serde_json::to_value(rows).unwrap(), json!([
            {"name":"demo", "status":"failed", "reason":"refused"},
            {"name":"plugin:example:server", "status":"auth", "reason":null}
        ]));
        assert!(servers(&json!({})).is_none());
    }

    #[test]
    fn the_reason_comes_from_the_text_claude_really_sends() {
        // Shapes answered by Claude Code 2.1.358.
        for (row, expected) in [
            (json!({"error_code":"NETWORK_UNREACHABLE", "error":"ECONNREFUSED: Unable to connect."}), "refused"),
            (json!({"error_code":"NETWORK_UNREACHABLE", "error":"getaddrinfo ENOTFOUND example.invalid"}), "host"),
            (json!({"error":"ENOENT: no such file or directory, posix_spawn 'stdio'"}), "missing"),
            (json!({"error":"Connection closed"}), "closed"),
            (json!({"error":"Request timed out"}), "timeout"),
            (json!({"error":"something else"}), "connection"),
            (json!({}), "connection"),
        ] {
            assert_eq!(reason(&row), expected, "{row}");
        }
    }

    #[test]
    fn switches_use_the_same_protocol_with_opposite_flags() {
        assert_eq!(McpAction::Enable.request("demo"), json!({"subtype":"mcp_toggle","serverName":"demo","enabled":true}));
        assert_eq!(McpAction::Disable.request("demo"), json!({"subtype":"mcp_toggle","serverName":"demo","enabled":false}));
    }
}
