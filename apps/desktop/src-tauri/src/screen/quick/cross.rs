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
