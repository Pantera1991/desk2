//! Extensions of the built-in browser: Safari web extensions from the apps on this Mac, or from a folder.
//!
//! WebKit itself runs them (macOS 15.4 and later, `browser_extensions/mac.rs`). Desk finds them, asks the person
//! first, remembers the answer and plays the part of the browser: tabs, the button on the bar, its popup and the
//! questions about permissions. Desk ships no extension, and none starts by itself.
//!
//! An agent can read everything on a page it works in, also a password that an extension wrote there. So pages
//! opened by agents have no extensions until the person turns them on, and agents never see an extension's own page.

use crate::accounts::{with_store_lock, write_atomic};
use crate::{env, native_browser as pages};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Emitter};
use tauri_plugin_dialog::DialogExt;

#[cfg(target_os = "macos")]
mod mac;
#[cfg(target_os = "macos")]
pub(crate) use mac::{closed, configuration, opened, tabs_changed};

/// WebKit gives the pages of extensions addresses with this scheme.
pub(crate) const SCHEME: &str = "webkit-extension";
const EVENT: &str = "browser-extensions";
/// The one that Desk knows by name: the panel offers it, and says "passwords" and "vault" about it.
const BITWARDEN: &str = "com.bitwarden.desktop.safari";
/// Who signs it. Anybody can give an extension the same name.
const BITWARDEN_TEAM: &str = "LTZ2PFU5D6";
const BITWARDEN_STORE: &str = "macappstore://apps.apple.com/app/bitwarden/id1352778147";
const SYSTEM_UPDATE: &str = "x-apple.systempreferences:com.apple.Software-Update-Settings.extension";

/// An extension the person added, and what they agreed to.
#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
struct Record {
    /// Of the app extension, or of the folder. WebKit finds the data of the extension by it.
    id: String,
    path: PathBuf,
    name: String,
    /// Who signed it. Later only the same one may bring a new version. None for a folder.
    team: Option<String>,
    /// On all pages it wants; else Desk asks on every new site.
    everywhere: bool,
    permissions: BTreeSet<String>,
    patterns: BTreeSet<String>,
    /// The sites the person said yes to.
    hosts: BTreeSet<String>,
    enabled: bool,
    /// Its icon stands on the bar.
    pinned: bool,
    agent_pages: bool,
}

/// What an extension says about itself.
#[derive(Debug, Clone, Default)]
struct Look {
    id: String,
    name: String,
    about: String,
    maker: Option<String>,
    team: Option<String>,
    /// A `data:` address of a PNG.
    icon: Option<String>,
    permissions: Vec<String>,
    patterns: Vec<String>,
    all_sites: bool,
}

/// A question that waits for the person.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Ask {
    id: u64,
    extension: String,
    name: String,
    /// The site it wants to work on, or None when it wants more permissions.
    site: Option<String>,
    permissions: Vec<String>,
}

#[derive(Default)]
struct Live {
    records: Option<Vec<Record>>,
    /// Why an extension that is on does not run.
    errors: BTreeMap<String, String>,
    asks: Vec<Ask>,
    last_ask: u64,
    /// Sites the person said no to. Until Desk quits: "ask on every new page" asks again next time.
    refused: HashSet<(String, String)>,
    looks: HashMap<PathBuf, (Stamp, Result<Look, String>)>,
}

/// When the files that describe an extension changed.
type Stamp = Vec<Option<SystemTime>>;

fn live() -> MutexGuard<'static, Live> {
    static LIVE: OnceLock<Mutex<Live>> = OnceLock::new();
    LIVE.get_or_init(Mutex::default).lock().unwrap_or_else(|e| e.into_inner())
}

/// One change at a time: adding, turning on and removing wait for WebKit in between.
fn turn() -> MutexGuard<'static, ()> {
    static TURN: Mutex<()> = Mutex::new(());
    TURN.lock().unwrap_or_else(|e| e.into_inner())
}

// ── What is saved ───────────────────────────────────────────────────────────

fn store(support: &Path) -> PathBuf {
    support.join("browser-extensions.json")
}

