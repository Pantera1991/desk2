//! What Desk answers for the browser server while its program does not run.
//!
//! Every agent asks each server what it can do when a session starts, and most sessions never open a page. The program
//! behind the server takes 50 to 90 MB for that question alone, once per profile and session. So its answers are
//! written down the first time, and later sessions get them from here. The program starts with the first request that
//! is not in the file, hears the same greeting that the agent sent, and from then on everything passes unchanged.
use crate::accounts::write_atomic;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::mpsc;

const FILE: &str = "mcp-answers.json";
/// Agents of different versions greet differently. Past this many answers the file starts anew.
const MOST: usize = 24;
/// The greeting that Desk repeats to a program that starts late. The agent has its answer already.
const GREETING_ID: &str = "desk-late-start";
const NO_SUCH_METHOD: i64 = -32601;
/// Settings of the server that change nothing in what it says about itself.
const HARMLESS: [&str; 3] =
    ["CHROME_DEVTOOLS_MCP_SESSION_ID", "CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS", "CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS"];

#[derive(Deserialize)]
struct Head {
    #[serde(default)]
    id: Option<Value>,
    #[serde(default)]
    method: Option<String>,
}

#[derive(Debug, PartialEq)]
pub(super) enum Step {
    /// The agent gets this line from Desk.
    Answer(String),
    /// Nothing to do: a note about something that a program which does not run never heard of.
    Nothing,
    /// The line goes to the program. `greet`: one that starts now has to hear the greeting first.
    Pass { greet: bool },
}

pub(super) struct Answers {
    path: PathBuf,
    server: String,
    /// The person set the server up in their own way, so it answers for itself.
    off: bool,
    known: BTreeMap<String, Value>,
    /// What the agent said in `initialize`, and whether it has confirmed the answer.
    hello: Option<Value>,
    confirmed: bool,
    /// Requests without an answer yet, by id, with the key of an answer to write down.
    open: HashMap<String, Option<String>>,
    greeted: Option<mpsc::Sender<()>>,
    /// The program got real work. From now on it holds things that a new one would not know.
    worked: bool,
}

impl Answers {
    /// `server`: the version and the flags. Answers of any other are not used.
    pub fn new(folder: &Path, server: String, off: bool) -> Self {
        let path = folder.join(FILE);
        let known = if off { BTreeMap::new() } else { read(&path, &server) };
        Self {
            path,
            server,
            off,
            known,
            hello: None,
            confirmed: false,
            open: HashMap::new(),
            greeted: None,
            worked: false,
        }
    }

    pub fn agent_says(&mut self, line: &str, runs: bool) -> Step {
        let greet = self.hello.is_some();
        let Ok(head) = serde_json::from_str::<Head>(line) else { return Step::Pass { greet } };
        if self.off {
            return Step::Pass { greet: false };
        }
        let asleep = if runs { Step::Pass { greet } } else { Step::Nothing };
        let Some(method) = head.method else {
            // The answer to a question of the program.
            return asleep;
        };
        let Some(id) = head.id else {
            match method.as_str() {
                "notifications/initialized" => self.confirmed = true,
                "notifications/cancelled" => {
                    let note: Value = serde_json::from_str(line).unwrap_or_default();
                    self.open.remove(&note["params"]["requestId"].to_string());
                }
                _ => {}
            }
            return asleep;
        };
        let key = self.key_of(&method, line);
        if !runs {
            let body = match &key {
                _ if method == "ping" => Some(json!({ "result": {} })),
                Some(key) => self.known.get(key).cloned(),
                None => None,
            };
            if let Some(mut body) = body {
                body["jsonrpc"] = json!("2.0");
                body["id"] = id;
                return Step::Answer(body.to_string());
            }
        }
        self.worked |= key.is_none() && method != "ping";
        self.open.insert(id.to_string(), key);
        Step::Pass { greet }
    }

    /// Whether the agent gets this line of the program.
    pub fn program_says(&mut self, line: &str) -> bool {
        let Ok(Head { id: Some(id), method: None }) = serde_json::from_str::<Head>(line) else { return true };
        if id == GREETING_ID {
            if let Some(greeted) = self.greeted.take() {
                let _ = greeted.send(());
            }
            return false;
        }
        if let Some(Some(key)) = self.open.remove(&id.to_string())
            && let Some(body) = worth_keeping(line)
        {
            self.keep(key, body);
        }
        true
    }

