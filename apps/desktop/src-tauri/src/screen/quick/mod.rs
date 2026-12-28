//! Short commands without a model (docs/ARCHITECTURE.md, 10.2).
//!
//! `judge` holds the rules, `tree` reads and touches controls through
//! Accessibility, `run` does one step in one application. This file ties them
//! to Desk: the application in front, the locks and the stops, and what is
//! remembered between two calls.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) mod judge;
#[cfg(target_os = "macos")]
pub(super) mod apps;
/// It also records how a step would be taken back; nothing asks for that yet.
#[cfg(target_os = "macos")]
#[allow(dead_code)]
mod run;
#[cfg(target_os = "macos")]
mod risk;
#[cfg(target_os = "macos")]
mod tree;
#[cfg(target_os = "macos")]
mod volume;
#[cfg(target_os = "macos")]
mod windows;

use crate::screen::{begin_unlocked, platform};
use serde_json::{Value as Json, json};
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

/// More lines than this and the list would cost as much as the picture.
const LISTED: usize = 160;
/// The list only saves time, so it is not waited for as long as a command is. A usual window takes 0.05–0.6 s.
const LOOK: Duration = Duration::from_millis(800);
/// For this long an application whose window could not be read to the end gets the picture at once.
const UNREAD: Duration = Duration::from_secs(30);
static TOO_MUCH: Mutex<Option<(String, Instant)>> = Mutex::new(None);

/// The front window as a list, for an agent that gets no picture: `{ app, window, complete, items }`; null when
/// there is nothing to read it from, or reading it has just taken too long.
fn look(app: &AppHandle) -> Result<Json, String> {
    let backend = platform::backend();
    if !backend.supported() {
        return Ok(Json::Null);
    }
    let epoch = begin_unlocked(app)?;
    crate::computer::require_not_paused(app)?;
    backend.require_access()?;
    let skip = {
        let unread = TOO_MUCH.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        unread
            .as_ref()
            .and_then(|(name, at)| (at.elapsed() < UNREAD).then(|| name.clone()))
    };
    let began = Instant::now();
    let Some(read) = backend.read_front_window(LOOK, skip.as_deref())? else {
        return Ok(Json::Null);
    };
    // A window that only did not answer for a moment, while it was changing, is worth another look.
    if !read.view.complete && began.elapsed() >= LOOK / 2 {
        *TOO_MUCH.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) =
            Some((read.app.clone(), Instant::now()));
    }
    let window = judge::front_window(&read.view);
    let Some((title, dialog)) = read
        .view
        .windows
        .get(window)
        .map(|w| (w.title.clone(), w.modal))
    else {
        return Ok(Json::Null);
    };
    let (items, all) = judge::listed(&read.view, window, LISTED);
    app.state::<crate::lock::Lock>().still_unlocked(epoch)?;
    Ok(json!({
        "app": read.app,
        "window": title,
        "dialog": dialog,
        "complete": read.view.complete && all,
        "items": items,
    }))
}

/// Reads the frontmost non-Desk application into `judge::View` on macOS.
#[cfg(target_os = "macos")]
pub(super) fn read_front_window(
    limit: Duration,
    skip_app: Option<&str>,
) -> Option<platform::WindowRead> {
    desk::read_front_window(limit, skip_app)
}

#[cfg(target_os = "macos")]
mod desk {
    use super::{
        apps,
        judge::{self, Intent},
        risk,
        run::{self, App, Found, Plan, Report, Speaker, State},
        volume::{self, Sound},
        windows,
    };
    use crate::screen::{begin_unlocked, frame::Rect, input, input_target, on_main};
    use serde_json::{Value as Json, json};
    use std::{
        sync::Mutex,
        time::{Duration, Instant},
    };
    use tauri::{AppHandle, Manager};

    pub struct Mac;
    impl Speaker for Mac {
        fn now(&self) -> Option<Sound> {
            volume::now()
        }
        fn set(&self, to: Sound) -> bool {
            volume::set(to)
        }
    }

    /// What waits to be done.
    #[derive(Default)]
    struct Memory {
        /// Of the lock of Desk: whoever unlocks it does not get what the one before left.
        epoch: u64,
        next: u64,
        plan: Option<(u64, i32, Instant, Plan)>,
        numbers: Option<Shown>,
    }

    /// The numbers that are on the screen.
    struct Shown {
        id: u64,
        pid: i32,
        since: Instant,
        app: String,
        numbered: run::Numbered,
        /// The controls behind the numbers, 1 first; none while parts are shown.
        visible: Vec<usize>,
    }

    /// More than this and the numbers would hide the window: it is cut into six parts.
    const MANY: usize = 60;
    static MEMORY: Mutex<Option<Memory>> = Mutex::new(None);

    fn memory<T>(epoch: u64, work: impl FnOnce(&mut Memory) -> T) -> T {
        let mut slot = MEMORY.lock().unwrap_or_else(|e| e.into_inner());
        let memory = slot.get_or_insert_default();
        if memory.epoch != epoch {
            *memory = Memory { epoch, next: memory.next, ..Memory::default() };
        }
        work(memory)
    }

