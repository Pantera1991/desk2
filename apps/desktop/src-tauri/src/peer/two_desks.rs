//! Two Desks opposite each other: the real client and the real server over a real connection on this machine. Only the window
//! of the one with the agents is a small stand-in.

use super::client::Peers;
use super::{Ask, DeviceKind, Want};
use crate::phone::Rights;
use crate::remote::{ALPN, Bridge, Core, DeskInfo, DeviceStore, PermissionRequest, Remote, RemoteSession, Request, Response, call, encode_payload, host_os, now};
use iroh::{Endpoint, RelayMode, SecretKey, endpoint::presets};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Default)]
struct Window {
    keys: Mutex<Vec<String>>,
    messages: Mutex<Vec<String>>,
    /// The request that waits for a yes, and the answers held down that came with it.
    asks: Mutex<Option<String>>,
    held: Mutex<Vec<String>>,
    rev: AtomicUsize,
    locked: AtomicBool,
    codes_used: AtomicUsize,
}

impl Bridge for Window {
    fn sessions(&self) -> Vec<RemoteSession> { vec![] }
    fn link_code_used(&self) { self.codes_used.fetch_add(1, Ordering::SeqCst); }
    fn read_lines(&self, _: &str, _: u32) -> Result<String, String> { Ok("terminal".into()) }
    fn send_text(&self, _: &str, _: &str) -> Result<(), String> { panic!("a computer has no terminal here") }
    fn permissions(&self) -> Vec<PermissionRequest> { vec![] }
    fn answer_permission(&self, _: &str, _: bool) -> Result<(), String> { Ok(()) }
    fn locked(&self) -> bool { self.locked.load(Ordering::SeqCst) }
    fn desk_info(&self) -> DeskInfo { DeskInfo { name: "PC w domu".into(), os: host_os(), worktrees: 0, active_sessions: 0 } }
    fn phone(&self, _: &str, _: crate::phone::Action) -> Result<Value, String> { Ok(json!({ "name": "PC w domu", "os": "windows", "network": ["aa:bb"], "battery": null })) }

    fn peer(&self, _: &str, ask: Ask, alive: &dyn Fn() -> bool) -> Result<Value, String> {
        match ask {
            Ask::Say { key, text, .. } => {
                let mut keys = self.keys.lock().unwrap();
                if !keys.contains(&key) {
                    keys.push(key);
                    self.messages.lock().unwrap().push(text);
                    self.rev.fetch_add(1, Ordering::SeqCst);
                }
                Ok(json!({}))
            }
            Ask::Answer { request, held, .. } => {
                let mut asks = self.asks.lock().unwrap();
                if asks.as_deref() != Some(request.as_str()) {
                    return Err("stale".into());
                }
                *asks = None;
                *self.held.lock().unwrap() = held;
                Ok(json!({}))
            }
            Ask::Chats { want, wait } => {
                let after = want[0].after.clone();
                let until = Instant::now() + Duration::from_secs(wait.into());
                let rev = || self.rev.load(Ordering::SeqCst).to_string();
                while after.as_deref() == Some(rev().as_str()) && alive() && Instant::now() < until {
                    std::thread::sleep(Duration::from_millis(20));
                }
                Ok(json!({ "rev": rev(), "turns": *self.messages.lock().unwrap() }))
            }
            _ => Ok(json!({ "rev": "1" })),
        }
    }
}

async fn endpoint() -> Endpoint {
    Endpoint::builder(presets::Minimal).secret_key(SecretKey::generate()).relay_mode(RelayMode::Disabled).clear_ip_transports().bind_addr("127.0.0.1:0").unwrap().bind().await.unwrap()
}

struct Pair { pc: Arc<Core>, window: Arc<Window>, server: Remote, server_end: Endpoint, mac: Arc<Peers>, _dirs: [tempfile::TempDir; 2] }

impl Pair {
    async fn new() -> Self {
        let dirs = [tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap()];
        let window = Arc::new(Window::default());
        let pc = Core::new(DeviceStore::load(&dirs[0].path().join("remote-devices.json")), window.clone(), Box::new(|_| {}));
        let server_end = endpoint().await;
        let server = Remote::serve(server_end.clone(), pc.clone());
        let mac = Arc::new(Peers::over(dirs[1].path(), endpoint().await));
        mac.places.lock().unwrap().insert(server.node_id(), server_end.addr());
        Self { pc, window, server, server_end, mac, _dirs: dirs }
    }

    fn id(&self) -> String { self.server.node_id() }

    fn code(&self) -> String {
        encode_payload(&self.server.payload(self.pc.issue_computer_token(now()).0, DeviceKind::Computer))
    }

