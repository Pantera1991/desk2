//! Pairing with another computer. The one-time code goes through a clipboard or a message, so it only lets somebody ask:
//! the person at this computer compares a few signs on both screens and says yes.
//!
//! The signs come from both keys and from a number of each side. The asking side seals its number first and opens it only
//! after it has the other one, so nobody in the middle can try keys until the signs look the same.

use super::DeviceKind;
use crate::phone::Rights;
use crate::remote::DeskOs;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::sync::{Condvar, Mutex};
use std::time::Duration;

/// How long the question waits for the person.
pub const ASK_SECS: u64 = 3 * 60;
/// Without letters and digits that look alike.
const SIGNS: &[u8; 32] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

pub fn number() -> String {
    rand::random::<[u8; 16]>().iter().map(|b| format!("{b:02x}")).collect()
}

pub fn seal(number: &str) -> String {
    Sha256::digest(format!("desk-link-seal\n{number}")).iter().map(|b| format!("{b:02x}")).collect()
}

/// Six signs, two by two: „K7 4M QX”. `works`: the computer with the agents, `asks`: the other one.
pub fn signs(works: &str, asks: &str, token: &str, works_number: &str, asks_number: &str) -> String {
    let hash = Sha256::digest(format!("desk-link-signs\n{works}\n{asks}\n{token}\n{works_number}\n{asks_number}"));
    let all: Vec<char> = hash.iter().take(6).map(|b| SIGNS[usize::from(b % 32)] as char).collect();
    all.chunks(2).map(|two| two.iter().collect::<String>()).collect::<Vec<_>>().join(" ")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Say {
    /// The other side has not opened its number yet.
    Sealed,
    Waiting,
    Allowed,
    Refused,
}

#[derive(Debug, Clone)]
struct Asked {
    id: String,
    peer: String,
    name: String,
    os: DeskOs,
    token: String,
    seal: String,
    number: String,
    signs: String,
    say: Say,
    until: u64,
}

/// As `PeerLinkAsk` in `peer.ts`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub id: String,
    pub name: String,
    pub os: DeskOs,
    pub signs: String,
    pub until: u64,
}

/// At most one computer asks at a time: each needs a code, and there is one code.
#[derive(Debug, Default)]
pub struct Links {
    now: Mutex<Option<Asked>>,
    said: Condvar,
}

impl Links {
    /// The code was right. Returns this side's number.
    pub fn begin(&self, peer: &str, name: &str, os: DeskOs, token: &str, seal: &str, now: u64) -> String {
        let number = number();
        let name: String = name.chars().filter(|c| !c.is_control()).collect::<String>().trim().chars().take(60).collect();
        *self.now.lock().unwrap() = Some(Asked {
            id: self::number(), peer: peer.into(), name, os, token: token.into(), seal: seal.into(), number: number.clone(), signs: String::new(), say: Say::Sealed, until: now + ASK_SECS,
        });
        self.said.notify_all();
        number
    }

    /// The other side opens its number: now both can show the signs. A wrong one ends the question.
    pub fn open(&self, works: &str, peer: &str, number: &str, now: u64) -> Result<(), &'static str> {
        let mut link = self.now.lock().unwrap();
        let Some(asked) = link.as_mut().filter(|a| a.peer == peer && a.say == Say::Sealed && now < a.until) else { return Err("nobody waits for this") };
        if seal(number) != asked.seal {
            *link = None;
            return Err("the number does not fit its seal");
        }
        asked.signs = signs(works, peer, &asked.token, &asked.number, number);
        asked.say = Say::Waiting;
        Ok(())
    }

    /// What the person at this computer is asked now.
    pub fn view(&self, now: u64) -> Option<View> {
        let link = self.now.lock().unwrap();
        let a = link.as_ref().filter(|a| a.say == Say::Waiting && now < a.until)?;
        Some(View { id: a.id.clone(), name: a.name.clone(), os: a.os, signs: a.signs.clone(), until: a.until })
    }

    /// The person answered exactly the question `id`. `save` pairs the computer; only then the other side hears yes.
    pub fn answer(&self, id: &str, allow: bool, now: u64, save: impl FnOnce(&str, &str) -> Result<(), String>) -> Result<bool, String> {
        let mut link = self.now.lock().unwrap();
        let Some(asked) = link.as_mut().filter(|a| a.id == id && a.say == Say::Waiting && now < a.until) else { return Ok(false) };
        if allow {
            save(&asked.peer, &asked.name)?;
        }
        asked.say = if allow { Say::Allowed } else { Say::Refused };
        drop(link);
        self.said.notify_all();
        Ok(true)
    }

    /// For the asking side: waits up to `limit` for the answer. None: there is no question of this computer any more.
    pub fn wait(&self, peer: &str, limit: Duration, now: impl Fn() -> u64) -> Option<Say> {
        let link = self.now.lock().unwrap();
        let waits = |l: &mut Option<Asked>| l.as_ref().is_some_and(|a| a.peer == peer && a.say == Say::Waiting && now() < a.until);
        let (link, _) = self.said.wait_timeout_while(link, limit, waits).unwrap();
        link.as_ref().filter(|a| a.peer == peer && (a.say != Say::Waiting || now() < a.until)).map(|a| a.say)
    }

    pub fn clear(&self) {
        *self.now.lock().unwrap() = None;
        self.said.notify_all();
    }
}

/// The rights as the person left them, never more than a computer may have.
pub fn given(rights: Rights) -> Rights {
    DeviceKind::Computer.within(rights)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_sides_show_the_same_signs_and_a_changed_number_ends_the_question() {
        let links = Links::default();
        let mine = number();
        let theirs = links.begin("mac", "MacBook\nAdama", DeskOs::Macos, "code", &seal(&mine), 100);
        assert!(links.view(100).is_none(), "nothing to compare yet");
        links.open("pc", "mac", &mine, 101).unwrap();
        let view = links.view(101).unwrap();
        assert_eq!((view.signs.as_str(), view.name.as_str()), (signs("pc", "mac", "code", &theirs, &mine).as_str(), "MacBookAdama"));
        assert_ne!(view.signs, signs("pc", "other", "code", &theirs, &mine), "somebody in the middle shows other signs");

        links.begin("mac", "Mac", DeskOs::Macos, "code", &seal(&mine), 100);
        assert!(links.open("pc", "mac", &number(), 101).is_err() && links.view(101).is_none());
    }

    #[test]
    fn only_the_shown_question_can_be_answered_and_only_in_time() {
        let links = Links::default();
        let mine = number();
        let ask = |at| {
            links.begin("mac", "Mac", DeskOs::Macos, "code", &seal(&mine), at);
            links.open("pc", "mac", &mine, at).unwrap();
            links.view(at).unwrap().id
        };
        let old = ask(100);
        let id = ask(100);
        assert!(!links.answer(&old, true, 101, |_, _| panic!("the one before")).unwrap());
        assert!(!links.answer(&id, true, 100 + ASK_SECS, |_, _| panic!("too late")).unwrap());
        assert!(links.answer(&id, true, 101, |_, _| Err("disk".into())).is_err());
        assert_eq!(links.wait("mac", Duration::ZERO, || 101), Some(Say::Waiting), "not saved is not allowed");
        assert!(links.answer(&id, false, 101, |_, _| panic!("a refusal pairs nobody")).unwrap());
        assert_eq!((links.wait("mac", Duration::ZERO, || 101), links.wait("else", Duration::ZERO, || 101)), (Some(Say::Refused), None));
    }
}