    /// The application in front, when quick commands may work in it.
    fn front() -> Option<(App, apps::Running)> {
        let front = apps::front()?;
        input_target::allowed_owner(std::process::id() as i32, front.pid, Some(&front.id)).ok()?;
        (!crate::computer::native::protected_app(&front.id)).then_some(())?;
        Some((App::of(front.pid, front.name.clone())?, front))
    }

    /// Keeps a plan and tells what the bar needs to know about it.
    fn keep(epoch: u64, intent: &Intent, plan: Plan, front: Option<(App, apps::Running)>) -> Json {
        let asks = match intent {
            Intent::Click { .. } | Intent::Check { .. } | Intent::Nth => Some("click"),
            Intent::Type { .. } => Some("type"),
            _ => None,
        };
        let at = plan.at.unwrap_or_default();
        let mut told = json!({
            "label": plan.label,
            "asks": asks,
            "risk": plan.risk,
            "x": at.0,
            "y": at.1,
            "app": front.as_ref().map(|(app, _)| app.name.as_str()).unwrap_or_default(),
            "window": plan.window,
        });
        let pid = front.map_or(0, |(_, front)| front.pid);
        told["id"] = memory(epoch, |memory| {
            memory.next += 1;
            memory.plan = Some((memory.next, pid, Instant::now(), plan));
            memory.next
        })
        .into();
        told
    }

    pub fn plan(app: &AppHandle, intent: &Intent) -> Result<Json, String> {
        let epoch = begin_unlocked(app)?;
        crate::computer::require_not_paused(app)?;
        let needs_window = !matches!(intent, Intent::Volume { .. } | Intent::Open { .. } | Intent::Browse { .. } | Intent::Arrange { .. });
        if needs_window || matches!(intent, Intent::Arrange { .. }) {
            input::require_access()?;
        }
        let mut active = if needs_window { front() } else { None };
        if needs_window && active.is_none() {
            return Ok(Json::Null);
        }
        let mut found = run::find(active.as_ref().map(|(app, _)| app), intent, &Mac);
        // "Otwórz X" / "Wejdź w X": when there is no such application, click the only control called so in the front window.
        if found.is_none()
            && let Intent::Open { app: name } = intent
            && input::require_access().is_ok()
        {
            active = front();
            if let Some((target, _)) = active.as_ref() {
                found = run::find(Some(target), &Intent::Click { name: name.clone() }, &Mac);
            }
        }
        let mut plan = match found {
            None => return Ok(Json::Null),
            Some(Found::Refused(why)) => return Ok(json!({ "refused": why })),
            Some(Found::Plan(plan)) => *plan,
        };
        if matches!(plan.intent, Intent::Arrange { .. }) {
            plan.area = Some(free_area(app)?);
        }
        app.state::<crate::lock::Lock>().still_unlocked(epoch)?;
        let actual = plan.intent.clone();
        Ok(keep(epoch, &actual, plan, active))
    }

    fn middle_of(numbered: &run::Numbered, i: usize) -> (f64, f64) {
        let r = numbered.tree.view.things[i].rect;
        (r.x + r.w / 2., r.y + r.h / 2.)
    }

    /// Numbers for the front window: `{ id, app, area, parts, labels: [{ n, x, y }] }` from the
    /// corner of the window, or `{ none, app }`. `part`: only those in one of the six parts.
    pub fn numbers(app: &AppHandle, shown: Option<(u64, u8)>) -> Result<Json, String> {
        let epoch = begin_unlocked(app)?;
        crate::computer::require_not_paused(app)?;
        input::require_access()?;
        let (mut shown, part) = match shown {
            None => {
                let Some((front, running)) = front() else { return Ok(json!({ "none": true, "app": "" })) };
                let Some(numbered) = run::numbered(&front) else { return Ok(json!({ "none": true, "app": front.name })) };
                let id = memory(epoch, |memory| {
                    memory.next += 1;
                    memory.next
                });
                (Shown { id, pid: running.pid, since: Instant::now(), app: front.name, numbered, visible: vec![] }, None)
            }
            Some((id, part)) => {
                let kept = memory(epoch, |memory| memory.numbers.take_if(|shown| shown.id == id && shown.since.elapsed() < WAITS));
                let Some(shown) = kept else { return Ok(Json::Null) };
                (shown, Some(part))
            }
        };
        let area = shown.numbered.area;
        let items = &shown.numbered.items;
        let parts = part.is_none() && items.len() > MANY;
        let labels: Vec<Json> = if parts {
            shown.visible.clear();
            (1..=6u8)
                .filter(|&n| items.iter().any(|&i| judge::part_of(middle_of(&shown.numbered, i), area) == n))
                .map(|n| {
                    let (column, row) = (f64::from((n - 1) % 3), f64::from((n - 1) / 3));
                    json!({ "n": n, "x": area.w * (column + 0.5) / 3., "y": area.h * (row + 0.5) / 2. })
                })
                .collect()
        } else {
            shown.visible = items
                .iter()
                .copied()
                .filter(|&i| part.is_none_or(|part| judge::part_of(middle_of(&shown.numbered, i), area) == part))
                .collect();
            let corner = |i: usize| {
                let r = shown.numbered.tree.view.things[i].rect;
                ((r.x - area.x).max(0.), (r.y - area.y).max(0.))
            };
            shown.visible.iter().enumerate().map(|(n, &i)| json!({ "n": n + 1, "x": corner(i).0, "y": corner(i).1 })).collect()
        };
        app.state::<crate::lock::Lock>().still_unlocked(epoch)?;
        let told = json!({
            "id": shown.id,
            "app": shown.app,
            "area": { "x": area.x, "y": area.y, "width": area.w, "height": area.h },
            "parts": parts,
            "labels": labels,
        });
        memory(epoch, |memory| memory.numbers = Some(shown));
        Ok(told)
    }