fn read(support: &Path) -> Vec<Record> {
    std::fs::read(store(support)).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

fn write(support: &Path, records: &[Record]) -> Result<(), String> {
    with_store_lock(support, "browser-extensions.lock", || {
        write_atomic(&store(support), &serde_json::to_vec_pretty(records).map_err(|e| e.to_string())?)
    })
}

fn records() -> Vec<Record> {
    live().records.get_or_insert_with(|| read(&env::support_dir())).clone()
}

fn record(id: &str) -> Result<Record, String> {
    records().into_iter().find(|r| r.id == id).ok_or_else(|| tr!("Tego rozszerzenia już nie ma.", "This extension is gone.").into())
}

/// Saves first, so what Desk does is never more than what it will do after a new start.
fn change(edit: impl FnOnce(&mut Vec<Record>)) -> Result<(), String> {
    let mut all = records();
    edit(&mut all);
    write(&env::support_dir(), &all)?;
    live().records = Some(all);
    Ok(())
}

fn change_one(id: &str, edit: impl FnOnce(&mut Record)) -> Result<(), String> {
    record(id)?;
    change(|all| {
        if let Some(record) = all.iter_mut().find(|r| r.id == id) {
            edit(record);
        }
    })
}

fn is_bitwarden(id: &str, team: Option<&str>) -> bool {
    id == BITWARDEN && team == Some(BITWARDEN_TEAM)
}

/// WebKit gives a page all extensions that run, or none. So a page of an agent has them only when the person
/// allowed that for every one of them.
fn on_agent_pages(records: &[Record]) -> bool {
    let mut on = records.iter().filter(|r| r.enabled).peekable();
    on.peek().is_some() && on.all(|r| r.agent_pages)
}

/// Does this system run extensions at all?
pub(crate) fn supported() -> bool {
    #[cfg(target_os = "macos")]
    return mac::supported();
    #[cfg(not(target_os = "macos"))]
    false
}

/// Do the pages that agents open have extensions?
pub(crate) fn agents_have_them() -> bool {
    on_agent_pages(&records())
}

// ── Finding them ────────────────────────────────────────────────────────────

/// The folder with `manifest.json`.
fn resources(path: &Path) -> PathBuf {
    if path.extension().is_some_and(|e| e == "appex") { path.join("Contents/Resources") } else { path.to_path_buf() }
}

fn stamp(path: &Path) -> Stamp {
    [resources(path).join("manifest.json"), path.join("Contents/Info.plist")]
        .iter()
        .map(|file| std::fs::metadata(file).and_then(|m| m.modified()).ok())
        .collect()
}

/// The parts of the apps in `folders` that could be an extension of a browser.
fn app_extensions(folders: &[PathBuf]) -> Vec<PathBuf> {
    let inside = |dir: &Path, kind: &str| -> Vec<PathBuf> {
        let mut all: Vec<_> = std::fs::read_dir(dir)
            .into_iter()
            .flatten()
            .filter_map(|e| Some(e.ok()?.path()))
            .filter(|p| p.extension().is_some_and(|e| e == kind))
            .collect();
        all.sort();
        all
    };
    folders
        .iter()
        .flat_map(|dir| inside(dir, "app"))
        .flat_map(|app| inside(&app.join("Contents/PlugIns"), "appex"))
        // The older kind of Safari extension has no manifest and works in Safari only.
        .filter(|part| resources(part).join("manifest.json").is_file())
        .collect()
}

fn look(app: &AppHandle, path: &Path) -> Result<Look, String> {
    let now = stamp(path);
    if let Some((then, look)) = live().looks.get(path)
        && *then == now
    {
        return look.clone();
    }
    let look = fresh_look(app, path);
    live().looks.insert(path.into(), (now, look.clone()));
    look
}

fn fresh_look(app: &AppHandle, path: &Path) -> Result<Look, String> {
    if !path.exists() {
        return Err(tr!("nie ma go już na tym Macu", "it is not on this Mac any more").into());
    }
    if !resources(path).join("manifest.json").is_file() {
        return Err(tr!("brakuje pliku manifest.json", "the file manifest.json is missing").into());
    }
    #[cfg(target_os = "macos")]
    {
        mac::look(app, path)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Err(String::new())
    }
}

/// A name for a folder that stays the same: its data must be found again.
fn folder_id(path: &Path) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(path.to_string_lossy().as_bytes());
    let hex: String = digest[..8].iter().map(|b| format!("{b:02x}")).collect();
    format!("folder.{hex}")
}