    /// The greeting for a program that starts late, a sign that it answered, and whether it hears the confirmation too.
    pub fn greeting(&mut self) -> (String, mpsc::Receiver<()>, bool) {
        let (tx, rx) = mpsc::channel();
        self.greeted = Some(tx);
        let hello = json!({ "jsonrpc": "2.0", "id": GREETING_ID, "method": "initialize", "params": self.hello });
        (hello.to_string(), rx, self.confirmed)
    }

    /// The program only told what it can do, and Desk can repeat that. One that worked is never stopped: it knows the
    /// pages, the marks on them and what they loaded.
    pub fn may_rest(&self) -> bool {
        !self.off
            && !self.worked
            && self.confirmed
            && self.open.is_empty()
            && self.hello.is_some()
            && self.known.contains_key(&self.key("tools/list", &Value::Null))
    }

    /// The key of a question about the server itself. Everything else is work.
    fn key_of(&mut self, method: &str, line: &str) -> Option<String> {
        if !matches!(method, "server/discover" | "initialize" | "tools/list") {
            return None;
        }
        let params = serde_json::from_str::<Value>(line).ok()?.get("params").cloned().unwrap_or_default();
        if method == "initialize" {
            self.hello = Some(params.clone());
        }
        Some(self.key(method, &params))
    }

    fn key(&self, method: &str, params: &Value) -> String {
        // The tools may depend on what the agent said it can do, and on nothing else that came before.
        let hello = if method == "tools/list" { self.hello.as_ref().map(essence) } else { None };
        format!("{:x}", Sha256::digest(json!([method, essence(params), hello]).to_string()))
    }

    fn keep(&mut self, key: String, body: Value) {
        // Another session may have written in the meantime.
        self.known.extend(read(&self.path, &self.server));
        if self.known.len() >= MOST {
            self.known.clear();
        }
        self.known.insert(key, body);
        let file = json!({ "server": self.server, "answers": self.known });
        // Without the file the next session starts the program, as it always did.
        let _ = write_atomic(&self.path, file.to_string().as_bytes());
    }
}

/// The parameters without the name of the agent and the marks of this one request.
fn essence(params: &Value) -> Value {
    let mut params = params.clone();
    if let Some(fields) = params.as_object_mut() {
        fields.remove("clientInfo");
        fields.remove("_meta");
    }
    if params.as_object().is_some_and(serde_json::Map::is_empty) { Value::Null } else { params }
}

/// An error or an empty list may be gone the next time, so it is not repeated to later sessions.
fn worth_keeping(line: &str) -> Option<Value> {
    let answer: Value = serde_json::from_str(line).ok()?;
    if answer["error"]["code"] == NO_SUCH_METHOD {
        return Some(json!({ "error": answer["error"] }));
    }
    let result = answer.get("result")?;
    let greeting = result["protocolVersion"].is_string();
    let tools = result["tools"].as_array().is_some_and(|tools| !tools.is_empty()) && result["nextCursor"].is_null();
    (greeting || tools).then(|| json!({ "result": result }))
}

fn read(path: &Path, server: &str) -> BTreeMap<String, Value> {
    let file: Value = std::fs::read(path).ok().and_then(|text| serde_json::from_slice(&text).ok()).unwrap_or_default();
    if file["server"] != server {
        return BTreeMap::new();
    }
    let answers = file["answers"].as_object().cloned().unwrap_or_default();
    answers.into_iter().filter(|(_, body)| body["result"].is_object() || body["error"].is_object()).collect()
}