    /// The plan of a click on a number that is on the screen; null when there is none such.
    pub fn pick(app: &AppHandle, id: u64, n: usize) -> Result<Json, String> {
        let epoch = begin_unlocked(app)?;
        let kept = memory(epoch, |memory| {
            memory.numbers.take_if(|shown| {
                shown.id == id && shown.since.elapsed() < WAITS && n >= 1 && n <= shown.visible.len()
            })
        });
        let Some(Shown { pid, numbered, visible, .. }) = kept else { return Ok(Json::Null) };
        let Some(front) = front().filter(|(_, running)| running.pid == pid) else { return Ok(Json::Null) };
        let plan = run::chosen(numbered, visible[n - 1]);
        app.state::<crate::lock::Lock>().still_unlocked(epoch)?;
        Ok(keep(epoch, &Intent::Nth, plan, Some(front)))
    }

    /// Reads the frontmost non-Desk application into the shared `judge::View`.
    pub(super) fn read_front_window(
        limit: Duration,
        skip_app: Option<&str>,
    ) -> Option<crate::screen::platform::WindowRead> {
        let (front, _) = front()?;
        if skip_app == Some(front.name.as_str()) {
            return None;
        }
        let tree = front.read_within(limit);
        Some(crate::screen::platform::WindowRead {
            app: front.name,
            view: tree.view,
        })
    }

    /// Checks the active document against the expected address without returning browser history or page text.
    pub fn page_matches(app: &AppHandle, url: &str) -> Result<bool, String> {
        use crate::screen::ax::{Node, string};

        let epoch = begin_unlocked(app)?;
        crate::computer::require_not_paused(app)?;
        input::require_access()?;
        let read = || {
            let expected = apps::web_url(url)?;
            let front = apps::front().filter(|front| apps::is_browser(&front.id))?;
            let application = Node::application(front.pid)?.answer_within(0.2);
            let window = application.node("AXFocusedWindow")?;
            let document = window.clone().answer_within(0.2).get("AXDocument")?;
            let actual = apps::web_url(&string(&document)?)?;
            let same = apps::front().is_some_and(|now| now.pid == front.pid)
                && application.node("AXFocusedWindow").is_some_and(|now| now.key() == window.key());
            Some(same && apps::same_web_page(&expected, &actual))
        };
        let matches = read().unwrap_or(false);
        app.state::<crate::lock::Lock>().still_unlocked(epoch)?;
        Ok(matches)
    }

    /// What the menu bar and the Dock leave free of the screen with the keyboard.
    fn free_area(app: &AppHandle) -> Result<Rect, String> {
        on_main(app, |main| {
            let screens = objc2_app_kit::NSScreen::screens(main);
            let height = screens.iter().next()?.frame().size.height;
            let free = objc2_app_kit::NSScreen::mainScreen(main)?.visibleFrame();
            Some(windows::from_top(free.origin.x, free.origin.y, free.size.width, free.size.height, height))
        })?
        .ok_or_else(|| "No screen".into())
    }

    /// Why Desk must ask before this step of an agent. An error counts as "nobody can tell".
    pub fn risk(app: &AppHandle, act: &risk::Act) -> Result<Option<risk::Assessment>, String> {
        let epoch = begin_unlocked(app)?;
        input::require_access()?;
        let found = match act {
            risk::Act::Click { x, y, button, double } => {
                let (pid, at) = input::receiver_of(app, *x, *y)?;
                let dock = objc2::rc::autoreleasepool(|_| {
                    objc2_app_kit::NSRunningApplication::runningApplicationWithProcessIdentifier(pid)
                        .and_then(|app| app.bundleIdentifier())
                        .is_some_and(|id| id.to_string() == "com.apple.dock")
                });
                Some(risk::click(pid, dock, at, button == "left" && !double))
            }
            _ => {
                let front = apps::front().ok_or("No frontmost application")?;
                risk::typed(front.pid, &front.id, act)?
            }
        };
        app.state::<crate::lock::Lock>().still_unlocked(epoch)?;
        Ok(found)
    }

    /// Longer than this and the person has gone away from the question.
    const WAITS: Duration = Duration::from_secs(300);