// ── Running them ────────────────────────────────────────────────────────────

#[derive(PartialEq, Clone, Copy)]
enum Start {
    Not,
    Running,
    Done,
}

static START: (Mutex<Start>, Condvar) = (Mutex::new(Start::Not), Condvar::new());

/// Starts the extensions with the first page, not with Desk: they take memory. True while a page should wait for
/// them, because they do not work on a page that is already loaded.
pub(crate) fn starting(app: &AppHandle) -> bool {
    #[cfg(target_os = "macos")]
    if mac::supported() {
        let mut start = START.0.lock().unwrap_or_else(|e| e.into_inner());
        if *start == Start::Not {
            let on: Vec<Record> = records().into_iter().filter(|r| r.enabled).collect();
            *start = if on.is_empty() { Start::Done } else { Start::Running };
            if !on.is_empty() {
                let app = app.clone();
                std::thread::spawn(move || {
                    let _turn = turn();
                    for record in on {
                        run(&app, &record);
                    }
                    *START.0.lock().unwrap_or_else(|e| e.into_inner()) = Start::Done;
                    START.1.notify_all();
                    told(&app);
                });
            }
        }
        return *start == Start::Running;
    }
    let _ = app;
    false
}

/// Not on the main thread, which the extensions need to start.
pub(crate) fn wait_for_start(patience: Duration) {
    let start = START.0.lock().unwrap_or_else(|e| e.into_inner());
    let _ = START.1.wait_timeout_while(start, patience, |start| *start == Start::Running);
}

fn told(app: &AppHandle) {
    let _ = app.emit_to("main", EVENT, ());
}

/// Loads one extension; the panel shows what went wrong.
fn run(app: &AppHandle, record: &Record) {
    let done = checked(app, record).and_then(|look| {
        #[cfg(target_os = "macos")]
        mac::load(app, record)?;
        Ok(look)
    });
    match done {
        Err(error) => {
            live().errors.insert(record.id.clone(), error);
        }
        Ok(look) => {
            live().errors.remove(&record.id);
            // A new version may want more than the person agreed to.
            let more: Vec<String> = look.permissions.iter().filter(|p| !record.permissions.contains(*p)).cloned().collect();
            if !more.is_empty() {
                ask(&record.id, &record.name, None, more);
            }
        }
    }
}

/// The extension is still there and still from the same maker.
fn checked(app: &AppHandle, record: &Record) -> Result<Look, String> {
    let look = look(app, &record.path)?;
    if look.id != record.id || look.team != record.team {
        return Err(tr!("podpis się zmienił, usuń je i dodaj jeszcze raz", "its signature changed, remove it and add it again").into());
    }
    Ok(look)
}

fn stop(app: &AppHandle, id: &str) -> Result<(), String> {
    live().asks.retain(|a| a.extension != id);
    #[cfg(target_os = "macos")]
    mac::unload(app, id)?;
    let _ = app;
    Ok(())
}

/// The number of the question. One that already waits is not asked twice.
fn ask(extension: &str, name: &str, site: Option<String>, permissions: Vec<String>) -> u64 {
    let mut live = live();
    if let Some(same) = live.asks.iter().find(|a| a.extension == extension && a.site == site && a.permissions == permissions) {
        return same.id;
    }
    live.last_ask += 1;
    let id = live.last_ask;
    live.asks.push(Ask { id, extension: extension.into(), name: name.into(), site, permissions });
    id
}