/// The person has a settings file or variables of the server, which can hide tools or change them at any time.
pub(super) fn set_up_by_person(home: &Path) -> bool {
    let file = |var: &str, rest: &str| std::env::var_os(var).is_some_and(|dir| Path::new(&dir).join(rest).is_file());
    file("PLUGIN_DATA", "cd4a.config.json")
        || file("XDG_CONFIG_HOME", "cd4a/config.json")
        || file("LOCALAPPDATA", "Google/cd4a/config.json")
        || home.join(".config/cd4a/config.json").is_file()
        || std::env::vars_os().filter_map(|(name, _)| name.into_string().ok()).any(|name| {
            name.starts_with("CHROME_DEVTOOLS_MCP_") && !HARMLESS.contains(&name.as_str())
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    const HELLO: &str = r#"{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{"roots":{}},"clientInfo":{"name":"a","version":"1"}}}"#;
    const CONFIRMED: &str = r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#;
    const CALL: &str = r#"{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"list_pages"}}"#;

    fn list(id: &str) -> String {
        format!(r#"{{"jsonrpc":"2.0","id":{id},"method":"tools/list","params":{{"_meta":{{"progressToken":{id}}}}}}}"#)
    }

    /// A first session, whose program answers for itself.
    fn learn(folder: &Path, tools: &str) -> Answers {
        let mut first = Answers::new(folder, "1".into(), false);
        assert_eq!(first.agent_says(HELLO, false), Step::Pass { greet: false });
        assert!(first.program_says(r#"{"jsonrpc":"2.0","id":0,"result":{"protocolVersion":"2025-11-25"}}"#));
        first.agent_says(CONFIRMED, true);
        assert_eq!(first.agent_says(&list("1"), true), Step::Pass { greet: true });
        assert!(!first.may_rest(), "the list has not come yet");
        assert!(first.program_says(&format!(r#"{{"jsonrpc":"2.0","id":1,"result":{tools}}}"#)));
        first
    }

    #[test]
    fn later_sessions_learn_the_tools_without_the_program() {
        let dir = tempfile::tempdir().unwrap();
        assert!(learn(dir.path(), r#"{"tools":[{"name":"click"}]}"#).may_rest());

        let mut next = Answers::new(dir.path(), "1".into(), false);
        // Another version of the same agent, with other ids.
        let hello = HELLO.replace(r#""version":"1""#, r#""version":"2""#).replace(r#""id":0"#, r#""id":"x""#);
        let Step::Answer(line) = next.agent_says(&hello, false) else { panic!("the greeting is known") };
        let answer: Value = serde_json::from_str(&line).unwrap();
        assert_eq!((&answer["id"], &answer["result"]["protocolVersion"]), (&json!("x"), &json!("2025-11-25")));
        assert_eq!(next.agent_says(CONFIRMED, false), Step::Nothing);
        let Step::Answer(line) = next.agent_says(&list("5"), false) else { panic!("the tools are known") };
        let answer: Value = serde_json::from_str(&line).unwrap();
        assert_eq!((&answer["id"], &answer["result"]["tools"][0]["name"]), (&json!(5), &json!("click")));

        // Work needs the program, and one that worked stays.
        assert_eq!(next.agent_says(CALL, false), Step::Pass { greet: true });
        let (greeting, answered, confirmed) = next.greeting();
        let greeting: Value = serde_json::from_str(&greeting).unwrap();
        assert_eq!(greeting["params"]["clientInfo"]["version"], "2");
        assert!(confirmed);
        assert!(!next.program_says(&json!({ "jsonrpc": "2.0", "id": greeting["id"], "result": {} }).to_string()));
        assert!(answered.try_recv().is_ok());
        assert!(next.program_says(r#"{"jsonrpc":"2.0","id":9,"result":{"content":[]}}"#));
        assert!(!next.may_rest());

        // Another version of the server, another ability of the agent, a server the person set up: ask the program.
        let asks = |server: &str, off: bool, hello: &str| {
            Answers::new(dir.path(), server.into(), off).agent_says(hello, false) == Step::Pass { greet: false }
        };
        assert!(asks("2", false, HELLO));
        assert!(asks("1", true, HELLO));
        assert!(asks("1", false, &HELLO.replace("roots", "sampling")));
        assert!(!asks("1", false, HELLO));
    }

    #[test]
    fn an_empty_or_partial_list_of_tools_is_not_repeated_to_later_sessions() {
        for tools in [r#"{"tools":[]}"#, r#"{"tools":[{"name":"click"}],"nextCursor":"2"}"#] {
            let dir = tempfile::tempdir().unwrap();
            assert!(!learn(dir.path(), tools).may_rest());
            let mut next = Answers::new(dir.path(), "1".into(), false);
            assert!(matches!(next.agent_says(HELLO, false), Step::Answer(_)));
            assert_eq!(next.agent_says(&list("1"), false), Step::Pass { greet: true });
        }
    }
}