    /// `{ state, text }`; or `{ state: "ask", late, plan }` when a yes no longer holds and nothing was pressed.
    pub fn run(app: &AppHandle, id: u64, check: run::Check) -> Result<Json, String> {
        let epoch = begin_unlocked(app)?;
        let gone = || json!(Report::new(State::Gone, tr!("Ekran się zmienił. Nic nie wykonano.", "The screen has changed. Nothing was done.")));
        let Some((_, pid, _, plan)) =
            memory(epoch, |memory| memory.plan.take_if(|(own, _, since, _)| *own == id && since.elapsed() < WAITS))
        else {
            return Ok(gone());
        };
        let front = if pid == 0 { None } else { front().filter(|(_, front)| front.pid == pid) };
        if pid != 0 && front.is_none() {
            return Ok(gone());
        }
        let mut ask = None;
        let (report, _) = run::run(plan, front.as_ref().map(|(app, _)| app), &Mac, check, &mut ask)?;
        if let Some(run::Ask { plan, late }) = ask {
            let intent = plan.intent.clone();
            return Ok(json!({ "state": "ask", "text": "", "late": late, "plan": keep(epoch, &intent, *plan, front) }));
        }
        Ok(json!(report))
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn a_lock_of_desk_forgets_what_waited() {
            memory(7, |m| m.next = 3);
            assert_eq!(memory(7, |m| m.next), 3);
            assert!(memory(8, |m| m.plan.is_none() && m.next == 3), "ids go on, plans do not");
        }
    }
}

#[cfg(all(test, target_os = "macos"))]
mod trial {
    use super::{judge::Intent, run, volume::Sound};
    use std::time::Instant;

    struct Silent;
    impl run::Speaker for Silent {
        fn now(&self) -> Option<Sound> {
            None
        }
        fn set(&self, _: Sound) -> bool {
            false
        }
    }

    /// `DESK_TRIAL_PID=123 DESK_TRIAL_PRESS=Archiwizuj cargo test quick::trial -- --ignored --nocapture`,
    /// against a window of a test program: it presses the named control there.
    #[test]
    #[ignore = "a trial by hand: reads and presses a window of the program given by its pid"]
    fn times_of_reading_and_pressing() {
        let pid: i32 = std::env::var("DESK_TRIAL_PID").expect("DESK_TRIAL_PID").parse().expect("a pid");
        let app = run::App::of(pid, "Okno testowe".into()).expect("a program that answers");
        for _ in 0..7 {
            let started = Instant::now();
            let tree = app.read();
            eprintln!("read {} ms, things {}, complete {}", started.elapsed().as_millis(), tree.view.things.len(), tree.view.complete);
        }
        let Ok(name) = std::env::var("DESK_TRIAL_PRESS") else { return };
        for _ in 0..5 {
            let intent = Intent::Click { name: name.clone() };
            let started = Instant::now();
            let found = run::find(Some(&app), &intent, &Silent);
            let planned = started.elapsed().as_millis();
            let Some(run::Found::Plan(plan)) = found else { panic!("{name}: no plan") };
            let mut ask = None;
            let started = Instant::now();
            let (report, _) = run::run(*plan, Some(&app), &Silent, &|| Ok(()), &mut ask).expect("run");
            eprintln!("find {planned} ms, run {} ms, {:?} {}", started.elapsed().as_millis(), report.state, report.text);
        }
    }
}

/// Risk of an agent step, or a local identity for an ordinary step.
#[tauri::command]
pub async fn screen_risk(app: AppHandle, action: Json) -> Result<Json, String> {
    #[cfg(target_os = "macos")]
    {
        let act = serde_json::from_value(action).map_err(|e| e.to_string())?;
        tauri::async_runtime::spawn_blocking(move || desk::risk(&app, &act))
            .await
            .map_err(|e| e.to_string())?
            .map(|risk| serde_json::json!(risk))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let act = serde_json::from_value(action).map_err(|e| e.to_string())?;
        tauri::async_runtime::spawn_blocking(move || cross::risk(&app, &act))
            .await
            .map_err(|e| e.to_string())?
            .map(|risk| serde_json::json!(risk))
    }
}

/// What a short command means on the screen: `{ id, label, asks, risk, x, y,
/// app, window }`, `{ refused }`, or null when an agent has to look. Changes nothing.
#[tauri::command]
pub async fn screen_quick_plan(app: AppHandle, intent: Json) -> Result<Json, String> {
    #[cfg(target_os = "macos")]
    {
        let intent = serde_json::from_value(intent).map_err(|e| e.to_string())?;
        tauri::async_runtime::spawn_blocking(move || desk::plan(&app, &intent)).await.map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let intent = serde_json::from_value(intent).map_err(|e| e.to_string())?;
        tauri::async_runtime::spawn_blocking(move || cross::plan(&app, &intent))
            .await
            .map_err(|e| e.to_string())?
    }
}