// ── Commands of the UI ──────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Added {
    id: String,
    name: String,
    icon: Option<String>,
    enabled: bool,
    everywhere: bool,
    pinned: bool,
    agent_pages: bool,
    /// The other extensions that keep all of them away from the pages of agents.
    held_by: Vec<String>,
    error: Option<String>,
    folder: bool,
    /// A password manager that Desk knows.
    passwords: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Found {
    path: PathBuf,
    name: String,
    about: String,
    maker: Option<String>,
    signed: bool,
    icon: Option<String>,
    passwords: bool,
    permissions: Vec<String>,
    /// The sites it wants to work on; None for all of them.
    sites: Option<Vec<String>>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Extensions {
    /// Only a Mac has them, so elsewhere there is no button.
    available: bool,
    /// The version of a macOS that is too old for them.
    too_old: Option<String>,
    added: Vec<Added>,
    found: Vec<Found>,
    asks: Vec<Ask>,
}

fn found(path: PathBuf, look: Look) -> Found {
    Found {
        path,
        name: look.name,
        about: look.about,
        maker: look.maker,
        signed: look.team.is_some(),
        icon: look.icon,
        passwords: is_bitwarden(&look.id, look.team.as_deref()),
        permissions: look.permissions,
        sites: (!look.all_sites).then_some(look.patterns),
    }
}

fn added(record: &Record, all: &[Record], icon: Option<String>, error: Option<String>) -> Added {
    let held_by = all.iter().filter(|r| r.id != record.id && r.enabled && !r.agent_pages).map(|r| r.name.clone());
    Added {
        id: record.id.clone(),
        name: record.name.clone(),
        icon,
        enabled: record.enabled,
        everywhere: record.everywhere,
        pinned: record.pinned,
        agent_pages: record.agent_pages,
        held_by: if record.enabled && record.agent_pages { held_by.collect() } else { Vec::new() },
        error,
        folder: record.team.is_none(),
        passwords: is_bitwarden(&record.id, record.team.as_deref()),
    }
}

fn state(app: &AppHandle) -> Extensions {
    #[cfg(target_os = "macos")]
    {
        if !mac::supported() {
            return Extensions { available: true, too_old: Some(mac::system_version()), ..Default::default() };
        }
        let all = records();
        let mine: HashSet<&str> = all.iter().map(|r| r.id.as_str()).collect();
        let folders = [PathBuf::from("/Applications"), env::home().join("Applications")];
        let mut seen = HashSet::new();
        let others = app_extensions(&folders)
            .into_iter()
            .filter_map(|path| Some((look(app, &path).ok()?, path)))
            .filter(|(look, _)| look.team.is_some() && !mine.contains(look.id.as_str()) && seen.insert(look.id.clone()))
            .map(|(look, path)| found(path, look))
            .collect();
        let errors = live().errors.clone();
        let added = all.iter().map(|r| {
            let look = look(app, &r.path);
            let icon = look.as_ref().ok().and_then(|l| l.icon.clone());
            let error = errors.get(&r.id).cloned().or(look.err()).filter(|_| r.enabled);
            added(r, &all, icon, error)
        });
        let added = added.collect();
        Extensions { available: true, too_old: None, added, found: others, asks: live().asks.clone() }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, live().looks.len(), added as fn(_, _, _, _) -> _, found as fn(_, _) -> _, app_extensions as fn(_) -> _, look as fn(_, _) -> _);
        Extensions::default()
    }
}

