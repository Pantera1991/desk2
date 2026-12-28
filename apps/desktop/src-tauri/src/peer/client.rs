//! The side that asks: the computers this one works with ("Twoje komputery"), the connection to each of them and the
//! requests of the window. The window may send only `Ask`, and only while this Desk is unlocked, so the lock here covers
//! the work there too. The page cannot say that the person held a consent down: Desk saw the press itself or it did not.

use super::{Ask, OLDEST, PROTOCOL, link};
use crate::brake::consent;
use crate::lock::Lock;
use crate::phone::Action;
use crate::remote::{self, DeskOs, Request, Response, RouteInfo};
use iroh::endpoint::{Connection, QuicTransportConfig, presets};
use iroh::{Endpoint, EndpointAddr};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::State;

const CONNECT: Duration = Duration::from_secs(12);
/// Beside the seconds that the other side may hold the answer. Its window has 20 s for a request.
const REPLY: Duration = Duration::from_secs(30);
/// A cable pulled out is noticed after this long.
const SILENCE: Duration = Duration::from_secs(12);
const ALIVE: Duration = Duration::from_secs(4);
const PIECE: usize = 256 * 1024;
const MAX_FILE: u64 = 40 * 1024 * 1024;

/// As `PeerFault` in `peer.ts`. `offline`: whether the request got there is not known.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Fault {
    pub code: String,
    pub message: String,
}

fn fault(code: &str, message: impl Into<String>) -> Fault {
    Fault { code: code.into(), message: message.into() }
}

fn offline(e: impl std::fmt::Display) -> Fault {
    fault("offline", e.to_string())
}