/// The front window as a list of its controls and texts, or null. Changes nothing.
#[tauri::command]
pub async fn screen_quick_look(app: AppHandle, expected_url: Option<String>) -> Result<Json, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(url) = expected_url {
            #[cfg(target_os = "macos")]
            return desk::page_matches(&app, &url).map(Json::from);
            #[cfg(not(target_os = "macos"))]
            {
                let _ = url;
                return Ok(Json::Bool(false));
            }
        }
        look(&app)
    })
        .await
        .map_err(|e| e.to_string())?
}

/// Numbers on the front window. `id` and `part`: only those of one of the six parts of numbers already there.
#[tauri::command]
pub async fn screen_quick_numbers(app: AppHandle, id: Option<u64>, part: Option<u8>) -> Result<Json, String> {
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(move || desk::numbers(&app, id.zip(part))).await.map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        tauri::async_runtime::spawn_blocking(move || cross::numbers(&app, id.zip(part)))
            .await
            .map_err(|e| e.to_string())?
    }
}

/// What a click on the number would do, as `screen_quick_plan` tells it.
#[tauri::command]
pub async fn screen_quick_pick(app: AppHandle, id: u64, n: usize) -> Result<Json, String> {
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(move || desk::pick(&app, id, n)).await.map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        tauri::async_runtime::spawn_blocking(move || cross::pick(&app, id, n))
            .await
            .map_err(|e| e.to_string())?
    }
}

/// Does what `screen_quick_plan` found, and looks whether it worked: `{ state, text }`.
#[tauri::command]
pub async fn screen_quick_run(app: AppHandle, id: u64) -> Result<Json, String> {
    #[cfg(target_os = "macos")]
    {
        let own = app.clone();
        super::act(app, move |app, check| {
            let check = || {
                check()?;
                crate::computer::require_not_paused(&own)
            };
            check()?;
            desk::run(app, id, &check)
        })
        .await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let own = app.clone();
        super::act(app, move |app, check| {
            let check = || {
                check()?;
                crate::computer::require_not_paused(&own)
            };
            check()?;
            cross::run(app, id, &check)
        })
        .await
    }
}

#[cfg(not(target_os = "macos"))]
mod cross {
    use super::judge::{self, Asked, Choice, Focused, Intent, Kind, Refusal, Still, Under, View};
    use crate::screen::{
        Button, begin_unlocked,
        frame::Rect,
        keys,
        platform::{self, Check},
    };
    use serde::{Deserialize, Serialize};
    use serde_json::{Value as Json, json};
    use std::{
        collections::hash_map::DefaultHasher,
        hash::{Hash, Hasher},
        sync::Mutex,
        time::{Duration, Instant},
    };
    use tauri::{AppHandle, Manager};

    const MANY: usize = 60;
    const WAITS: Duration = Duration::from_secs(300);
    const READ_LIMIT: Duration = Duration::from_millis(1500);

    #[derive(Deserialize, Clone)]
    #[serde(tag = "type", rename_all = "lowercase")]
    pub enum Act {
        Click { x: f64, y: f64 },
        Type { text: String },
        Key { key: String },
    }

    #[derive(Serialize, Debug, PartialEq)]
    pub struct Risk {
        pub kind: Kind,
        pub label: String,
        pub about: String,
        pub seen: String,
    }

    #[derive(Clone)]
    struct Plan {
        intent: Intent,
        app: String,
        window_key: u64,
        window_title: String,
        control_key: u64,
        label: String,
        center: (f64, f64),
        risk: Option<Kind>,
        asked: Option<Asked>,
        since: Instant,
    }

    struct Shown {
        id: u64,
        since: Instant,
        app: String,
        window_key: u64,
        window_title: String,
        view: View,
        area: Rect,
        items: Vec<usize>,
        visible: Vec<usize>,
    }

    #[derive(Default)]
    struct Memory {
        epoch: u64,
        next: u64,
        plan: Option<(u64, Plan)>,
        numbers: Option<Shown>,
    }

    static MEMORY: Mutex<Option<Memory>> = Mutex::new(None);

    fn memory<T>(epoch: u64, work: impl FnOnce(&mut Memory) -> T) -> T {
        let mut slot = MEMORY.lock().unwrap_or_else(|e| e.into_inner());
        let mem = slot.get_or_insert_default();
        if mem.epoch != epoch {
            *mem = Memory {
                epoch,
                next: mem.next,
                ..Memory::default()
            };
        }
        work(mem)
    }

    fn center_of(r: Rect) -> (f64, f64) {
        (r.x + r.w / 2.0, r.y + r.h / 2.0)
    }

    fn keep(epoch: u64, plan: Plan) -> Json {
        let asks = match plan.intent {
            Intent::Click { .. } | Intent::Check { .. } | Intent::Tab { .. } | Intent::Nth => {
                Some("click")
            }
            Intent::Type { .. } => Some("type"),
            _ => None,
        };
        let told = json!({
            "label": plan.label,
            "asks": asks,
            "risk": plan.risk,
            "x": plan.center.0,
            "y": plan.center.1,
            "app": plan.app,
            "window": plan.window_title,
        });
        let id = memory(epoch, |m| {
            m.next += 1;
            m.plan = Some((m.next, plan));
            m.next
        });
        let mut map = told;
        map["id"] = id.into();
        map
    }