    async fn paired(rights: Rights) -> Self {
        let two = Self::new().await;
        two.mac.pair(&two.code(), "MacBook").await.unwrap();
        let id = two.pc.link_view(now()).unwrap().id;
        assert!(two.pc.link_answer(&id, Some(rights), now()).unwrap());
        assert_eq!(two.mac.pair_wait().await.unwrap(), "allowed");
        two
    }

    async fn ask(&self, ask: Ask) -> Result<Value, String> {
        self.mac.ask(&self.id(), ask).await.map(|a| a["data"].clone()).map_err(|e| e.code)
    }

    fn device(&self) -> crate::remote::Device { self.pc.status()[0].device.clone() }
}

const ALL: Rights = Rights { sessions: true, approvals: true, screen: true, power: true, unlock: true, files: true };

fn key(n: u8) -> String { format!("{n:032x}") }
fn say(n: u8, text: &str) -> Ask { Ask::Say { key: key(n), slug: "shop-claude-1".into(), text: text.into(), files: vec![] } }
fn chat(after: Option<String>, wait: u32) -> Ask { Ask::Chats { want: vec![Want { slug: "shop-claude-1".into(), after, have: vec![] }], wait } }
fn answer(request: &str, held: Vec<String>) -> Ask {
    Ask::Answer { slug: "shop-claude-1".into(), request: request.into(), allow: true, always: false, answers: BTreeMap::from([("Publish?".into(), "Publish 2.0".into())]), held }
}