/// Does `act` off the main thread, one at a time, and answers with what the panel shows then.
async fn then_state(app: AppHandle, act: impl FnOnce(&AppHandle) -> Result<(), String> + Send + 'static) -> Result<Extensions, String> {
    let work = move || {
        let done = {
            wait_for_start(Duration::from_secs(20));
            let _turn = turn();
            act(&app)
        };
        told(&app);
        done.map(|()| state(&app))
    };
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn browser_extensions(app: AppHandle) -> Result<Extensions, String> {
    tauri::async_runtime::spawn_blocking(move || state(&app)).await.map_err(|e| e.to_string())
}

/// What the panel showed when the person said yes: the same fields as in `Found`.
#[derive(Debug, Default, Deserialize)]
pub(crate) struct Agreed {
    permissions: Vec<String>,
    sites: Option<Vec<String>>,
}

impl Agreed {
    /// The files may have changed since the panel read them. What they want on top of it is asked about later.
    fn limit(&self, look: &mut Look) {
        look.permissions.retain(|p| self.permissions.contains(p));
        if let Some(sites) = &self.sites {
            look.patterns.retain(|p| sites.contains(p));
        }
    }
}

/// The person agreed to what the panel said about the extension at `path`.
#[tauri::command]
pub(crate) async fn browser_extension_add(app: AppHandle, path: PathBuf, everywhere: bool, agreed: Agreed) -> Result<Extensions, String> {
    then_state(app, move |app| {
        let mut look = look(app, &path)?;
        agreed.limit(&mut look);
        let record = Record {
            id: look.id,
            path,
            name: look.name,
            team: look.team,
            everywhere,
            permissions: look.permissions.into_iter().collect(),
            patterns: look.patterns.into_iter().collect(),
            hosts: BTreeSet::new(),
            enabled: true,
            pinned: true,
            agent_pages: false,
        };
        if records().iter().any(|r| r.id == record.id) {
            return Ok(());
        }
        change(|all| all.push(record.clone()))?;
        // Before it runs: pages of agents that have extensions now must not get this one.
        pages::extend_agent_tabs(app, agents_have_them());
        starting(app);
        run(app, &record);
        Ok(())
    })
    .await
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Wish {
    enabled: Option<bool>,
    pinned: Option<bool>,
    agent_pages: Option<bool>,
}

#[tauri::command]
pub(crate) async fn browser_extension_set(app: AppHandle, id: String, wish: Wish) -> Result<Extensions, String> {
    then_state(app, move |app| {
        let before = record(&id)?;
        change_one(&id, |r| {
            r.enabled = wish.enabled.unwrap_or(r.enabled);
            r.pinned = wish.pinned.unwrap_or(r.pinned);
            r.agent_pages = wish.agent_pages.unwrap_or(r.agent_pages);
        })?;
        let now = record(&id)?;
        if before.enabled && !now.enabled {
            stop(app, &id)?;
            live().errors.remove(&id);
        }
        // Pages that lose the extensions lose them before a new one starts, pages that get them get running ones.
        let agents = agents_have_them();
        if !agents {
            pages::extend_agent_tabs(app, false);
        }
        if !before.enabled && now.enabled {
            starting(app);
            run(app, &now);
        }
        if agents {
            pages::extend_agent_tabs(app, true);
        }
        Ok(())
    })
    .await
}

/// Also forgets its data: the sign-in goes, what it keeps with its maker stays.
#[tauri::command]
pub(crate) async fn browser_extension_remove(app: AppHandle, id: String) -> Result<Extensions, String> {
    then_state(app, move |app| {
        record(&id)?;
        stop(app, &id)?;
        #[cfg(target_os = "macos")]
        mac::forget(app, &id, records().len() == 1)?;
        change(|all| all.retain(|r| r.id != id))?;
        let mut live = live();
        live.errors.remove(&id);
        live.refused.retain(|(extension, _)| *extension != id);
        drop(live);
        pages::extend_agent_tabs(app, agents_have_them());
        Ok(())
    })
    .await
}

#[tauri::command]
pub(crate) async fn browser_extension_retry(app: AppHandle, id: String) -> Result<Extensions, String> {
    then_state(app, move |app| {
        let record = record(&id)?;
        live().looks.remove(&record.path);
        stop(app, &id)?;
        starting(app);
        run(app, &record);
        Ok(())
    })
    .await
}

/// The person picks a folder with an unpacked extension. None when they changed their mind.
#[tauri::command]
pub(crate) async fn browser_extension_folder(app: AppHandle) -> Result<Option<impl Serialize>, String> {
    let work = move || {
        let Some(folder) = app.dialog().file().blocking_pick_folder() else { return Ok(None) };
        let folder = folder.into_path().map_err(|e| e.to_string())?;
        live().looks.remove(&folder);
        let look = look(&app, &folder).map_err(|e| tr!(format!("To nie jest rozszerzenie: {e}."), format!("This is not an extension: {e}.")))?;
        if records().iter().any(|r| r.id == look.id) {
            return Err(tr!(format!("{} jest już dodane.", look.name), format!("{} is already added.", look.name)));
        }
        Ok(Some(found(folder, look)))
    };
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

/// The person pressed the icon on the bar. `at` is where it stands in the page of Desk, which is `width` wide.
#[tauri::command]
pub(crate) async fn browser_extension_popup(app: AppHandle, id: String, at: crate::preview::Bounds, width: f64) -> Result<(), String> {
    let work = move || {
        starting(&app);
        wait_for_start(Duration::from_secs(20));
        #[cfg(target_os = "macos")]
        return mac::popup(&app, &id, at, width);
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (app, id, at, width);
            Ok(())
        }
    };
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

/// The answer to a question of `Extensions::asks`.
#[tauri::command]
pub(crate) async fn browser_extension_answer(app: AppHandle, ask: u64, ok: bool) -> Result<Extensions, String> {
    then_state(app, move |app| {
        let Some(asked) = live().asks.iter().find(|a| a.id == ask).cloned() else { return Ok(()) };
        if ok {
            change_one(&asked.extension, |r| match &asked.site {
                Some(site) => drop(r.hosts.insert(site.clone())),
                None => r.permissions.extend(asked.permissions.clone()),
            })?;
        } else if let Some(site) = &asked.site {
            live().refused.insert((asked.extension.clone(), site.clone()));
        }
        live().asks.retain(|a| a.id != ask);
        #[cfg(target_os = "macos")]
        mac::answer(app, asked, ok)?;
        #[cfg(not(target_os = "macos"))]
        let _ = app;
        Ok(())
    })
    .await
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Place {
    Store,
    Update,
}

/// Opens the App Store on Bitwarden, or the updates of macOS.
#[tauri::command]
pub(crate) fn browser_extension_open(place: Place) -> Result<(), String> {
    let address = match place {
        Place::Store => BITWARDEN_STORE,
        Place::Update => SYSTEM_UPDATE,
    };
    crate::background::command("/usr/bin/open").arg(address).spawn().map(drop).map_err(|e| e.to_string())
}

/// For `tests/browser_extensions.rs`, which has no UI to press the buttons.
#[cfg(target_os = "macos")]
#[doc(hidden)]
pub mod trial {
    use super::*;
    use tauri::async_runtime::block_on;

    fn text(done: Result<Extensions, String>) -> Result<String, String> {
        done.and_then(|s| serde_json::to_string(&s).map_err(|e| e.to_string()))
    }
    pub fn state(app: &AppHandle) -> Result<String, String> {
        text(block_on(browser_extensions(app.clone())))
    }
    pub fn add(app: &AppHandle, path: &str, everywhere: bool) -> Result<String, String> {
        let agreed = Agreed { permissions: look(app, Path::new(path))?.permissions, sites: None };
        text(block_on(browser_extension_add(app.clone(), path.into(), everywhere, agreed)))
    }
    pub fn set(app: &AppHandle, id: &str, wish: &str) -> Result<String, String> {
        text(block_on(browser_extension_set(app.clone(), id.into(), serde_json::from_str(wish).map_err(|e| e.to_string())?)))
    }
    pub fn remove(app: &AppHandle, id: &str) -> Result<String, String> {
        text(block_on(browser_extension_remove(app.clone(), id.into())))
    }
    pub fn answer(app: &AppHandle, ask: u64, ok: bool) -> Result<String, String> {
        text(block_on(browser_extension_answer(app.clone(), ask, ok)))
    }
    pub fn popup(app: &AppHandle, id: &str) -> Result<(), String> {
        block_on(browser_extension_popup(app.clone(), id.into(), crate::preview::Bounds { x: 400.0, y: 8.0, width: 28.0, height: 28.0 }, 900.0))
    }
    /// Runs a script in the open popup, as if the person had used it.
    pub fn in_popup(app: &AppHandle, script: &str) -> Result<String, String> {
        mac::in_popup(app, script)
    }
    pub fn agent_opens(app: &AppHandle, session: &str, url: &str) -> Result<String, String> {
        pages::open_in(app, session, url, true)
    }
    /// The addresses that the agents of a session can see.
    pub fn agent_sees(session: &str) -> Vec<String> {
        pages::tabs(session).into_iter().map(|t| t.url).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn of(id: &str, enabled: bool, agent_pages: bool) -> Record {
        Record { id: id.into(), name: id.to_uppercase(), team: Some("TEAM".into()), enabled, agent_pages, ..Default::default() }
    }

    #[test]
    fn pages_of_agents_have_extensions_only_when_every_running_one_may_be_there() {
        assert!(!on_agent_pages(&[]));
        assert!(!on_agent_pages(&[of("a", true, false)]));
        assert!(on_agent_pages(&[of("a", true, true)]));
        assert!(!on_agent_pages(&[of("a", true, true), of("b", true, false)]));
        assert!(on_agent_pages(&[of("a", true, true), of("b", false, false)]), "one that is off does not count");
        assert!(!on_agent_pages(&[of("a", false, true)]));
    }

    #[test]
    fn the_panel_says_which_extension_keeps_the_others_away_from_agents() {
        let all = [of("a", true, true), of("b", true, false), of("c", false, false)];
        assert_eq!(added(&all[0], &all, None, None).held_by, ["B"]);
        assert!(added(&all[1], &all, None, None).held_by.is_empty());
    }

    #[test]
    fn only_the_signed_bitwarden_counts_as_bitwarden() {
        assert!(is_bitwarden(BITWARDEN, Some(BITWARDEN_TEAM)));
        assert!(!is_bitwarden(BITWARDEN, Some("ABCDE12345")));
        assert!(!is_bitwarden(BITWARDEN, None));
        assert!(!is_bitwarden("folder.1", Some(BITWARDEN_TEAM)));
    }

    #[test]
    fn a_yes_covers_only_what_was_shown() {
        let words = |all: &[&str]| all.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let now = Look { permissions: words(&["cookies", "storage"]), patterns: words(&["*://*/*", "https://a.example/*"]), ..Default::default() };
        let mut some = now.clone();
        Agreed { permissions: words(&["storage", "tabs"]), sites: Some(words(&["https://a.example/*"])) }.limit(&mut some);
        assert_eq!((some.permissions, some.patterns), (words(&["storage"]), words(&["https://a.example/*"])));
        let mut all = now.clone();
        Agreed { permissions: now.permissions.clone(), sites: None }.limit(&mut all);
        assert_eq!((all.permissions, all.patterns), (now.permissions, now.patterns), "all sites were shown as all sites");
    }

    #[test]
    fn remembers_what_the_person_agreed_to() {
        let t = tempdir().unwrap();
        assert!(read(t.path()).is_empty());
        let mut one = of("com.example.one", true, false);
        one.permissions.insert("tabs".into());
        one.hosts.insert("shop.example".into());
        write(t.path(), &[one.clone(), of("two", false, true)]).unwrap();
        assert_eq!(read(t.path()), [one, of("two", false, true)]);
    }

    #[test]
    fn finds_only_app_parts_with_a_manifest() {
        let t = tempdir().unwrap();
        let part = |app: &str, name: &str, file: &str| {
            let dir = t.path().join(app).join("Contents/PlugIns").join(name).join("Contents/Resources");
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join(file), "{}").unwrap();
        };
        part("Vault.app", "safari.appex", "manifest.json");
        part("Vault.app", "autofill.appex", "Assets.car");
        part("Old.app", "legacy.appex", "script.js");
        part("Folder", "safari.appex", "manifest.json");
        let found = app_extensions(&[t.path().into(), t.path().join("missing")]);
        assert_eq!(found, [t.path().join("Vault.app/Contents/PlugIns/safari.appex")]);
    }

    #[test]
    fn a_folder_keeps_its_name() {
        assert_eq!(folder_id(Path::new("/a/b")), folder_id(Path::new("/a/b")));
        assert_ne!(folder_id(Path::new("/a/b")), folder_id(Path::new("/a/c")));
    }

    #[test]
    fn a_question_waits_once() {
        let first = ask("test.once", "Once", Some("shop.example".into()), Vec::new());
        assert_eq!(ask("test.once", "Once", Some("shop.example".into()), Vec::new()), first);
        assert_ne!(ask("test.once", "Once", Some("bank.example".into()), Vec::new()), first);
        live().asks.retain(|a| a.extension != "test.once");
    }
}