    fn build_plan(app_name: String, view: &View, intent: Intent, target: usize) -> Option<Plan> {
        let thing = view.things.get(target)?;
        let win = view.windows.get(thing.window)?;
        let label = thing
            .names
            .first()
            .cloned()
            .unwrap_or_else(|| win.title.clone());
        let risk = judge::risky(view, target);
        let asked = risk.and_then(|_| judge::asked(view, thing.window));
        Some(Plan {
            intent,
            app: app_name,
            window_key: win.key,
            window_title: win.title.clone(),
            control_key: thing.key,
            label,
            center: center_of(thing.rect),
            risk,
            asked,
            since: Instant::now(),
        })
    }

    pub fn plan(app: &AppHandle, intent: &Intent) -> Result<Json, String> {
        let backend = platform::backend();
        if !backend.supported() {
            return Ok(Json::Null);
        }
        let epoch = begin_unlocked(app)?;
        crate::computer::require_not_paused(app)?;
        backend.require_access()?;

        let effective = match intent {
            Intent::Open { app: name } => Intent::Click { name: name.clone() },
            Intent::Click { .. } | Intent::Check { .. } | Intent::Type { .. } | Intent::Tab { .. } => {
                intent.clone()
            }
            _ => return Ok(Json::Null),
        };

        let Some(read) = backend.read_front_window(READ_LIMIT, None)? else {
            return Ok(Json::Null);
        };
        let target = match judge::choose(&read.view, &effective) {
            None => return Ok(Json::Null),
            Some(Choice::Refuse(Refusal::Password)) => {
                return Ok(json!({
                    "refused": tr!(
                        "To pole hasła. Desk nic w nim nie wpisuje.",
                        "This is a password field. Desk types nothing into it."
                    )
                }));
            }
            Some(Choice::Do(idx)) => idx,
        };
        let Some(plan) = build_plan(read.app, &read.view, effective, target) else {
            return Ok(Json::Null);
        };
        app.state::<crate::lock::Lock>().still_unlocked(epoch)?;
        Ok(keep(epoch, plan))
    }

    fn bounds_of(view: &View, items: &[usize]) -> Option<Rect> {
        let mut iter = items.iter().map(|&i| view.things[i].rect);
        let first = iter.next()?;
        let (mut min_x, mut min_y) = (first.x, first.y);
        let (mut max_x, mut max_y) = (first.x + first.w, first.y + first.h);
        for r in iter {
            min_x = min_x.min(r.x);
            min_y = min_y.min(r.y);
            max_x = max_x.max(r.x + r.w);
            max_y = max_y.max(r.y + r.h);
        }
        Some(Rect {
            x: min_x,
            y: min_y,
            w: (max_x - min_x).max(1.0),
            h: (max_y - min_y).max(1.0),
        })
    }

    pub fn numbers(app: &AppHandle, shown: Option<(u64, u8)>) -> Result<Json, String> {
        let backend = platform::backend();
        if !backend.supported() {
            return Ok(Json::Null);
        }
        let epoch = begin_unlocked(app)?;
        crate::computer::require_not_paused(app)?;
        backend.require_access()?;

        let (mut shown, part) = match shown {
            None => {
                let Some(read) = backend.read_front_window(READ_LIMIT, None)? else {
                    return Ok(json!({ "none": true, "app": "" }));
                };
                let win_idx = judge::front_window(&read.view);
                let Some(win) = read.view.windows.get(win_idx) else {
                    return Ok(json!({ "none": true, "app": read.app }));
                };
                let items = judge::pressable(&read.view, win_idx);
                let Some(area) = bounds_of(&read.view, &items) else {
                    return Ok(json!({ "none": true, "app": read.app }));
                };
                let id = memory(epoch, |m| {
                    m.next += 1;
                    m.next
                });
                (
                    Shown {
                        id,
                        since: Instant::now(),
                        app: read.app,
                        window_key: win.key,
                        window_title: win.title.clone(),
                        view: read.view,
                        area,
                        items,
                        visible: Vec::new(),
                    },
                    None,
                )
            }
            Some((id, part)) => {
                let kept = memory(epoch, |m| {
                    m.numbers
                        .take_if(|s| s.id == id && s.since.elapsed() < WAITS)
                });
                let Some(shown) = kept else {
                    return Ok(Json::Null);
                };
                (shown, Some(part))
            }
        };

        let area = shown.area;
        let parts = part.is_none() && shown.items.len() > MANY;
        let labels: Vec<Json> = if parts {
            shown.visible.clear();
            (1..=6u8)
                .filter(|&n| {
                    shown
                        .items
                        .iter()
                        .any(|&i| judge::part_of(center_of(shown.view.things[i].rect), area) == n)
                })
                .map(|n| {
                    let (col, row) = (f64::from((n - 1) % 3), f64::from((n - 1) / 3));
                    json!({
                        "n": n,
                        "x": area.w * (col + 0.5) / 3.0,
                        "y": area.h * (row + 0.5) / 2.0,
                    })
                })
                .collect()
        } else {
            shown.visible = shown
                .items
                .iter()
                .copied()
                .filter(|&i| {
                    part.is_none_or(|p| {
                        judge::part_of(center_of(shown.view.things[i].rect), area) == p
                    })
                })
                .collect();
            shown
                .visible
                .iter()
                .enumerate()
                .map(|(idx, &i)| {
                    let r = shown.view.things[i].rect;
                    json!({
                        "n": idx + 1,
                        "x": (r.x - area.x).max(0.0),
                        "y": (r.y - area.y).max(0.0),
                    })
                })
                .collect()
        };

        app.state::<crate::lock::Lock>().still_unlocked(epoch)?;
        let told = json!({
            "id": shown.id,
            "app": shown.app,
            "area": { "x": area.x, "y": area.y, "width": area.w, "height": area.h },
            "parts": parts,
            "labels": labels,
        });
        memory(epoch, |m| m.numbers = Some(shown));
        Ok(told)
    }