#[tokio::test(flavor = "multi_thread")]
async fn nothing_is_connected_until_the_person_at_the_computer_says_yes() {
    let two = Pair::new().await;
    // The code for a phone does not lead here, and the one for a computer pairs nobody by itself.
    let phone = encode_payload(&two.server.payload(two.pc.issue_token(now()).0, DeviceKind::Phone));
    assert_eq!(two.mac.pair(&phone, "MacBook").await.unwrap_err().code, "phoneCode");
    let (token, _) = two.pc.issue_computer_token(now());
    assert!(matches!(two.pc.handle("thief", Request::Pair { token, name: "x".into() }, now()), Response::Error { code, .. } if code == "token"));

    let code = two.code();
    let shown = two.mac.pair(&code, "MacBook").await.unwrap();
    let asked = two.pc.link_view(now()).unwrap();
    assert_eq!((shown["signs"].as_str().unwrap(), asked.name.as_str()), (asked.signs.as_str(), "MacBook"));
    assert!(two.pc.status().is_empty() && two.ask(chat(None, 0)).await == Err("unknown".into()));
    assert_eq!(two.mac.pair(&code, "MacBook").await.unwrap_err().code, "token", "it works once");
    assert_eq!(two.window.codes_used.load(Ordering::SeqCst), 1, "the screen takes the code away, and only for the right one");

    assert!(two.pc.link_answer(&asked.id, None, now()).unwrap());
    assert_eq!(two.mac.pair_wait().await.unwrap(), "refused");
    assert!(two.pc.status().is_empty() && !two._dirs[1].path().join("peer-computers.json").exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_computer_never_gets_the_screen_the_power_or_the_list_of_the_phone() {
    let two = Pair::paired(ALL).await;
    let device = two.device();
    let most = Rights { sessions: true, approvals: true, files: true, ..Default::default() };
    assert_eq!((device.kind, device.rights()), (DeviceKind::Computer, most));
    // Not later either, and not from a file that somebody has changed.
    two.pc.set_rights(&device.node_id, ALL).unwrap();
    assert_eq!(two.device().rights(), most);

    for request in [
        json!({ "type": "do", "action": { "kind": "unlock", "password": "x" } }), json!({ "type": "do", "action": { "kind": "screen", "width": 800 } }),
        json!({ "type": "do", "action": { "kind": "power", "act": "sleep" } }), json!({ "type": "do", "action": { "kind": "clipboard" } }),
        json!({ "type": "do", "action": { "kind": "readFile", "path": "/etc/hosts" } }), json!({ "type": "sendText", "slug": "a", "text": "x" }),
        json!({ "type": "readLines", "slug": "a", "lines": 10 }), json!({ "type": "answerPermission", "id": "1", "allow": true }), json!({ "type": "callStart" }),
    ] {
        let answer = two.pc.handle(&device.node_id, serde_json::from_value(request.clone()).unwrap(), now());
        assert!(matches!(&answer, Response::Error { code, .. } if code == "forbidden"), "{request}: {answer:?}");
    }
    let about = two.mac.look(&two.id()).await.unwrap();
    assert!(about["version"].is_string() && about["peer"]["can"].is_array() && about.get("network").is_none(), "{about}");

    // A phone keeps all that it had, and cannot use the list of a computer.
    let (token, _) = two.pc.issue_token(now());
    assert_eq!(two.pc.handle("phone", Request::Connect { token, name: "Phone".into(), rights: ALL }, now()), Response::Paired);
    assert!(matches!(two.pc.handle("phone", Request::Peer { ask: chat(None, 0) }, now()), Response::Error { code, .. } if code == "forbidden"));
    assert!(matches!(two.pc.handle("phone", Request::ReadLines { slug: "a".into(), lines: 5 }, now()), Response::Lines { .. }));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_lost_connection_loses_no_message_and_sends_none_twice() {
    let two = Pair::paired(ALL).await;
    two.ask(say(1, "Fix the basket")).await.unwrap();
    let rev = two.ask(chat(None, 0)).await.unwrap()["rev"].as_str().unwrap().to_string();

    // The connection goes while an answer is held, and the work on the other side goes on.
    let held = tokio::spawn({ let (mac, id, rev) = (two.mac.clone(), two.id(), rev.clone()); async move { mac.ask(&id, chat(Some(rev), 25)).await } });
    tokio::time::sleep(Duration::from_millis(300)).await;
    two.mac.cut(&two.id()).await;
    assert_eq!(held.await.unwrap().unwrap_err().code, "offline");
    two.window.messages.lock().unwrap().push("done meanwhile".into());

    // Nobody knows whether this one got there: it is asked again with the same key.
    two.ask(say(2, "Now run the tests")).await.unwrap();
    two.mac.cut(&two.id()).await;
    two.ask(say(2, "Now run the tests")).await.unwrap();
    let now = two.ask(chat(Some(rev), 25)).await.unwrap();
    assert_eq!(now["turns"], json!(["Fix the basket", "done meanwhile", "Now run the tests"]));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_consent_reaches_only_its_own_request_and_cannot_be_forged_by_the_page() {
    let two = Pair::paired(ALL).await;
    let wait = |id: &str| *two.window.asks.lock().unwrap() = Some(id.into());
    wait("r2");
    assert_eq!(two.ask(answer("r1", vec![])).await, Err("stale".into()));
    assert!(two.window.asks.lock().unwrap().is_some(), "the late one did nothing");
    // The page says that it was held down. Desk saw no press.
    two.ask(answer("r2", vec!["Publish?".into()])).await.unwrap();
    assert!(two.window.held.lock().unwrap().is_empty());
    assert_eq!(two.ask(answer("r2", vec![])).await, Err("stale".into()), "somebody was faster");
    wait("r3");
    two.mac.hold(&two.id(), "r3", "Publish?", "Publish 2.0");
    two.ask(answer("r3", vec![])).await.unwrap();
    assert_eq!(*two.window.held.lock().unwrap(), ["Publish?"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_withdrawn_right_and_a_lock_count_from_the_next_request_and_for_a_held_one() {
    let two = Pair::paired(ALL).await;
    let node = two.device().node_id;
    two.pc.set_rights(&node, Rights { approvals: false, ..ALL }).unwrap();
    assert_eq!(two.ask(answer("r1", vec![])).await, Err("forbidden".into()));
    two.ask(chat(None, 0)).await.unwrap();

    two.window.locked.store(true, Ordering::SeqCst);
    assert_eq!(two.ask(chat(None, 0)).await, Err("locked".into()));
    two.window.locked.store(false, Ordering::SeqCst);

    let rev = two.ask(chat(None, 0)).await.unwrap()["rev"].as_str().unwrap().to_string();
    let begun = Instant::now();
    let held = tokio::spawn({ let (mac, id) = (two.mac.clone(), two.id()); async move { mac.ask(&id, chat(Some(rev), 25)).await } });
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(two.pc.revoke(&node).unwrap());
    assert_eq!(held.await.unwrap().unwrap_err().code, "forbidden");
    assert!(begun.elapsed() < Duration::from_secs(10), "it did not wait for the end of the hold");
    assert_eq!(two.ask(say(3, "late")).await, Err("unauthorized".into()));
    assert!(two.window.messages.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn leaving_takes_the_computer_off_both_lists() {
    let two = Pair::paired(ALL).await;
    two.mac.forget(&two.id()).await.unwrap();
    assert!(two.pc.status().is_empty());
    assert_eq!(two.ask(chat(None, 0)).await, Err("unknown".into()));
    // An old connection does not help either.
    let old = endpoint().await;
    let conn = old.connect(two.server_end.addr(), ALPN).await.unwrap();
    assert!(matches!(call(&conn, &Request::Peer { ask: chat(None, 0) }).await.unwrap(), Response::Error { code, .. } if code == "unauthorized"));
}