fn locked(e: String) -> Fault {
    fault("lockedHere", e)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Known {
    id: String,
    name: String,
    os: DeskOs,
    #[serde(default)]
    relay: Option<String>,
    #[serde(default)]
    version: Option<String>,
    #[serde(default)]
    last_seen: u64,
}

/// A pairing on its way: what the person sees while the other computer is asked.
struct Pairing {
    conn: Connection,
    known: Known,
}

pub struct Peers {
    dir: PathBuf,
    known: Mutex<Vec<Known>>,
    endpoint: tokio::sync::Mutex<Option<Endpoint>>,
    lines: Mutex<HashMap<String, Arc<tokio::sync::Mutex<Option<Connection>>>>>,
    pairing: tokio::sync::Mutex<Option<Pairing>>,
    /// Answers that were held down: computer, request, question, option.
    held: Mutex<Vec<[String; 4]>>,
    /// Where a computer is, for the tests: they have no discovery.
    #[cfg(test)]
    pub places: Mutex<HashMap<String, EndpointAddr>>,
}

impl Peers {
    pub fn new(dir: &Path) -> Self {
        let known = std::fs::read(dir.join("peer-computers.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Self {
            dir: dir.into(),
            known: Mutex::new(known),
            endpoint: tokio::sync::Mutex::new(None),
            lines: Mutex::default(),
            pairing: tokio::sync::Mutex::new(None),
            held: Mutex::default(),
            #[cfg(test)]
            places: Mutex::default(),
        }
    }

    #[cfg(test)]
    pub fn over(dir: &Path, endpoint: Endpoint) -> Self {
        Self { endpoint: tokio::sync::Mutex::new(Some(endpoint)), ..Self::new(dir) }
    }

    fn save(&self, change: impl FnOnce(&mut Vec<Known>)) -> Result<(), String> {
        let mut known = self.known.lock().unwrap();
        let mut next = known.clone();
        change(&mut next);
        let text = serde_json::to_vec_pretty(&next).map_err(|e| e.to_string())?;
        crate::front::storage::write_atomic_private(&self.dir.join("peer-computers.json"), &text)?;
        *known = next;
        Ok(())
    }

    /// A key of its own: this computer may be asked over the other one at the same time.
    async fn endpoint(&self) -> Result<Endpoint, String> {
        let mut endpoint = self.endpoint.lock().await;
        if let Some(open) = endpoint.as_ref() {
            return Ok(open.clone());
        }
        let key = remote::load_or_create_key(&self.dir.join("peer-key"))?;
        let quiet = QuicTransportConfig::builder()
            .max_idle_timeout(Some(SILENCE.try_into().map_err(|_| "bad timeout")?))
            .keep_alive_interval(ALIVE)
            .build();
        let mut builder = Endpoint::builder(presets::N0).secret_key(key).transport_config(quiet);
        // An own relay of the owner is used for the way out too.
        let relay = remote::RemoteSettings::load(&self.dir.join("remote.json")).relay_url;
        if let Some(url) = relay.as_deref().map(str::trim).filter(|u| !u.is_empty()) {
            let url = url.parse().map_err(|e| format!("bad relay url: {e}"))?;
            builder = builder.relay_mode(iroh::RelayMode::custom([url]));
        }
        let open = builder.bind().await.map_err(|e| e.to_string())?;
        *endpoint = Some(open.clone());
        Ok(open)
    }

    fn place(&self, id: &str, relay: Option<&str>) -> Result<EndpointAddr, String> {
        #[cfg(test)]
        if let Some(place) = self.places.lock().unwrap().get(id) {
            return Ok(place.clone());
        }
        let mut addr = EndpointAddr::new(remote::parse_node_id(id)?);
        if let Some(url) = relay {
            addr = addr.with_relay_url(url.parse().map_err(|e| format!("bad relay url: {e}"))?);
        }
        Ok(addr)
    }

    async fn dial(&self, id: &str, relay: Option<&str>) -> Result<Connection, Fault> {
        let endpoint = self.endpoint().await.map_err(offline)?;
        let place = self.place(id, relay).map_err(|e| fault("code", e))?;
        tokio::time::timeout(CONNECT, endpoint.connect(place, remote::ALPN)).await.map_err(|_| offline("no answer"))?.map_err(offline)
    }

    /// One connection for each computer, dialed again once it is known to be lost.
    async fn line(&self, id: &str) -> Result<Connection, Fault> {
        let relay = self.known.lock().unwrap().iter().find(|k| k.id == id).ok_or_else(|| fault("unknown", "not on the list"))?.relay.clone();
        let line = self.lines.lock().unwrap().entry(id.into()).or_default().clone();
        let mut line = line.lock().await;
        if let Some(conn) = line.as_ref().filter(|c| c.close_reason().is_none()) {
            return Ok(conn.clone());
        }
        let conn = self.dial(id, relay.as_deref()).await?;
        *line = Some(conn.clone());
        Ok(conn)
    }

    /// As a network that went away in the middle.
    #[cfg(test)]
    pub async fn cut(&self, id: &str) {
        let line = self.lines.lock().unwrap().get(id).cloned();
        if let Some(line) = line
            && let Some(conn) = line.lock().await.as_ref()
        {
            conn.close(1u32.into(), b"cut");
        }
    }

    fn drop_line(&self, id: &str) {
        if let Some(line) = self.lines.lock().unwrap().remove(id)
            && let Ok(mut line) = line.try_lock()
            && let Some(conn) = line.take()
        {
            conn.close(0u32.into(), b"bye");
        }
    }

    /// Sends once. A request that may have got there is never sent again from here: the window does that, with its key.
    async fn send(&self, id: &str, request: &Request, held: u32) -> Result<(Value, Option<RouteInfo>), Fault> {
        let conn = self.line(id).await?;
        let limit = REPLY + Duration::from_secs(held.into());
        let answer = match tokio::time::timeout(limit, remote::call(&conn, request)).await {
            Ok(Ok(answer)) => answer,
            Ok(Err(e)) => return Err(offline(e)),
            Err(_) => {
                // The computer is there, but nothing comes: the next request begins with a fresh connection.
                self.drop_line(id);
                return Err(offline("no answer in time"));
            }
        };
        Ok((plain(answer)?, remote::route_of(&conn)))
    }

    pub async fn ask(&self, id: &str, mut ask: Ask) -> Result<Value, Fault> {
        if let Ask::Answer { request, allow, answers, held, .. } = &mut ask {
            *held = if *allow { self.take_held(id, request, answers) } else { Vec::new() };
        }
        ask.check().map_err(|e| fault("bad_request", e))?;
        let wait = ask.wait();
        let (data, route) = self.send(id, &Request::Peer { ask }, wait).await?;
        Ok(json!({ "data": data, "route": route }))
    }

    /// The questions of this request whose chosen answer the person held down. Whatever else was held is forgotten.
    fn take_held(&self, id: &str, request: &str, answers: &BTreeMap<String, String>) -> Vec<String> {
        let mut held = self.held.lock().unwrap();
        let mine: Vec<[String; 4]> = held.iter().filter(|h| h[0] == id && h[1] == request).cloned().collect();
        held.retain(|h| h[0] != id || h[1] != request);
        mine.into_iter().filter(|h| answers.get(&h[2]) == Some(&h[3])).map(|[_, _, question, _]| question).collect()
    }

    pub fn hold(&self, id: &str, request: &str, question: &str, option: &str) {
        let mut held = self.held.lock().unwrap();
        held.retain(|h| h[0] != id || h[1] != request || h[2] != question);
        // Requests that nobody answered from here.
        let extra = held.len().saturating_sub(40);
        held.drain(..extra);
        held.push([id, request, question, option].map(String::from));
    }

    /// Whether the computer is there, and whether both understand each other.
    pub async fn look(&self, id: &str) -> Result<Value, Fault> {
        let (mut data, route) = self.send(id, &Request::Do { action: Action::Computer }, 0).await?;
        let version = data["version"].as_str().map(str::to_string);
        let text = |key: &str| data[key].as_str().unwrap_or_default().to_string();
        let (name, now) = (text("name"), remote::now());
        let _ = self.save(|all| {
            for k in all.iter_mut().filter(|k| k.id == id) {
                (k.version, k.last_seen) = (version.clone(), now);
                if !name.is_empty() {
                    k.name = name.clone();
                }
            }
        });
        understood(&data)?;
        // What this side has no use for stays out of the page.
        let keep = ["name", "os", "locked", "version", "peer", "rights"].map(|key| (key.to_string(), data[key].take()));
        let mut out = Value::Object(keep.into_iter().collect());
        out["route"] = json!(route);
        Ok(out)
    }

    /// The first half of pairing. Answers `{ name, os, signs }`: the same signs stand on the other screen.
    pub async fn pair(&self, code: &str, name: &str) -> Result<Value, Fault> {
        let code = remote::decode_payload(code.trim()).map_err(|e| fault("code", e))?;
        let conn = self.dial(&code.node, code.relay.as_deref()).await?;
        let mine = link::number();
        let first = Request::Link { token: code.token.clone(), name: name.into(), os: remote::host_os(), seal: link::seal(&mine) };
        let data = match exchange(&conn, &first).await {
            Ok(data) => data,
            // An older Desk does not know the request. Nothing was paired: the code was not even looked at.
            Err(e) if e.code == "bad_request" => return Err(fault("old", e.message)),
            Err(e) if e.code == "token" && code.kind.is_phone() => return Err(fault("phoneCode", e.message)),
            Err(e) => return Err(e),
        };
        let (Some(theirs), Ok(os)) = (data["number"].as_str(), serde_json::from_value::<DeskOs>(data["os"].clone())) else { return Err(fault("bad_request", "unexpected answer")) };
        exchange(&conn, &Request::LinkOpen { number: mine.clone() }).await?;
        let me = self.endpoint().await.map_err(offline)?.id().to_string();
        let signs = link::signs(&code.node, &me, &code.token, theirs, &mine);
        let name = data["name"].as_str().filter(|n| !n.is_empty()).or(code.name.as_deref()).unwrap_or("Desk").to_string();
        let seen = json!({ "id": code.node, "name": name, "os": os, "signs": signs });
        let known = Known { id: code.node, name, os, relay: code.relay, version: None, last_seen: 0 };
        *self.pairing.lock().await = Some(Pairing { conn, known });
        Ok(seen)
    }

    /// Waits a while for the person at the other computer: "waiting", "allowed" or "refused".
    pub async fn pair_wait(&self) -> Result<String, Fault> {
        let conn = self.pairing.lock().await.as_ref().map(|p| p.conn.clone()).ok_or_else(|| fault("link", "nothing to wait for"))?;
        let say = exchange(&conn, &Request::LinkWait).await?["say"].as_str().unwrap_or_default().to_string();
        if say == "allowed" {
            let Some(Pairing { conn, known }) = self.pairing.lock().await.take() else { return Err(fault("link", "stopped")) };
            let id = known.id.clone();
            self.save(|all| {
                all.retain(|k| k.id != known.id);
                all.push(known);
            }).map_err(|e| fault("internal", e))?;
            self.lines.lock().unwrap().insert(id, Arc::new(tokio::sync::Mutex::new(Some(conn))));
        }
        Ok(say)
    }

    pub async fn pair_stop(&self) {
        if let Some(p) = self.pairing.lock().await.take() {
            p.conn.close(0u32.into(), b"stopped");
        }
    }

    /// Off the list here. The other computer is told when it can be reached; when not, its owner takes this one off there.
    pub async fn forget(&self, id: &str) -> Result<(), String> {
        let _ = tokio::time::timeout(Duration::from_secs(3), self.send(id, &Request::Leave, 0)).await;
        self.save(|all| all.retain(|k| k.id != id))?;
        self.drop_line(id);
        self.held.lock().unwrap().retain(|h| h[0] != id);
        Ok(())
    }

    pub async fn send_file(&self, id: &str, path: &Path) -> Result<Value, Fault> {
        use base64::Engine;
        use tokio::io::AsyncReadExt;
        let refused = || fault("secret", tr!("Desk nie wysyła kluczy, haseł i plików ukrytych.", "Desk does not send keys, passwords and hidden files."));
        // Only looking at `\\host\share` would send the password hash of the owner there.
        if !crate::preview::local_path(path) {
            return Err(refused());
        }
        let real = path.canonicalize().map_err(|e| fault("file", e.to_string()))?;
        if crate::phone::secret_place(path, &crate::env::home()) || crate::phone::secret_place(&real, &crate::env::home()) {
            return Err(refused());
        }
        let mut file = tokio::fs::File::open(&real).await.map_err(|e| fault("file", e.to_string()))?;
        let about = file.metadata().await.map_err(|e| fault("file", e.to_string()))?;
        if !about.is_file() || about.len() > MAX_FILE {
            return Err(fault("file", tr!("Załącznik może mieć najwyżej 40 MB.", "An attachment can have at most 40 MB.")));
        }
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        // A file that was cut off is begun anew under another number, never glued together.
        let (number, mut offset, mut there) = (link::number(), 0u64, Value::Null);
        loop {
            let mut piece = Vec::with_capacity(PIECE);
            (&mut file).take(PIECE as u64).read_to_end(&mut piece).await.map_err(|e| fault("file", e.to_string()))?;
            if piece.is_empty() && offset > 0 {
                return Ok(there["path"].clone());
            }
            let ask = Ask::Upload { id: number.clone(), name: name.clone(), offset, data: base64::engine::general_purpose::STANDARD.encode(&piece) };
            there = self.send(id, &Request::Peer { ask }, 0).await?.0;
            offset += piece.len() as u64;
            if piece.len() < PIECE {
                return Ok(there["path"].clone());
            }
        }
    }
}

fn plain(answer: Response) -> Result<Value, Fault> {
    match answer {
        Response::Done { data } => Ok(data),
        Response::Error { code, message } => Err(fault(&code, message)),
        _ => Err(fault("bad_request", "unexpected answer")),
    }
}

async fn exchange(conn: &Connection, request: &Request) -> Result<Value, Fault> {
    plain(tokio::time::timeout(REPLY, remote::call(conn, request)).await.map_err(|_| offline("no answer in time"))?.map_err(offline)?)
}

/// An answer without these words comes from a Desk that is too old; nothing else is asked of it.
fn understood(data: &Value) -> Result<(), Fault> {
    let (theirs, oldest) = (data["peer"]["protocol"].as_u64(), data["peer"]["oldest"].as_u64());
    let version = data["version"].as_str().unwrap_or_default();
    match (theirs, oldest) {
        (Some(theirs), Some(_)) if theirs < u64::from(OLDEST) => Err(fault("old", version)),
        (Some(_), Some(oldest)) if oldest > u64::from(PROTOCOL) => Err(fault("newer", version)),
        (Some(_), Some(_)) if !version.is_empty() => Ok(()),
        _ => Err(fault("old", version)),
    }
}

// ---------------------------------------------------------------- commands ----

/// Runs only while Desk here is unlocked, and gives nothing back when it was locked meanwhile.
async fn open<T>(lock: &Lock, work: impl Future<Output = Result<T, Fault>>) -> Result<T, Fault> {
    let epoch = lock.begin_unlocked().map_err(locked)?;
    let done = work.await;
    lock.still_unlocked(epoch).map_err(locked)?;
    done
}

/// As `PeerComputer` in `peer.ts`.
#[tauri::command(async)]
pub fn peers_list(peers: State<Peers>) -> Value {
    let known = peers.known.lock().unwrap();
    known.iter().map(|k| json!({ "id": k.id, "name": k.name, "os": k.os, "version": k.version, "lastSeen": k.last_seen })).collect()
}

#[tauri::command]
pub async fn peers_pair(peers: State<'_, Peers>, lock: State<'_, Lock>, code: String) -> Result<Value, Fault> {
    open(&lock, peers.pair(&code, &crate::computer_name())).await
}

#[tauri::command]
pub async fn peers_pair_wait(peers: State<'_, Peers>, lock: State<'_, Lock>) -> Result<String, Fault> {
    open(&lock, peers.pair_wait()).await
}

#[tauri::command]
pub async fn peers_pair_stop(peers: State<'_, Peers>) -> Result<(), Fault> {
    peers.pair_stop().await;
    Ok(())
}

#[tauri::command]
pub async fn peers_forget(peers: State<'_, Peers>, lock: State<'_, Lock>, id: String) -> Result<(), Fault> {
    open(&lock, async { peers.forget(&id).await.map_err(|e| fault("internal", e)) }).await
}

#[tauri::command]
pub async fn peers_look(peers: State<'_, Peers>, lock: State<'_, Lock>, id: String) -> Result<Value, Fault> {
    open(&lock, peers.look(&id)).await
}

#[tauri::command]
pub async fn peers_ask(peers: State<'_, Peers>, lock: State<'_, Lock>, id: String, ask: Ask) -> Result<Value, Fault> {
    open(&lock, peers.ask(&id, ask)).await
}

#[tauri::command]
pub async fn peers_send_file(peers: State<'_, Peers>, lock: State<'_, Lock>, id: String, path: PathBuf) -> Result<Value, Fault> {
    open(&lock, peers.send_file(&id, &path)).await
}

/// As `chat_hold_option`: the person holds an answer to a question of the other computer down. False when Desk saw no press
/// of the mouse or the keyboard itself; then the safety brake there asks once more.
#[tauri::command(async)]
pub fn peers_hold(webview: tauri::Webview, peers: State<Peers>, lock: State<Lock>, id: String, request: String, question: String, option: String) -> Result<bool, Fault> {
    lock.begin_unlocked().map_err(locked)?;
    let window = webview.window();
    if webview.label() != "main" || window.label() != "main" || !window.is_focused().unwrap_or(false) || !consent::take_held(Instant::now()) {
        return Ok(false);
    }
    peers.hold(&id, &request, &question, &option);
    Ok(true)
}

/// Something waits on the other computer and nobody looks at this window. The text goes to the screen of this computer only.
#[tauri::command(async)]
pub fn peers_tell(app: tauri::AppHandle, lock: State<Lock>, chat: String, title: String, place: String, body: String) -> Result<(), Fault> {
    lock.begin_unlocked().map_err(locked)?;
    if !chat.starts_with("peer:") {
        return Err(fault("bad_request", "not of another computer"));
    }
    let short = |text: String| text.chars().take(280).collect::<String>();
    crate::mac_notices::show(&app, crate::mac_notices::Banner { chat, title: short(title), subtitle: short(place), body: short(body), waits: true, ..Default::default() });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_desk_without_these_words_is_too_old_and_nothing_more_is_asked() {
        let code = |v: Value| understood(&v).err().map(|e| e.code);
        assert_eq!(code(json!({ "name": "PC", "os": "windows" })).as_deref(), Some("old"));
        assert_eq!(code(json!({ "version": "3.0.0", "peer": { "protocol": 9, "oldest": 5, "can": [] } })).as_deref(), Some("newer"));
        let mut now = json!({});
        crate::peer::about(&mut now);
        assert_eq!(code(now), None);
    }

    #[test]
    fn a_held_answer_goes_only_with_its_own_request_and_choice() {
        let t = tempfile::tempdir().unwrap();
        let peers = Peers::new(t.path());
        let said = |q: &str, a: &str| BTreeMap::from([(q.to_string(), a.to_string())]);
        peers.hold("pc", "r1", "Publish?", "Publish 2.0");
        assert!(peers.take_held("pc", "r2", &said("Publish?", "Publish 2.0")).is_empty(), "another request");
        assert!(peers.take_held("laptop", "r1", &said("Publish?", "Publish 2.0")).is_empty(), "another computer");
        assert_eq!(peers.take_held("pc", "r1", &said("Publish?", "Publish 2.0")), ["Publish?"]);
        assert!(peers.take_held("pc", "r1", &said("Publish?", "Publish 2.0")).is_empty(), "it was used");
        peers.hold("pc", "r1", "Publish?", "Publish 2.0");
        assert!(peers.take_held("pc", "r1", &said("Publish?", "Not now")).is_empty(), "another choice");
    }
}