    pub fn pick(app: &AppHandle, id: u64, n: usize) -> Result<Json, String> {
        let backend = platform::backend();
        if !backend.supported() {
            return Ok(Json::Null);
        }
        let epoch = begin_unlocked(app)?;
        let kept = memory(epoch, |m| {
            m.numbers.take_if(|s| {
                s.id == id && s.since.elapsed() < WAITS && n >= 1 && n <= s.visible.len()
            })
        });
        let Some(shown) = kept else {
            return Ok(Json::Null);
        };
        let target = shown.visible[n - 1];
        let Some(mut plan) = build_plan(shown.app, &shown.view, Intent::Nth, target) else {
            return Ok(Json::Null);
        };
        plan.window_key = shown.window_key;
        plan.window_title = shown.window_title;
        app.state::<crate::lock::Lock>().still_unlocked(epoch)?;
        Ok(keep(epoch, plan))
    }

    pub fn run(app: &AppHandle, id: u64, check: Check) -> Result<Json, String> {
        let backend = platform::backend();
        if !backend.supported() {
            return Err(crate::screen::UNSUPPORTED.into());
        }
        let epoch = begin_unlocked(app)?;
        let gone = || {
            json!({
                "state": "gone",
                "text": tr!(
                    "Ekran się zmienił. Nic nie wykonano.",
                    "The screen has changed. Nothing was done."
                )
            })
        };
        let Some((_, plan)) = memory(epoch, |m| {
            m.plan
                .take_if(|(own, p)| *own == id && p.since.elapsed() < WAITS)
        }) else {
            return Ok(gone());
        };

        check()?;
        let Some(read) = backend.read_front_window(READ_LIMIT, None)? else {
            return Ok(gone());
        };
        if read.app != plan.app {
            return Ok(gone());
        }
        let Some(win_idx) = read
            .view
            .windows
            .iter()
            .position(|w| w.key == plan.window_key)
        else {
            return Ok(gone());
        };

        let target_idx = read
            .view
            .things
            .iter()
            .position(|t| t.window == win_idx && t.key == plan.control_key)
            .or_else(|| {
                read.view.things.iter().position(|t| {
                    let c = center_of(t.rect);
                    t.window == win_idx
                        && t.names.first().map(String::as_str) == Some(plan.label.as_str())
                        && (c.0 - plan.center.0).abs() <= 24.0
                        && (c.1 - plan.center.1).abs() <= 24.0
                })
            });
        let Some(target_idx) = target_idx else {
            return Ok(gone());
        };
        let thing = &read.view.things[target_idx];
        if !thing.enabled {
            return Ok(gone());
        }

        if plan.risk.is_some() {
            let now_asked = judge::asked(&read.view, win_idx);
            match judge::still(plan.asked.as_ref(), now_asked.as_ref(), plan.since.elapsed()) {
                Still::Yes => {}
                Still::Late => {
                    let mut refreshed = plan.clone();
                    refreshed.asked = now_asked;
                    refreshed.since = Instant::now();
                    return Ok(json!({
                        "state": "ask",
                        "text": "",
                        "late": true,
                        "plan": keep(epoch, refreshed),
                    }));
                }
                Still::Changed | Still::Unread => {
                    let mut refreshed = plan.clone();
                    refreshed.asked = now_asked;
                    refreshed.since = Instant::now();
                    return Ok(json!({
                        "state": "ask",
                        "text": "",
                        "late": false,
                        "plan": keep(epoch, refreshed),
                    }));
                }
            }
        }

        let center = center_of(thing.rect);
        let key = thing.key;
        let window_id = plan.window_key as i64;
        match &plan.intent {
            Intent::Type { text, field } => {
                if thing.secure {
                    return Err(tr!(
                        "To pole hasła. Desk nic w nim nie wpisuje.",
                        "This is a password field. Desk types nothing into it."
                    )
                    .into());
                }
                if field.is_some() || read.view.focused != Some(target_idx) {
                    backend.click(
                        app,
                        Some(center.0),
                        Some(center.1),
                        Button::Left,
                        false,
                        Some(window_id),
                        check,
                    )?;
                }
                backend.type_text(text, check)?;
            }
            _ => {
                if !backend.invoke_control(app, key, center, check)? {
                    backend.click(
                        app,
                        Some(center.0),
                        Some(center.1),
                        Button::Left,
                        false,
                        Some(window_id),
                        check,
                    )?;
                }
            }
        }

        Ok(json!({
            "state": "done",
            "text": plan.label,
        }))
    }

