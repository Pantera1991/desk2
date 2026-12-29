//! Another computer with Desk that works with this one ("Twoje komputery"). It has a list of requests of its own,
//! `Ask`, and nothing beside it: no screen, no mouse, no power, no unlocking, no clipboard and no command of the window.
//! `remote.rs` checks the right, the lock and that the computer is still paired; `host.rs` carries a request out and
//! `client.rs` is the side that asks. The page's half of the agreement is `packages/protocol/src/peer.ts`.

use crate::phone::{Right, Rights};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub mod client;
pub mod host;
pub mod link;
#[cfg(test)]
mod two_desks;

/// As `PEER_PROTOCOL` in `peer.ts`.
pub const PROTOCOL: u32 = 1;
/// The oldest one that this Desk still understands.
pub const OLDEST: u32 = 1;
/// As `PEER_SKILLS`.
pub const SKILLS: [&str; 7] = ["board", "chat", "wait", "keys", "consents", "files", "notices"];

/// What `Action::Computer` says about this Desk. An older one leaves both out, and that is how it is known.
pub fn about(data: &mut Value) {
    data["version"] = json!(env!("CARGO_PKG_VERSION"));
    data["peer"] = json!({ "protocol": PROTOCOL, "oldest": OLDEST, "can": SKILLS });
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DeviceKind {
    #[default]
    Phone,
    Computer,
}

impl DeviceKind {
    pub fn is_phone(&self) -> bool {
        *self == Self::Phone
    }

    /// Whatever stands in the file or comes in a request: a computer never gets the screen, the power or the password.
    pub fn within(self, rights: Rights) -> Rights {
        match self {
            Self::Phone => rights,
            Self::Computer => Rights { screen: false, power: false, unlock: false, ..rights },
        }
    }
}

/// Another time for a waiting message.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum When {
    Now,
    During,
    After,
    Later,
    Send,
    Remove,
}

