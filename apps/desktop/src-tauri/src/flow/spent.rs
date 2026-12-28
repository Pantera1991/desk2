//! Token counts from the conversation files Desk already follows.
use serde_json::Value;
use std::collections::BTreeMap;
use std::io::{BufRead, BufReader};
use std::path::Path;

pub fn read(agent: &str, path: &Path) -> Option<u64> {
    let file = std::fs::File::open(path).ok()?;
    count(agent, BufReader::new(file).lines().map_while(Result::ok))
}

fn count(agent: &str, lines: impl Iterator<Item = String>) -> Option<u64> {
    let values = lines.filter_map(|line| serde_json::from_str::<Value>(&line).ok());
    match agent {
        "claude" => {
            let mut messages = BTreeMap::<String, u64>::new();
            for entry in values {
                if entry["type"] != "assistant" {
                    continue;
                }
                let message = &entry["message"];
                let Some(id) = message["id"].as_str() else { continue };
                let counts = ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"];
                let tokens = counts.iter().filter_map(|key| message["usage"][key].as_u64()).reduce(u64::saturating_add);
                if let Some(tokens) = tokens {
                    let saved = messages.entry(id.to_string()).or_default();
                    *saved = (*saved).max(tokens);
                }
            }
            messages.into_values().reduce(u64::saturating_add)
        }
        "codex" => values.filter_map(|entry| {
            let payload = &entry["payload"];
            if entry["type"] != "event_msg" || payload["type"] != "token_count" {
                return None;
            }
            let total = &payload["info"]["total_token_usage"];
            total["total_tokens"].as_u64().or_else(|| {
                Some(total["input_tokens"].as_u64()?.saturating_add(total["output_tokens"].as_u64()?))
            })
        }).last(),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_totals_use_one_entry_per_claude_message_and_the_latest_codex_total() {
        let claude = r#"{"type":"assistant","message":{"id":"a","usage":{"input_tokens":11,"output_tokens":2}}}
{"type":"assistant","message":{"id":"a","usage":{"input_tokens":11,"output_tokens":5}}}
{"type":"assistant","message":{"id":"b","usage":{"input_tokens":4,"cache_read_input_tokens":9}}}"#;
        let codex = r#"{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":18}}}}
{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":16,"output_tokens":6}}}}
{"type":"event_msg","payload":{"type":"token_count","info":null}}"#;
        assert_eq!(count("claude", claude.lines().map(str::to_string)), Some(29));
        assert_eq!(count("codex", codex.lines().map(str::to_string)), Some(22));
        assert_eq!(count("gemini", codex.lines().map(str::to_string)), None);
        assert_eq!(count("claude", std::iter::empty()), None);
    }
}