    fn mark_window(view: &View, win_idx: usize) -> String {
        let Some(asked) = judge::asked(view, win_idx) else {
            return String::new();
        };
        let mut hasher = DefaultHasher::new();
        asked.hash(&mut hasher);
        format!("{:x}", hasher.finish())
    }

    fn window_texts(view: &View, win_idx: usize) -> Option<Vec<String>> {
        if !view.complete {
            return None;
        }
        let mut out = vec![view.windows.get(win_idx)?.title.clone()];
        for t in view.things.iter().filter(|t| t.window == win_idx) {
            if matches!(t.role.as_str(), "AXStaticText" | "AXHeading" | "AXImage") {
                out.extend(t.names.iter().cloned());
            }
        }
        Some(out)
    }

    pub fn risk(app: &AppHandle, act: &Act) -> Result<Option<Risk>, String> {
        let backend = platform::backend();
        if !backend.supported() {
            return Ok(None);
        }
        let epoch = begin_unlocked(app)?;
        backend.require_access()?;
        let Some(read) = backend.read_front_window(Duration::from_millis(900), None)? else {
            return Ok(None);
        };
        let win_idx = judge::front_window(&read.view);
        let around = window_texts(&read.view, win_idx);

        let found = match act {
            Act::Click { x, y } => {
                let mut hits: Vec<(f64, usize)> = read
                    .view
                    .things
                    .iter()
                    .enumerate()
                    .filter(|(_, t)| {
                        t.window == win_idx
                            && *x >= t.rect.x
                            && *x <= t.rect.x + t.rect.w
                            && *y >= t.rect.y
                            && *y <= t.rect.y + t.rect.h
                    })
                    .map(|(i, t)| (t.rect.w * t.rect.h, i))
                    .collect();
                hits.sort_by(|a, b| a.0.total_cmp(&b.0));
                let chain: Vec<Under> = hits
                    .into_iter()
                    .take(7)
                    .map(|(_, i)| {
                        let t = &read.view.things[i];
                        Under {
                            role: t.role.clone(),
                            names: t.names.clone(),
                            press: !judge::is_field(t),
                        }
                    })
                    .collect();
                judge::risk_under(&chain, around.as_deref()).map(|kind| {
                    let pressed = chain.iter().position(judge::takes_press).unwrap_or(0);
                    let label = chain
                        .iter()
                        .take(pressed + 1)
                        .flat_map(|u| u.names.iter())
                        .find(|n| judge::words_risk(n).is_some())
                        .or_else(|| chain.first().and_then(|u| u.names.first()))
                        .cloned()
                        .unwrap_or_default();
                    let about = if judge::words_risk(&label).is_some() {
                        String::new()
                    } else {
                        around
                            .iter()
                            .flatten()
                            .find(|text| judge::words_risk(text).is_some())
                            .map(|t| t.chars().take(120).collect())
                            .unwrap_or_default()
                    };
                    Risk {
                        kind,
                        label,
                        about,
                        seen: mark_window(&read.view, win_idx),
                    }
                })
            }
            Act::Key { key } => {
                let (_, mods) = keys::parse_combo(key)?;
                let focused = read.view.focused.and_then(|i| read.view.things.get(i)).map(|t| {
                    Focused {
                        field: judge::is_field(t),
                        press: !judge::is_field(t),
                        names: t.names.clone(),
                        default_button: None,
                        around: around.clone(),
                        plain_return: false,
                        web: t.web,
                    }
                });
                judge::risk_key(&keys::key_name(key), mods.cmd, mods.shift, focused.as_ref()).map(
                    |kind| Risk {
                        kind,
                        label: focused
                            .as_ref()
                            .and_then(|f| f.names.first())
                            .cloned()
                            .unwrap_or_default(),
                        about: String::new(),
                        seen: mark_window(&read.view, win_idx),
                    },
                )
            }
            Act::Type { text } => {
                let focused = read.view.focused.and_then(|i| read.view.things.get(i)).map(|t| {
                    Focused {
                        field: judge::is_field(t),
                        press: !judge::is_field(t),
                        names: t.names.clone(),
                        default_button: None,
                        around: around.clone(),
                        plain_return: false,
                        web: t.web,
                    }
                });
                judge::risk_text(text, focused.as_ref()).map(|kind| Risk {
                    kind,
                    label: focused
                        .as_ref()
                        .and_then(|f| f.names.first())
                        .cloned()
                        .unwrap_or_default(),
                    about: String::new(),
                    seen: mark_window(&read.view, win_idx),
                })
            }
        };

        app.state::<crate::lock::Lock>().still_unlocked(epoch)?;
        Ok(found)
    }
}