/// Everything another computer can ask for.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Ask {
    Board { #[serde(default)] after: Option<String>, #[serde(default)] wait: u32 },
    Notices { #[serde(default)] after: Option<String>, #[serde(default)] wait: u32 },
    NoticeAnswer { id: String, #[serde(default)] allow: Option<bool>, #[serde(default)] text: Option<String> },
    NoticeSeen { chat: String },
    /// The conversations on the screen there, in one request that is held until one of them changes.
    Chats { want: Vec<Want>, #[serde(default)] wait: u32 },
    Older { slug: String, before: String },
    Say { key: String, slug: String, text: String, #[serde(default)] files: Vec<String> },
    Interrupt { slug: String },
    /// `held`: the questions whose answer the person held down, as Desk on the other computer saw it (`client.rs` writes
    /// this, never its page).
    Answer {
        slug: String, request: String, allow: bool, #[serde(default)] always: bool,
        #[serde(default)] answers: BTreeMap<String, String>, #[serde(default)] held: Vec<String>,
    },
    Configure { slug: String, change: serde_json::Map<String, Value> },
    Queue { slug: String, id: String, mode: When },
    Catalog,
    /// Opens a chat in the background: whoever sits there keeps their screen. The first task goes as a `Say`.
    Open {
        key: String, project: String, agent: String, #[serde(default)] branch: Option<String>,
        #[serde(default)] account: Option<String>,
    },
    Close { slug: String },
    Upload { id: String, name: String, offset: u64, data: String },
    Picture { slug: String, path: String, width: u32, #[serde(default)] offset: usize },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Want {
    pub slug: String,
    #[serde(default)]
    pub after: Option<String>,
    #[serde(default)]
    pub have: Vec<String>,
}

/// Longest that an answer is held until something changes.
pub const MAX_WAIT: u32 = 25;
/// A message may bring a pasted log; a frame holds 1 MB.
const MAX_TEXT: usize = 256 * 1024;
const MAX_NAME: usize = 400;
const MAX_PATH: usize = 4096;
/// As `PEER_SETTINGS`. A new setting of a conversation stays out until somebody has thought about its right.
const SETTINGS: [&str; 10] = ["modelIdx", "acpModel", "effort", "perm", "selectedModel", "autoModel", "managerMode", "account", "fastMode", "ultracode"];

impl Ask {
    pub fn right(&self) -> Right {
        match self {
            Self::NoticeAnswer { .. } | Self::Answer { .. } => Right::Approvals,
            // How much an agent may do without a question is a consent given in advance.
            Self::Configure { change, .. } if change.contains_key("perm") => Right::Approvals,
            Self::Upload { .. } | Self::Picture { .. } => Right::Files,
            Self::Say { files, .. } if !files.is_empty() => Right::Files,
            Self::Board { .. } | Self::Notices { .. } | Self::NoticeSeen { .. } | Self::Chats { .. } | Self::Older { .. } | Self::Say { .. } | Self::Interrupt { .. }
            | Self::Configure { .. } | Self::Queue { .. } | Self::Catalog | Self::Open { .. } | Self::Close { .. } => Right::Sessions,
        }
    }

    /// Whether the core tells the window that somebody works here. Every kind has to be named, so a new one is not forgotten.
    pub fn acts(&self) -> bool {
        match self {
            // The window answers these and shows it by itself for as long as they are held.
            Self::Board { .. } | Self::Chats { .. } => false,
            // Asked all the time by every paired computer, also by one that shows its own work.
            Self::Notices { .. } => false,
            Self::NoticeAnswer { .. } | Self::NoticeSeen { .. } | Self::Older { .. } | Self::Say { .. } | Self::Interrupt { .. } | Self::Answer { .. }
            | Self::Configure { .. } | Self::Queue { .. } | Self::Catalog | Self::Open { .. } | Self::Close { .. } | Self::Upload { .. } | Self::Picture { .. } => true,
        }
    }

    /// Refused before anything is done.
    pub fn check(&self) -> Result<(), &'static str> {
        let named = |s: &str| !s.is_empty() && s.len() <= MAX_NAME;
        // Only the tiles of Sesje: Rozmowy, bots and Dot have ids with a ":" and are not part of this.
        let tile = |s: &str| named(s) && !s.contains(':');
        let short = |s: &Option<String>| s.as_ref().is_none_or(|s| s.len() <= MAX_NAME);
        let key = |s: &str| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit());
        let ok = match self {
            Self::Board { after, .. } | Self::Notices { after, .. } => short(after),
            Self::NoticeAnswer { id, allow, text } => named(id) && allow.is_some() != text.is_some() && text.as_ref().is_none_or(|t| t.len() <= crate::phone::MAX_TEXT),
            Self::NoticeSeen { chat } => named(chat),
            Self::Chats { want, .. } => (1..=16).contains(&want.len()) && want.iter().all(|w| tile(&w.slug) && short(&w.after) && w.have.len() <= 100 && w.have.iter().all(|r| r.len() <= 40)),
            Self::Older { slug, before } => tile(slug) && named(before),
            Self::Say { key: k, slug, text, files } => key(k) && tile(slug) && !(text.trim().is_empty() && files.is_empty()) && text.len() <= MAX_TEXT && files.len() <= 10,
            Self::Interrupt { slug } | Self::Close { slug } => tile(slug),
            Self::Answer { slug, request, answers, .. } => tile(slug) && named(request) && answers.iter().map(|(q, a)| q.len() + a.len()).sum::<usize>() <= 32 * 1024,
            Self::Configure { slug, change } => {
                tile(slug) && !change.is_empty() && change.keys().all(|k| SETTINGS.contains(&k.as_str())) && json!(change).to_string().len() <= 16 * 1024
            }
            Self::Queue { slug, id, .. } => tile(slug) && named(id),
            Self::Catalog => true,
            Self::Open { key: k, project, agent, branch, account } => {
                key(k) && !project.is_empty() && project.len() <= MAX_PATH && named(agent) && short(branch) && short(account)
            }
            Self::Upload { id, name, .. } => key(id) && named(name),
            Self::Picture { slug, path, width, .. } => tile(slug) && !path.is_empty() && path.len() <= MAX_PATH && crate::phone::picture::WIDTHS.contains(width),
        };
        if ok { Ok(()) } else { Err("not a valid request") }
    }

    /// How long the answer may be held, in seconds.
    pub fn wait(&self) -> u32 {
        match self {
            Self::Board { wait, .. } | Self::Notices { wait, .. } | Self::Chats { wait, .. } => (*wait).min(MAX_WAIT),
            _ => 0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(v: Value) -> Result<Ask, serde_json::Error> {
        serde_json::from_value(v)
    }

    /// The list itself is the fence: what a phone can do and a computer must not has no name in it.
    #[test]
    fn a_computer_has_no_word_for_the_screen_the_power_or_the_password() {
        for kind in ["screen", "input", "power", "unlock", "keepAwake", "evening", "clipboard", "setClipboard", "readFile", "files", "key", "computer", "saveBot", "shell"] {
            assert!(read(json!({ "kind": kind, "password": "x", "act": "sleep", "text": "x", "path": "/", "slug": "a", "key": "C-c" })).is_err(), "{kind}");
        }
        let all = Rights { sessions: true, approvals: true, screen: true, power: true, unlock: true, files: true };
        let got = DeviceKind::Computer.within(all);
        assert_eq!(got, Rights { sessions: true, approvals: true, files: true, ..Default::default() });
        assert_eq!(DeviceKind::Phone.within(all), all);
    }

    #[test]
    fn every_request_needs_its_own_right_and_a_plain_shape() {
        let key = "0123456789abcdef0123456789abcdef";
        let right = |v: Value| read(v).unwrap().right();
        assert_eq!(right(json!({ "kind": "say", "key": key, "slug": "a", "text": "x" })), Right::Sessions);
        assert_eq!(right(json!({ "kind": "say", "key": key, "slug": "a", "text": "x", "files": ["/f"] })), Right::Files);
        assert_eq!(right(json!({ "kind": "answer", "slug": "a", "request": "r", "allow": false })), Right::Approvals);
        assert_eq!(right(json!({ "kind": "noticeAnswer", "id": "n", "allow": true })), Right::Approvals);
        assert_eq!(right(json!({ "kind": "configure", "slug": "a", "change": { "effort": 2 } })), Right::Sessions);
        assert_eq!(right(json!({ "kind": "configure", "slug": "a", "change": { "effort": 2, "perm": "yolo" } })), Right::Approvals);
        let ok = |v: Value| read(v).unwrap().check().is_ok();
        assert!(ok(json!({ "kind": "chats", "want": [{ "slug": "a-claude-1" }], "wait": 25 })));
        assert!(!ok(json!({ "kind": "chats", "want": [{ "slug": "bot:b1" }] })), "bots are not part of this");
        assert!(!ok(json!({ "kind": "say", "key": "1", "slug": "a", "text": "x" })), "without its key it could go twice");
        assert!(!ok(json!({ "kind": "configure", "slug": "a", "change": { "cwd": "/" } })), "only known settings");
        assert_eq!(read(json!({ "kind": "board", "wait": 9999 })).unwrap().wait(), MAX_WAIT);
    }
}
