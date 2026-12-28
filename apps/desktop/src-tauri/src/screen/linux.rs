//! Linux screen backend:
//! - Reading windows & controls: AT-SPI2 (`atspi` + `zbus`) on both X11 and Wayland.
//! - Clicking & typing on X11: `x11rb` + `XTest` (pure Rust, Unicode keysyms).
//! - Clicking & typing on Wayland (GNOME, KDE): `xdg-desktop-portal` `RemoteDesktop`
//!   (`ashpd`) with persisted `restore_token` consent; unsupported operations return
//!   a clear single-sentence explanation and never pretend to have clicked.
use super::{
    Activity, Button, Element, Front, Permissions, Snapshot,
    frame::{self, Rect},
    input_target::still_there,
    keys,
    linux_logic::{
        AtspiRole, LinuxSession, RawAtspiNode, allowed_linux_pid, build_view, char_to_keysym,
        detect_session, focused, permissions_for_linux, select_stream_point,
        wayland_unsupported_reason, x11_keysym,
    },
    platform::{Check, ScreenPlatform, WindowRead},
    programs,
};
use ashpd::desktop::{
    PersistMode, Session as PortalSession,
    remote_desktop::{DeviceType, KeyState, RemoteDesktop, SelectDevicesOptions},
    screencast::{Screencast, SelectSourcesOptions, SourceType},
};
use atspi::{
    AccessibilityConnection, CoordType, Interface, Role, State,
    proxy::{
        accessible::{AccessibleProxy, ObjectRefExt},
        action::ActionProxy,
        bus::StatusProxy,
        component::ComponentProxy,
        text::TextProxy,
    },
};
use std::{
    collections::{HashMap, VecDeque},
    future::Future,
    hash::{DefaultHasher, Hash, Hasher},
    os::unix::fs::OpenOptionsExt,
    path::PathBuf,
    sync::{Mutex, OnceLock},
    thread::sleep,
    time::{Duration, Instant},
};
use tauri::AppHandle;
use x11rb::{
    CURRENT_TIME,
    connection::Connection as X11Conn,
    protocol::{
        xproto::{
            self, AtomEnum, ConnectionExt as _, KeyButMask, MapState,
            BUTTON_PRESS_EVENT, BUTTON_RELEASE_EVENT, KEY_PRESS_EVENT, KEY_RELEASE_EVENT,
            MOTION_NOTIFY_EVENT,
        },
        screensaver::ConnectionExt as _,
        xtest::{self, ConnectionExt as _},
    },
    rust_connection::RustConnection,
};

pub(crate) struct LinuxPlatform;
pub(crate) static LINUX: LinuxPlatform = LinuxPlatform;

const MAX_NODES: usize = 4000;
const MAX_AX_ELEMENTS: usize = 150;
const MAX_TYPED: usize = 2000;
const STEPS: u32 = 12;
const STEP: Duration = Duration::from_millis(14);
const ARRIVED: Duration = Duration::from_millis(40);
const HELD: Duration = Duration::from_millis(30);
const BETWEEN_CLICKS: Duration = Duration::from_millis(60);
const MOVES_ON: Duration = Duration::from_millis(150);
/// For one program among all, and for one control among those of a window.
const ONE_PROGRAM: Duration = Duration::from_millis(400);
const ONE_CONTROL: Duration = Duration::from_millis(300);
const FIND: Duration = Duration::from_millis(1500);
const FOCUS_LIMIT: Duration = Duration::from_millis(1500);
const PRESS_LIMIT: Duration = Duration::from_millis(2000);
const STATUS_LIMIT: Duration = Duration::from_millis(1500);
const NOT_TOLD: f64 = 1e9;
/// The person answers a question of the portal.
const PORTAL_LIMIT: Duration = Duration::from_secs(90);

// Linux evdev mouse button codes expected by RemoteDesktop.NotifyPointerButton.
const BTN_LEFT: i32 = 0x110;
const BTN_RIGHT: i32 = 0x111;

// X11 modifier keysyms.
const XK_SHIFT_L: u32 = 0xFFE1;
const XK_CONTROL_L: u32 = 0xFFE3;
const XK_ALT_L: u32 = 0xFFE9;

fn taken() -> String {
    tr!(
        "Mysz się poruszyła, więc nic nie kliknięto.",
        "The mouse moved, so nothing was clicked."
    )
    .into()
}

fn runtime() -> &'static tokio::runtime::Runtime {
    static RT: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
    RT.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("linux screen tokio runtime")
    })
}

/// Asks other programs over D-Bus, which has no limit of its own: a program that hangs would hold Desk's hand for ever.
/// None: no answer in time. The work runs on its own runtime, so this may be called from any thread, also of Tauri's.
fn within<T: Send + 'static>(limit: Duration, work: impl Future<Output = T> + Send + 'static) -> Option<T> {
    let (tx, rx) = std::sync::mpsc::channel();
    let job = runtime().spawn(async move {
        let _ = tx.send(work.await);
    });
    let answer = rx.recv_timeout(limit).ok();
    if answer.is_none() {
        job.abort();
    }
    answer
}

fn no_answer() -> String {
    tr!("Program nie odpowiada. Nic nie wykonano.", "The program does not respond. Nothing was done.").into()
}

fn current_session() -> LinuxSession {
    detect_session(
        std::env::var("WAYLAND_DISPLAY").ok().as_deref(),
        std::env::var("XDG_SESSION_TYPE").ok().as_deref(),
        std::env::var("XDG_CURRENT_DESKTOP").ok().as_deref(),
        std::env::var("DISPLAY").ok().as_deref(),
    )
}

fn token_path() -> PathBuf {
    crate::env::support_dir().join("screen-portal-token")
}

fn load_portal_token() -> Option<String> {
    let raw = std::fs::read_to_string(token_path()).ok()?;
    let trimmed = raw.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

fn save_portal_token(token: &str) {
    let path = token_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    // Whoever has it may control the computer without a question, so it is never readable by others, not even for a moment.
    let _ = std::fs::remove_file(&path);
    let file = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&path);
    let _ = file.and_then(|mut file| std::io::Write::write_all(&mut file, token.as_bytes()));
}

fn process_name(pid: u32) -> String {
    std::fs::read_to_string(format!("/proc/{pid}/comm"))
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

fn map_role(role: Role) -> AtspiRole {
    match role {
        Role::Button => AtspiRole::Button,
        Role::ToggleButton => AtspiRole::ToggleButton,
        Role::Link => AtspiRole::Link,
        Role::MenuItem => AtspiRole::MenuItem,
        Role::CheckMenuItem => AtspiRole::CheckMenuItem,
        Role::RadioMenuItem => AtspiRole::RadioMenuItem,
        Role::CheckBox => AtspiRole::CheckBox,
        Role::RadioButton => AtspiRole::RadioButton,
        Role::PageTab => AtspiRole::PageTab,
        Role::PageTabList => AtspiRole::PageTabList,
        Role::Entry => AtspiRole::Entry,
        Role::PasswordText => AtspiRole::PasswordText,
        Role::SpinButton => AtspiRole::SpinButton,
        Role::Text => AtspiRole::Text,
        Role::DocumentWeb => AtspiRole::DocumentWeb,
        Role::DocumentText => AtspiRole::DocumentText,
        Role::ComboBox => AtspiRole::ComboBox,
        Role::Label => AtspiRole::Label,
        Role::Static => AtspiRole::Static,
        Role::Heading => AtspiRole::Heading,
        Role::Image => AtspiRole::Image,
        Role::Icon => AtspiRole::Icon,
        Role::Slider => AtspiRole::Slider,
        Role::ListItem => AtspiRole::ListItem,
        Role::TableRow => AtspiRole::TableRow,
        Role::TreeItem => AtspiRole::TreeItem,
        _ => AtspiRole::Other,
    }
}

fn node_key(bus: &str, path: &str) -> u64 {
    let mut h = DefaultHasher::new();
    bus.hash(&mut h);
    path.hash(&mut h);
    h.finish()
}

/// Maps the most recently read AT-SPI node keys back to `(bus_name, object_path)`
/// so `invoke_control` can call `org.a11y.atspi.Action.DoAction(0)` directly.
static LAST_NODES: OnceLock<Mutex<HashMap<u64, (String, String)>>> = OnceLock::new();

fn node_cache() -> &'static Mutex<HashMap<u64, (String, String)>> {
    LAST_NODES.get_or_init(|| Mutex::new(HashMap::new()))
}

async fn atspi_is_enabled() -> bool {
    let Ok(session) = zbus::Connection::session().await else {
        return false;
    };
    let Ok(status) = StatusProxy::new(&session).await else {
        return false;
    };
    if status.is_enabled().await.unwrap_or(false) {
        return true;
    }
    AccessibilityConnection::new().await.is_ok()
}

async fn portal_is_available() -> bool {
    let Ok(rd) = RemoteDesktop::new().await else {
        return false;
    };
    rd.available_device_types()
        .await
        .map(|d| d.contains(DeviceType::Pointer) && d.contains(DeviceType::Keyboard))
        .unwrap_or(false)
}

async fn bus_pid(conn: &zbus::Connection, bus_name: &str) -> Option<u32> {
    let dbus = zbus::fdo::DBusProxy::new(conn).await.ok()?;
    let name = zbus::names::BusName::try_from(bus_name).ok()?;
    dbus.get_connection_unix_process_id(name).await.ok()
}

struct ActiveAtspiWindow {
    app_name: String,
    window_title: String,
    window_key: u64,
    modal: bool,
    bus: String,
    path: String,
    pid: u32,
}

/// The window with the mark "active" of one program.
async fn active_window_of(conn: &zbus::Connection, app_ref: &atspi::ObjectRefOwned, pid: u32) -> Option<ActiveAtspiWindow> {
    let bus = app_ref.name_as_str()?.to_owned();
    let app = app_ref.as_accessible_proxy(conn).await.ok()?;
    let app_name = app.name().await.ok().filter(|s| !s.trim().is_empty()).unwrap_or_else(|| process_name(pid));
    for win_ref in app.get_children().await.ok()? {
        if win_ref.is_null() {
            continue;
        }
        let Ok(win) = win_ref.as_accessible_proxy(conn).await else {
            continue;
        };
        let Ok(states) = win.get_state().await else {
            continue;
        };
        if !states.contains(State::Active) {
            continue;
        }
        let bus = win_ref.name_as_str().unwrap_or(&bus).to_string();
        let path = win_ref.path_as_str().to_string();
        return Some(ActiveAtspiWindow {
            app_name,
            window_title: win.name().await.unwrap_or_default(),
            window_key: node_key(&bus, &path),
            modal: states.contains(State::Modal),
            bus,
            path,
            pid,
        });
    }
    None
}

/// `front`: the process with the active window as X11 tells it; nobody else's window will do then.
async fn find_active_atspi_window(
    a11y: &AccessibilityConnection,
    front: Option<u32>,
) -> Result<Option<ActiveAtspiWindow>, String> {
    let conn = a11y.connection();
    let root = a11y
        .root_accessible_on_registry()
        .await
        .map_err(|e| format!("AT-SPI registry unavailable: {e}"))?;
    let apps = root
        .get_children()
        .await
        .map_err(|e| format!("AT-SPI get_children failed: {e}"))?;
    let self_pid = std::process::id();
    for app_ref in apps {
        let Some(bus) = app_ref.name_as_str().filter(|_| !app_ref.is_null()) else {
            continue;
        };
        // A window whose process nobody knows belongs to nobody that Desk may touch.
        let Some(pid) = bus_pid(conn, bus).await.filter(|pid| *pid != 0 && *pid != self_pid) else {
            continue;
        };
        if front.is_some_and(|front| front != pid) {
            continue;
        }
        if let Ok(Some(window)) = tokio::time::timeout(ONE_PROGRAM, active_window_of(conn, &app_ref, pid)).await {
            return Ok(Some(window));
        }
    }
    Ok(None)
}

async fn accessible<'a>(conn: &'a zbus::Connection, bus: &str, path: &str) -> zbus::Result<AccessibleProxy<'a>> {
    AccessibleProxy::builder(conn)
        .destination(bus.to_string())?
        .path(path.to_string())?
        .cache_properties(zbus::proxy::CacheProperties::No)
        .build()
        .await
}

async fn extents(conn: &zbus::Connection, bus: &str, path: &str) -> zbus::Result<(i32, i32, i32, i32)> {
    ComponentProxy::builder(conn)
        .destination(bus.to_string())?
        .path(path.to_string())?
        .cache_properties(zbus::proxy::CacheProperties::No)
        .build()
        .await?
        .get_extents(CoordType::Screen)
        .await
}

/// What stands in a field, only to compare it later.
async fn field_text(conn: &zbus::Connection, bus: &str, path: &str) -> zbus::Result<String> {
    const MOST: i32 = 4096;
    let field = TextProxy::builder(conn)
        .destination(bus.to_string())?
        .path(path.to_string())?
        .cache_properties(zbus::proxy::CacheProperties::No)
        .build()
        .await?;
    let count = field.character_count().await?;
    let text = if count > 0 { field.get_text(0, count.min(MOST)).await? } else { String::new() };
    // Of a longer text at least the length has to be the same.
    Ok(if count > MOST { format!("{text}\0{count}") } else { text })
}

/// One control and what lies in it. None when it did not say what it is: then the window was not read to the end.
async fn read_node(conn: &zbus::Connection, bus: &str, path: &str, parent: Option<usize>) -> Option<(RawAtspiNode, Vec<(String, String)>)> {
    let proxy = accessible(conn, bus, path).await.ok()?;
    let (role, states, interfaces, name, description, help) = tokio::join!(
        proxy.get_role(),
        proxy.get_state(),
        proxy.get_interfaces(),
        proxy.name(),
        proxy.description(),
        proxy.help_text(),
    );
    let (role, states) = (map_role(role.ok()?), states.ok()?);
    let interfaces = interfaces.unwrap_or_default();
    let password = role == AtspiRole::PasswordText;
    let showing = states.contains(State::Showing);
    let (x, y, w, h) = if showing && interfaces.contains(Interface::Component) {
        extents(conn, bus, path).await.unwrap_or_default()
    } else {
        (0, 0, 0, 0)
    };
    // Never inspect text content of password fields.
    let holds_text = matches!(role, AtspiRole::Entry | AtspiRole::Text | AtspiRole::SpinButton);
    let text_value = if !password && showing && holds_text && interfaces.contains(Interface::Text) {
        field_text(conn, bus, path).await.ok()
    } else {
        None
    };
    // Pages of tabs and menus that are not on the screen are left out with all that is in them.
    let children = if password || !showing {
        Vec::new()
    } else {
        proxy
            .get_children()
            .await
            .ok()?
            .iter()
            .filter(|child| !child.is_null())
            .filter_map(|child| Some((child.name_as_str()?.to_string(), child.path_as_str().to_string())))
            .collect()
    };
    let node = RawAtspiNode {
        key: node_key(bus, path),
        role,
        name: name.unwrap_or_default(),
        description: description.unwrap_or_default(),
        help: help.unwrap_or_default(),
        rect: Rect { x: f64::from(x), y: f64::from(y), w: f64::from(w), h: f64::from(h) },
        enabled: states.contains(State::Enabled) && states.contains(State::Sensitive),
        showing,
        focused: states.contains(State::Focused),
        checked: states.contains(State::Checked),
        selected: states.contains(State::Selected),
        indeterminate: states.contains(State::Indeterminate),
        password,
        parent,
        text_value,
    };
    Some((node, children))
}

async fn read_atspi_window_nodes(
    a11y: &AccessibilityConnection,
    win: &ActiveAtspiWindow,
    limit: Duration,
) -> (Vec<RawAtspiNode>, bool, HashMap<u64, (String, String)>) {
    let conn = a11y.connection();
    let until = Instant::now() + limit;
    let stopped = super::guard::stops_from_now();
    let mut raw = Vec::new();
    let mut places = HashMap::new();
    let mut queue: VecDeque<(String, String, Option<usize>)> = VecDeque::new();
    queue.push_back((win.bus.clone(), win.path.clone(), None));
    let mut complete = true;
    while let Some((bus, path, parent)) = queue.pop_front() {
        let left = until.saturating_duration_since(Instant::now());
        if raw.len() >= MAX_NODES || left.is_zero() || stopped() {
            complete = false;
            break;
        }
        let Ok(Some((node, children))) = tokio::time::timeout(left.min(ONE_CONTROL), read_node(conn, &bus, &path, parent)).await else {
            complete = false;
            continue;
        };
        let index = raw.len();
        queue.extend(children.into_iter().map(|(bus, path)| (bus, path, Some(index))));
        places.insert(node.key, (bus, path));
        raw.push(node);
    }
    (raw, complete, places)
}

/// Where a control lives: its bus name and path.
type Place = (String, String);

/// What has the keyboard in the window in front. `known`: where it was a moment ago, so that the window need not be read
/// again for every few letters.
fn focus(front: Option<u32>, known: &mut Option<Place>) -> keys::Focus {
    let was = known.take();
    let found = within(FOCUS_LIMIT + FIND, async move {
        let a11y = AccessibilityConnection::new().await.ok()?;
        if let Some((bus, path)) = was
            && let Ok(proxy) = accessible(a11y.connection(), &bus, &path).await
            && let (Ok(role), Ok(states)) = tokio::join!(proxy.get_role(), proxy.get_state())
            && states.contains(State::Focused)
        {
            let focus = if map_role(role) == AtspiRole::PasswordText { keys::Focus::Secret } else { keys::Focus::Field };
            return Some((focus, Some((bus, path))));
        }
        let win = find_active_atspi_window(&a11y, front).await.ok()??;
        let (raw, complete, mut places) = read_atspi_window_nodes(&a11y, &win, FOCUS_LIMIT).await;
        let (focus, at) = focused(&raw, complete);
        Some((focus, at.and_then(|key| places.remove(&key))))
    });
    let (focus, place) = found.flatten().unwrap_or((keys::Focus::Unknown, None));
    *known = place;
    focus
}

/// Names of the first action that mean a press, as GTK, Qt, Firefox and Chromium give them.
const PRESSES: &[&str] = &["click", "press", "activate", "jump", "toggle", "check", "uncheck", "select", "open", "dodefault", "do default"];

async fn atspi_invoke(key: u64) -> Result<bool, String> {
    let known = node_cache().lock().unwrap_or_else(|e| e.into_inner()).get(&key).cloned();
    let Some((bus, path)) = known else {
        return Ok(false);
    };
    let Ok(a11y) = AccessibilityConnection::new().await else {
        return Ok(false);
    };
    let conn = a11y.connection();
    let Ok(control) = accessible(conn, &bus, &path).await else {
        return Ok(false);
    };
    let (role, states, interfaces) = tokio::join!(control.get_role(), control.get_state(), control.get_interfaces());
    let (Ok(role), Ok(states), Ok(interfaces)) = (role, states, interfaces) else {
        return Ok(false);
    };
    if role == Role::PasswordText {
        return keys::refuse_unless_field(keys::Focus::Secret).map(|()| false);
    }
    if !states.contains(State::Enabled) || !states.contains(State::Showing) || !interfaces.contains(Interface::Action) {
        return Ok(false);
    }
    let action = async {
        ActionProxy::builder(conn)
            .destination(bus)?
            .path(path)?
            .cache_properties(zbus::proxy::CacheProperties::No)
            .build()
            .await
    };
    let Ok(action) = action.await else {
        return Ok(false);
    };
    // The first action of some controls only shows a menu or moves the keyboard there.
    let name = action.get_name(0).await.unwrap_or_default().to_lowercase();
    if !PRESSES.contains(&name.as_str()) {
        return Ok(false);
    }
    // An error may come after the press, so only a plain "no" lets a real click follow.
    Ok(action.do_action(0).await.unwrap_or(true))
}

/// The screen is locked by the system: what is typed would go to the field for the password. False when nobody tells.
async fn session_locked() -> bool {
    async fn asked(conn: &zbus::Connection, name: &str, path: &str) -> Option<bool> {
        let message = conn.call_method(Some(name), path, Some(name), "GetActive", &()).await.ok()?;
        message.body().deserialize::<bool>().ok()
    }
    if let Ok(session) = zbus::Connection::session().await
        && let Ok(bus) = zbus::fdo::DBusProxy::new(&session).await
    {
        for (name, path) in [
            ("org.freedesktop.ScreenSaver", "/org/freedesktop/ScreenSaver"),
            ("org.gnome.ScreenSaver", "/org/gnome/ScreenSaver"),
            ("org.cinnamon.ScreenSaver", "/org/cinnamon/ScreenSaver"),
            ("org.mate.ScreenSaver", "/org/mate/ScreenSaver"),
            ("org.xfce.ScreenSaver", "/org/xfce/ScreenSaver"),
        ] {
            // Asking a service that does not run would start it.
            let Ok(own) = zbus::names::BusName::try_from(name) else { continue };
            if bus.name_has_owner(own).await.unwrap_or(false) && asked(&session, name, path).await == Some(true) {
                return true;
            }
        }
    }
    let hint = async {
        let system = zbus::Connection::system().await?;
        zbus::Proxy::new(&system, "org.freedesktop.login1", "/org/freedesktop/login1/session/auto", "org.freedesktop.login1.Session")
            .await?
            .get_property::<bool>("LockedHint")
            .await
    };
    hint.await.unwrap_or(false)
}

fn require_unlocked_screen() -> Result<(), String> {
    if within(STATUS_LIMIT, session_locked()).unwrap_or(false) {
        return Err(tr!("Ekran jest zablokowany. Desk nic nie wykonał.", "The screen is locked. Desk did nothing.").into());
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// X11 backend (`x11rb` + `XTest`)
// ---------------------------------------------------------------------------

mod x11 {
    use super::*;

    fn connect() -> Result<(RustConnection, xproto::Window, Rect), String> {
        let (conn, screen_num) = x11rb::connect(None)
            .map_err(|e| format!("Nie udało się połączyć z serwerem X11: {e}"))?;
        let screen = &conn.setup().roots[screen_num];
        let area = Rect {
            x: 0.0,
            y: 0.0,
            w: f64::from(screen.width_in_pixels),
            h: f64::from(screen.height_in_pixels),
        };
        let root = screen.root;
        Ok((conn, root, area))
    }

    pub(super) fn xtest_available() -> bool {
        let Ok((conn, _, _)) = connect() else {
            return false;
        };
        xtest::get_version(&conn, 2, 2)
            .and_then(|c| c.reply().map_err(|_| x11rb::errors::ConnectionError::UnknownError))
            .is_ok()
    }

    fn intern(conn: &RustConnection, name: &[u8]) -> Result<xproto::Atom, String> {
        Ok(conn
            .intern_atom(false, name)
            .map_err(|e| e.to_string())?
            .reply()
            .map_err(|e| e.to_string())?
            .atom)
    }

    fn prop_u32(
        conn: &RustConnection,
        win: xproto::Window,
        prop: xproto::Atom,
    ) -> Option<u32> {
        let reply = conn
            .get_property(false, win, prop, AtomEnum::ANY, 0, 1)
            .ok()?
            .reply()
            .ok()?;
        reply.value32()?.next()
    }

    fn prop_u32_list(
        conn: &RustConnection,
        win: xproto::Window,
        prop: xproto::Atom,
    ) -> Vec<u32> {
        conn.get_property(false, win, prop, AtomEnum::WINDOW, 0, 4096)
            .ok()
            .and_then(|c| c.reply().ok())
            .and_then(|r| r.value32().map(|it| it.collect()))
            .unwrap_or_default()
    }

    fn window_title(conn: &RustConnection, win: xproto::Window) -> String {
        if let Ok(net_name) = intern(conn, b"_NET_WM_NAME")
            && let Ok(utf8) = intern(conn, b"UTF8_STRING")
            && let Ok(c) = conn.get_property(false, win, net_name, utf8, 0, 1024)
            && let Ok(r) = c.reply()
            && !r.value.is_empty()
        {
            return String::from_utf8_lossy(&r.value).into_owned();
        }
        conn.get_property(false, win, AtomEnum::WM_NAME, AtomEnum::STRING, 0, 1024)
            .ok()
            .and_then(|c| c.reply().ok())
            .map(|r| String::from_utf8_lossy(&r.value).into_owned())
            .unwrap_or_default()
    }

    fn window_pid(conn: &RustConnection, win: xproto::Window) -> u32 {
        intern(conn, b"_NET_WM_PID")
            .ok()
            .and_then(|atom| prop_u32(conn, win, atom))
            .unwrap_or(0)
    }

    pub(super) fn front_window_raw() -> Result<(xproto::Window, u32, String), String> {
        let (conn, root, _) = connect()?;
        let active_atom = intern(&conn, b"_NET_ACTIVE_WINDOW")?;
        let win = prop_u32(&conn, root, active_atom).unwrap_or(0);
        if win == 0 {
            return Err(tr!(
                "Nie można ustalić aktywnego okna X11. Nic nie wykonano.",
                "Cannot determine the active X11 window. Nothing was done."
            )
            .into());
        }
        let pid = window_pid(&conn, win);
        let title = window_title(&conn, win);
        Ok((win, pid, title))
    }

    /// The process of a window that Desk may touch.
    fn may_touch(pid: u32) -> Result<u32, String> {
        let pid = allowed_linux_pid(std::process::id(), pid)?;
        programs::may_touch(&process_name(pid))?;
        Ok(pid)
    }

    pub(super) fn front() -> Result<Front, String> {
        let (win, pid, title) = front_window_raw()?;
        let pid = may_touch(pid)?;
        Ok(Front {
            app: process_name(pid),
            window: title,
            id: Some(i64::from(win)),
        })
    }

    pub(super) fn desk_is_frontmost() -> bool {
        front_window_raw()
            .map(|(_, pid, _)| pid == std::process::id())
            .unwrap_or(false)
    }

    /// The process, the number and the title of the window that gets a click at this point. The server itself says what
    /// lies there: the list of windows leaves out menus, notifications and other things that stand above them.
    pub(super) fn receiver_at(at: (f64, f64)) -> Result<(i32, i64, String), String> {
        let unknown = || -> String {
            tr!(
                "Nie można ustalić okna docelowego. Nic nie wykonano.",
                "Cannot determine the target window. Nothing was done."
            )
            .into()
        };
        let (conn, root, _) = connect()?;
        let (x, y) = (at.0.round() as i16, at.1.round() as i16);
        // From the frame of the window manager down to the smallest part.
        let mut inside: Vec<xproto::Window> = Vec::new();
        while inside.len() < 16 {
            let outer = inside.last().copied().unwrap_or(root);
            let found = conn.translate_coordinates(root, outer, x, y).map_err(|e| e.to_string())?.reply().map_err(|_| unknown())?;
            if found.child == x11rb::NONE {
                break;
            }
            inside.push(found.child);
        }
        let stacking = intern(&conn, b"_NET_CLIENT_LIST_STACKING")?;
        let managed = prop_u32_list(&conn, root, stacking);
        if let Some(&win) = inside.iter().find(|win| managed.contains(win)) {
            let pid = may_touch(window_pid(&conn, win))?;
            return Ok((pid as i32, i64::from(win), window_title(&conn, win)));
        }
        // An open menu of the application in front is its own; anything else without a window is nobody's.
        let &popup = inside.first().ok_or_else(unknown)?;
        let owner = inside.iter().map(|&win| window_pid(&conn, win)).find(|&pid| pid != 0).ok_or_else(unknown)?;
        let (_, front, _) = front_window_raw()?;
        if owner != front {
            return Err(unknown());
        }
        Ok((may_touch(owner)? as i32, i64::from(popup), window_title(&conn, popup)))
    }

    pub(super) fn window_at(x: f64, y: f64) -> Result<Front, String> {
        let (_, _, area) = connect()?;
        let at = frame::on_desktop(x, y, &[area])?;
        let (pid, id, title) = receiver_at(at)?;
        Ok(Front {
            app: process_name(pid as u32),
            window: title,
            id: Some(id),
        })
    }

    pub(super) fn cursor_pos() -> Result<(f64, f64, bool), String> {
        let (conn, root, _) = connect()?;
        let reply = conn
            .query_pointer(root)
            .map_err(|e| e.to_string())?
            .reply()
            .map_err(|e| e.to_string())?;
        let held = reply.mask.contains(KeyButMask::BUTTON1)
            || reply.mask.contains(KeyButMask::BUTTON2)
            || reply.mask.contains(KeyButMask::BUTTON3);
        Ok((f64::from(reply.root_x), f64::from(reply.root_y), held))
    }

    /// Since the last input of anyone; what Desk sends counts too. None when the server does not tell.
    pub(super) fn idle_ms() -> Option<u32> {
        let (conn, root, _) = connect().ok()?;
        Some(conn.screensaver_query_info(root).ok()?.reply().ok()?.ms_since_user_input)
    }

    fn warp(conn: &RustConnection, root: xproto::Window, to: (f64, f64)) -> Result<(), String> {
        conn.xtest_fake_input(
            MOTION_NOTIFY_EVENT,
            0,
            CURRENT_TIME,
            root,
            to.0.round() as i16,
            to.1.round() as i16,
            0,
        )
        .map_err(|e| e.to_string())?;
        conn.flush().map_err(|e| e.to_string())
    }

    fn glide(to: (f64, f64), check: Check) -> Result<(), String> {
        let (conn, root, area) = connect()?;
        let (cx, cy, _) = cursor_pos()?;
        let mut placed = (cx, cy);
        for step in frame::path(placed, to, STEPS, &[area]) {
            check()?;
            let (nx, ny, _) = cursor_pos()?;
            if frame::moved_away(placed, (nx, ny)) {
                return Err(taken());
            }
            warp(&conn, root, step)?;
            placed = step;
            sleep(STEP);
        }
        sleep(ARRIVED);
        Ok(())
    }

    pub(super) fn move_to(x: f64, y: f64, check: Check) -> Result<(), String> {
        let (_, _, area) = connect()?;
        let to = frame::on_desktop(x, y, &[area])?;
        glide(to, check)
    }

    pub(super) fn click(
        x: Option<f64>,
        y: Option<f64>,
        button: Button,
        double: bool,
        agreed: Option<i64>,
        check: Check,
    ) -> Result<(), String> {
        require_unlocked_screen()?;
        let (conn, root, area) = connect()?;
        let at = match (x, y) {
            (Some(x), Some(y)) => frame::on_desktop(x, y, &[area])?,
            (None, None) => {
                let (cx, cy, _) = cursor_pos()?;
                (cx, cy)
            }
            _ => return Err("Specify both x and y, or neither".into()),
        };
        let meant_full = receiver_at(at)?;
        let meant = (meant_full.0, meant_full.1);
        glide(at, check)?;
        let btn = match button {
            Button::Left => 1u8,
            Button::Right => 3u8,
        };
        for _ in 0..if double { 2 } else { 1 } {
            check()?;
            let (nx, ny, _) = cursor_pos()?;
            if frame::moved_away(at, (nx, ny)) {
                return Err(taken());
            }
            let now = receiver_at(at)?;
            still_there(meant, agreed, (now.0, now.1))?;
            conn.xtest_fake_input(BUTTON_PRESS_EVENT, btn, CURRENT_TIME, root, 0, 0, 0)
                .map_err(|e| e.to_string())?;
            conn.flush().map_err(|e| e.to_string())?;
            sleep(HELD);
            conn.xtest_fake_input(BUTTON_RELEASE_EVENT, btn, CURRENT_TIME, root, 0, 0, 0)
                .map_err(|e| e.to_string())?;
            conn.flush().map_err(|e| e.to_string())?;
            sleep(BETWEEN_CLICKS);
        }
        Ok(())
    }

    /// For the programs to notice another meaning of a key.
    const REMAPPED: Duration = Duration::from_millis(12);

    fn find_keycode(
        min_kc: u8,
        per_kc: usize,
        keysyms: &[u32],
        target: u32,
    ) -> Option<(u8, bool)> {
        if per_kc == 0 {
            return None;
        }
        for (i, chunk) in keysyms.chunks(per_kc).enumerate() {
            let kc = min_kc.saturating_add(i as u8);
            if chunk.first().copied() == Some(target) {
                return Some((kc, false));
            }
            if chunk.get(1).copied() == Some(target) {
                return Some((kc, true));
            }
        }
        None
    }

    fn find_unused_keycode(min_kc: u8, per_kc: usize, keysyms: &[u32]) -> Option<u8> {
        if per_kc == 0 {
            return None;
        }
        for (i, chunk) in keysyms.chunks(per_kc).enumerate().rev() {
            if chunk.iter().all(|&s| s == 0) {
                return Some(min_kc.saturating_add(i as u8));
            }
        }
        None
    }

    fn send_keysym(conn: &RustConnection, root: xproto::Window, keysym: u32) -> Result<(), String> {
        let min_kc = conn.setup().min_keycode;
        let max_kc = conn.setup().max_keycode;
        let count = max_kc.saturating_sub(min_kc).saturating_add(1);
        let map = conn
            .get_keyboard_mapping(min_kc, count)
            .map_err(|e| e.to_string())?
            .reply()
            .map_err(|e| e.to_string())?;
        let per = map.keysyms_per_keycode as usize;
        let shift_kc = find_keycode(min_kc, per, &map.keysyms, XK_SHIFT_L).map(|(kc, _)| kc);

        if let Some((kc, needs_shift)) = find_keycode(min_kc, per, &map.keysyms, keysym) {
            if needs_shift
                && let Some(sk) = shift_kc
            {
                conn.xtest_fake_input(KEY_PRESS_EVENT, sk, CURRENT_TIME, root, 0, 0, 0)
                    .map_err(|e| e.to_string())?;
            }
            conn.xtest_fake_input(KEY_PRESS_EVENT, kc, CURRENT_TIME, root, 0, 0, 0)
                .map_err(|e| e.to_string())?;
            conn.xtest_fake_input(KEY_RELEASE_EVENT, kc, CURRENT_TIME, root, 0, 0, 0)
                .map_err(|e| e.to_string())?;
            if needs_shift
                && let Some(sk) = shift_kc
            {
                conn.xtest_fake_input(KEY_RELEASE_EVENT, sk, CURRENT_TIME, root, 0, 0, 0)
                    .map_err(|e| e.to_string())?;
            }
            conn.flush().map_err(|e| e.to_string())?;
            return Ok(());
        }

        // Temporarily bind an unused keycode to this Unicode keysym (e.g. Polish diacritics).
        let Some(temp_kc) = find_unused_keycode(min_kc, per, &map.keysyms) else {
            return Err(tr!(
                "Nie udało się zmapować znaku Unicode na serwerze X11.",
                "Could not map the Unicode character on the X11 server."
            )
            .into());
        };
        let press = || -> Result<(), String> {
            conn.change_keyboard_mapping(1, temp_kc, 2, &[keysym, keysym]).map_err(|e| e.to_string())?;
            conn.flush().map_err(|e| e.to_string())?;
            sleep(REMAPPED);
            conn.xtest_fake_input(KEY_PRESS_EVENT, temp_kc, CURRENT_TIME, root, 0, 0, 0).map_err(|e| e.to_string())?;
            conn.xtest_fake_input(KEY_RELEASE_EVENT, temp_kc, CURRENT_TIME, root, 0, 0, 0).map_err(|e| e.to_string())?;
            conn.flush().map_err(|e| e.to_string())
        };
        let pressed = press();
        // The program looks the letter up when it gets the key, not when the key is sent.
        sleep(REMAPPED);
        let _ = conn.change_keyboard_mapping(1, temp_kc, 2, &[0, 0]);
        let _ = conn.flush();
        pressed
    }

    pub(super) fn type_text(text: &str, check: Check) -> Result<(), String> {
        if text.chars().count() > MAX_TYPED {
            return Err("Text is too long".into());
        }
        require_unlocked_screen()?;
        let (conn, root, _) = connect()?;
        let (win, pid, _) = front_window_raw()?;
        let pid = may_touch(pid)?;
        let mut place = None;
        for part in keys::parts(text) {
            // This may take a moment, so whether to go on and the window are looked at after it.
            keys::refuse_unless_field(focus(Some(pid), &mut place))?;
            check()?;
            let (now_win, now_pid, _) = front_window_raw()?;
            if now_win != win || now_pid != pid {
                return Err(tr!(
                    "Aktywne okno się zmieniło. Nic więcej nie wpisano.",
                    "The active window changed. Nothing more was typed."
                )
                .into());
            }
            for ch in part.chars() {
                send_keysym(&conn, root, char_to_keysym(ch))?;
            }
            if part.ends_with(['\t', '\n', '\r']) {
                sleep(MOVES_ON);
            }
        }
        Ok(())
    }

    pub(super) fn press_key(combo: &str, check: Check) -> Result<(), String> {
        let (code, mods) = keys::parse_combo(combo)?;
        let mods = keys::for_pc(mods);
        let name = keys::key_name(combo);
        keys::refuse_stop_key(&name)?;
        let sym = x11_keysym(&name).ok_or_else(|| format!("Unknown key: {name}"))?;
        require_unlocked_screen()?;
        let (conn, root, _) = connect()?;
        let (win, pid, _) = front_window_raw()?;
        let pid = may_touch(pid)?;
        check()?;
        let (now_win, now_pid, _) = front_window_raw()?;
        if now_win != win || now_pid != pid {
            return Err(tr!(
                "Aktywne okno się zmieniło. Nic nie wykonano.",
                "The active window changed. Nothing was done."
            )
            .into());
        }
        let writes_paste = mods.ctrl && name == "v";
        if keys::writes(code, mods) || writes_paste {
            keys::refuse_unless_field(focus(Some(pid), &mut None))?;
        }

        let min_kc = conn.setup().min_keycode;
        let max_kc = conn.setup().max_keycode;
        let count = max_kc.saturating_sub(min_kc).saturating_add(1);
        let map = conn
            .get_keyboard_mapping(min_kc, count)
            .map_err(|e| e.to_string())?
            .reply()
            .map_err(|e| e.to_string())?;
        let per = map.keysyms_per_keycode as usize;

        let mut mod_kcs = Vec::new();
        for (enabled, msym) in [
            (mods.ctrl, XK_CONTROL_L),
            (mods.shift, XK_SHIFT_L),
            (mods.alt, XK_ALT_L),
        ] {
            if enabled {
                // Without its modifier the key would mean something else.
                let (kc, _) = find_keycode(min_kc, per, &map.keysyms, msym).ok_or("This keyboard has no such modifier key")?;
                mod_kcs.push(kc);
            }
        }
        let press = || -> Result<(), String> {
            for &kc in &mod_kcs {
                conn.xtest_fake_input(KEY_PRESS_EVENT, kc, CURRENT_TIME, root, 0, 0, 0)
                    .map_err(|e| e.to_string())?;
            }
            send_keysym(&conn, root, sym)
        };
        let pressed = press();
        // Whatever went wrong, no modifier stays pressed.
        for &kc in mod_kcs.iter().rev() {
            let _ = conn.xtest_fake_input(KEY_RELEASE_EVENT, kc, CURRENT_TIME, root, 0, 0, 0);
        }
        conn.flush().map_err(|e| e.to_string())?;
        pressed
    }
}

// ---------------------------------------------------------------------------
// Wayland backend (`ashpd` RemoteDesktop + ScreenCast with persisted token)
// ---------------------------------------------------------------------------

mod wayland {
    use super::*;
    use tokio::sync::Mutex as AsyncMutex;

    struct PortalState {
        rd: RemoteDesktop,
        session: PortalSession<RemoteDesktop>,
        streams: Vec<(u32, (i32, i32), (i32, i32))>,
    }

    static PORTAL: OnceLock<AsyncMutex<Option<PortalState>>> = OnceLock::new();

    fn portal_slot() -> &'static AsyncMutex<Option<PortalState>> {
        PORTAL.get_or_init(|| AsyncMutex::new(None))
    }

    async fn ensure_portal() -> Result<(), String> {
        let mut guard = portal_slot().lock().await;
        if guard.is_some() {
            return Ok(());
        }
        let rd = RemoteDesktop::new().await.map_err(|_| {
            tr!(
                "To środowisko Wayland nie obsługuje portalu RemoteDesktop, więc Desk nie może klikać.",
                "This Wayland desktop does not support the RemoteDesktop portal, so Desk cannot click."
            )
            .to_string()
        })?;
        let sc = Screencast::new().await.ok();
        let session = rd
            .create_session(Default::default())
            .await
            .map_err(|e| format!("Portal RemoteDesktop CreateSession failed: {e}"))?;
        let saved = load_portal_token();
        let mut dev_opts = SelectDevicesOptions::default()
            .set_devices(DeviceType::Keyboard | DeviceType::Pointer)
            .set_persist_mode(PersistMode::ExplicitlyRevoked);
        if let Some(tok) = saved.as_deref() {
            dev_opts = dev_opts.set_restore_token(tok);
        }
        rd.select_devices(&session, dev_opts)
            .await
            .and_then(|req| Ok(req))
            .map_err(|e| format!("Portal RemoteDesktop SelectDevices failed: {e}"))?
            .response()
            .map_err(|_| {
                tr!(
                    "Odmówiono zgody na zdalne sterowanie w portalu Wayland. Nic nie kliknięto.",
                    "Remote control consent was declined in the Wayland portal. Nothing was clicked."
                )
                .to_string()
            })?;

        if let Some(sc) = sc {
            let mut src_opts = SelectSourcesOptions::default()
                .set_sources(SourceType::Monitor | SourceType::Monitor)
                .set_multiple(true)
                .set_persist_mode(PersistMode::ExplicitlyRevoked);
            if let Some(tok) = saved.as_deref() {
                src_opts = src_opts.set_restore_token(tok);
            }
            if let Ok(req) = sc.select_sources(&session, src_opts).await {
                let _ = req.response();
            }
        }

        let started = rd
            .start(&session, None, Default::default())
            .await
            .map_err(|e| format!("Portal RemoteDesktop Start failed: {e}"))?
            .response()
            .map_err(|_| {
                tr!(
                    "Odmówiono zgody w portalu Wayland. Nic nie kliknięto.",
                    "Consent was declined in the Wayland portal. Nothing was clicked."
                )
                .to_string()
            })?;

        if let Some(tok) = started.restore_token() {
            save_portal_token(tok);
        }
        let streams = started
            .streams()
            .iter()
            .map(|s| {
                (
                    s.pipe_wire_node_id(),
                    s.position().unwrap_or((0, 0)),
                    s.size().unwrap_or((0, 0)),
                )
            })
            .collect();
        *guard = Some(PortalState {
            rd,
            session,
            streams,
        });
        Ok(())
    }

    async fn clear_portal() {
        let mut guard = portal_slot().lock().await;
        if let Some(state) = guard.take() {
            let _ = state.session.close().await;
        }
    }

    async fn move_abs(x: f64, y: f64) -> Result<(), String> {
        ensure_portal().await?;
        let guard = portal_slot().lock().await;
        let state = guard.as_ref().ok_or_else(|| wayland_unsupported_reason("move"))?;
        let (node_id, lx, ly) = select_stream_point(x, y, &state.streams)?;
        let res = state
            .rd
            .notify_pointer_motion_absolute(&state.session, node_id, lx, ly, Default::default())
            .await;
        drop(guard);
        if let Err(e) = res {
            clear_portal().await;
            return Err(format!("Portal RemoteDesktop pointer move failed: {e}"));
        }
        Ok(())
    }

    async fn press_button(button: Button, double: bool) -> Result<(), String> {
        ensure_portal().await?;
        let btn = match button {
            Button::Left => BTN_LEFT,
            Button::Right => BTN_RIGHT,
        };
        let count = if double { 2 } else { 1 };
        for _ in 0..count {
            let guard = portal_slot().lock().await;
            let state = guard.as_ref().ok_or_else(|| wayland_unsupported_reason("click"))?;
            let down = state
                .rd
                .notify_pointer_button(&state.session, btn, KeyState::Pressed, Default::default())
                .await;
            if let Err(e) = down {
                drop(guard);
                clear_portal().await;
                return Err(format!("Portal RemoteDesktop click failed: {e}"));
            }
            tokio::time::sleep(HELD).await;
            let up = state
                .rd
                .notify_pointer_button(&state.session, btn, KeyState::Released, Default::default())
                .await;
            drop(guard);
            if let Err(e) = up {
                clear_portal().await;
                return Err(format!("Portal RemoteDesktop click release failed: {e}"));
            }
            tokio::time::sleep(BETWEEN_CLICKS).await;
        }
        Ok(())
    }

    async fn send_keysym_portal(keysym: u32) -> Result<(), String> {
        ensure_portal().await?;
        let guard = portal_slot().lock().await;
        let state = guard.as_ref().ok_or_else(|| wayland_unsupported_reason("key"))?;
        let down = state
            .rd
            .notify_keyboard_keysym(
                &state.session,
                keysym as i32,
                KeyState::Pressed,
                Default::default(),
            )
            .await;
        let up = state
            .rd
            .notify_keyboard_keysym(
                &state.session,
                keysym as i32,
                KeyState::Released,
                Default::default(),
            )
            .await;
        drop(guard);
        if let Err(e) = down.and(up) {
            clear_portal().await;
            return Err(format!("Portal RemoteDesktop key event failed: {e}"));
        }
        Ok(())
    }

    async fn send_combo_portal(mod_syms: Vec<u32>, sym: u32) -> Result<(), String> {
        ensure_portal().await?;
        let guard = portal_slot().lock().await;
        let state = guard.as_ref().ok_or_else(|| wayland_unsupported_reason("key"))?;
        for &m in &mod_syms {
            state
                .rd
                .notify_keyboard_keysym(&state.session, m as i32, KeyState::Pressed, Default::default())
                .await
                .map_err(|e| format!("Portal modifier press failed: {e}"))?;
        }
        state
            .rd
            .notify_keyboard_keysym(&state.session, sym as i32, KeyState::Pressed, Default::default())
            .await
            .map_err(|e| format!("Portal key press failed: {e}"))?;
        state
            .rd
            .notify_keyboard_keysym(&state.session, sym as i32, KeyState::Released, Default::default())
            .await
            .map_err(|e| format!("Portal key release failed: {e}"))?;
        for &m in mod_syms.iter().rev() {
            let _ = state
                .rd
                .notify_keyboard_keysym(&state.session, m as i32, KeyState::Released, Default::default())
                .await;
        }
        Ok(())
    }

    pub(super) fn move_to(x: f64, y: f64, check: Check) -> Result<(), String> {
        check()?;
        within(PORTAL_LIMIT, move_abs(x, y)).unwrap_or_else(|| Err(no_answer()))
    }

    pub(super) fn click(
        x: Option<f64>,
        y: Option<f64>,
        button: Button,
        double: bool,
        agreed: Option<i64>,
        check: Check,
    ) -> Result<(), String> {
        check()?;
        // Re-verify active window via AT-SPI before clicking.
        if let Some(want_win) = agreed {
            let front = super::front_via_atspi()?;
            if front.id != Some(want_win) {
                return Err(tr!(
                    "Aktywne okno się zmieniło. Desk nie kliknął.",
                    "The active window changed. Desk did not click."
                )
                .into());
            }
        }
        if let (Some(x), Some(y)) = (x, y) {
            within(PORTAL_LIMIT, move_abs(x, y)).unwrap_or_else(|| Err(no_answer()))?;
            check()?;
        } else if x.is_some() || y.is_some() {
            return Err("Specify both x and y, or neither".into());
        }
        within(PORTAL_LIMIT, press_button(button, double)).unwrap_or_else(|| Err(no_answer()))
    }

    pub(super) fn type_text(text: &str, check: Check) -> Result<(), String> {
        if text.chars().count() > MAX_TYPED {
            return Err("Text is too long".into());
        }
        let initial = super::front_via_atspi()?;
        let mut place = None;
        for part in keys::parts(text) {
            // This may take a moment, so whether to go on and the window are looked at after it.
            keys::refuse_unless_field(focus(None, &mut place))?;
            check()?;
            let now = super::front_via_atspi()?;
            if now.id != initial.id || now.app != initial.app {
                return Err(tr!(
                    "Aktywne okno się zmieniło. Nic więcej nie wpisano.",
                    "The active window changed. Nothing more was typed."
                )
                .into());
            }
            for ch in part.chars() {
                within(PORTAL_LIMIT, send_keysym_portal(char_to_keysym(ch))).unwrap_or_else(|| Err(no_answer()))?;
            }
            if part.ends_with(['\t', '\n', '\r']) {
                sleep(MOVES_ON);
            }
        }
        Ok(())
    }

    pub(super) fn press_key(combo: &str, check: Check) -> Result<(), String> {
        let (code, mods) = keys::parse_combo(combo)?;
        let mods = keys::for_pc(mods);
        let name = keys::key_name(combo);
        keys::refuse_stop_key(&name)?;
        let sym = x11_keysym(&name).ok_or_else(|| format!("Unknown key: {name}"))?;
        let initial = super::front_via_atspi()?;
        check()?;
        let now = super::front_via_atspi()?;
        if now.id != initial.id || now.app != initial.app {
            return Err(tr!(
                "Aktywne okno się zmieniło. Nic nie wykonano.",
                "The active window changed. Nothing was done."
            )
            .into());
        }
        let writes_paste = mods.ctrl && name == "v";
        if keys::writes(code, mods) || writes_paste {
            keys::refuse_unless_field(focus(None, &mut None))?;
        }
        let mut mod_syms = Vec::new();
        if mods.ctrl {
            mod_syms.push(XK_CONTROL_L);
        }
        if mods.shift {
            mod_syms.push(XK_SHIFT_L);
        }
        if mods.alt {
            mod_syms.push(XK_ALT_L);
        }
        within(PORTAL_LIMIT, send_combo_portal(mod_syms, sym)).unwrap_or_else(|| Err(no_answer()))
    }
}

fn front_via_atspi() -> Result<Front, String> {
    within(FIND, async {
        let a11y = AccessibilityConnection::new().await.map_err(|_| {
            tr!(
                "Ułatwienia dostępu AT-SPI są wyłączone — Desk nie widzi aktywnego okna.",
                "AT-SPI accessibility is disabled — Desk cannot see the active window."
            )
            .to_string()
        })?;
        let Some(win) = find_active_atspi_window(&a11y, None).await? else {
            return Err(tr!(
                "Nie można ustalić aktywnego okna. Nic nie wykonano.",
                "Cannot determine the active window. Nothing was done."
            )
            .into());
        };
        let pid = allowed_linux_pid(std::process::id(), win.pid)?;
        programs::may_touch(&process_name(pid))?;
        programs::may_touch(&win.app_name)?;
        Ok(Front {
            app: win.app_name,
            window: win.window_title,
            id: Some(win.window_key as i64),
        })
    })
    .unwrap_or_else(|| Err(no_answer()))
}

impl ScreenPlatform for LinuxPlatform {
    fn supported(&self) -> bool {
        current_session() != LinuxSession::Unknown
    }

    fn permissions(&self) -> Permissions {
        let session = current_session();
        let atspi_ok = within(STATUS_LIMIT, atspi_is_enabled()).unwrap_or(false);
        let xtest_ok = session == LinuxSession::X11 && x11::xtest_available();
        let portal_ok = session.is_wayland() && within(STATUS_LIMIT, portal_is_available()).unwrap_or(false);
        let has_token = load_portal_token().is_some();
        permissions_for_linux(session, atspi_ok, xtest_ok, portal_ok, has_token)
    }

    fn require_access(&self) -> Result<(), String> {
        let perms = self.permissions();
        if perms.accessibility {
            return Ok(());
        }
        Err(perms.reason.unwrap_or_else(|| {
            tr!(
                "Brak wymaganych uprawnień na Linuksie.",
                "Required Linux screen permissions are missing."
            )
            .into()
        }))
    }

    fn front(&self) -> Result<Front, String> {
        match current_session() {
            LinuxSession::X11 => x11::front(),
            s if s.is_wayland() => front_via_atspi(),
            _ => Err(wayland_unsupported_reason("front")),
        }
    }

    fn window_at(&self, _app: &AppHandle, x: f64, y: f64) -> Result<Front, String> {
        match current_session() {
            LinuxSession::X11 => x11::window_at(x, y),
            s if s.is_wayland() => Err(wayland_unsupported_reason("window_at")),
            _ => Err(wayland_unsupported_reason("window_at")),
        }
    }

    fn read_front_window(
        &self,
        limit: Duration,
        skip_app: Option<&str>,
    ) -> Result<Option<WindowRead>, String> {
        let x11 = current_session() == LinuxSession::X11;
        let front = if x11 {
            match x11::front_window_raw() {
                Ok((window, pid, _)) if pid != 0 && pid != std::process::id() => Some((window, pid)),
                _ => return Ok(None),
            }
        } else {
            None
        };
        let skip = skip_app.map(str::to_owned);
        let read = within(FIND + limit, async move {
            let Ok(a11y) = AccessibilityConnection::new().await else {
                return Err(tr!(
                    "Ułatwienia dostępu AT-SPI są wyłączone, więc Desk nie może odczytać przycisków okna.",
                    "AT-SPI accessibility is disabled, so Desk cannot read window controls."
                )
                .to_string());
            };
            let Some(mut win) = find_active_atspi_window(&a11y, front.map(|(_, pid)| pid)).await? else {
                return Ok(None);
            };
            // A program may call itself anything, so the name of its file counts too.
            if programs::closed(&win.app_name) || programs::closed(&process_name(win.pid)) {
                return Ok(None);
            }
            if skip.as_deref() == Some(win.app_name.as_str()) {
                return Ok(None);
            }
            // A click is bound to the number that X11 gives the window, so the plan has to know that one.
            if let Some((window, _)) = front {
                win.window_key = u64::from(window);
            }
            let (raw, complete, places) = read_atspi_window_nodes(&a11y, &win, limit).await;
            Ok(Some((win, raw, complete, places)))
        });
        let Some((win, raw, complete, places)) = read.unwrap_or_else(|| Err(no_answer()))? else {
            return Ok(None);
        };
        // Another window has come to the front meanwhile.
        if front.is_some_and(|(window, _)| x11::front_window_raw().map(|now| now.0) != Ok(window)) {
            return Ok(None);
        }
        *node_cache().lock().unwrap_or_else(|e| e.into_inner()) = places;
        Ok(Some(WindowRead {
            app: win.app_name,
            view: build_view(win.window_key, win.window_title, win.modal, &raw, complete),
        }))
    }

    fn ax_snapshot(&self) -> Result<Snapshot, String> {
        let Some(read) = self.read_front_window(Duration::from_secs(2), None)? else {
            return Err(tr!(
                "Nie można ustalić aktywnego okna. Nic nie wykonano.",
                "Cannot determine the active window. Nothing was done."
            )
            .into());
        };
        let title = read
            .view
            .windows
            .first()
            .map(|w| w.title.clone())
            .unwrap_or_default();
        let elements = read
            .view
            .things
            .iter()
            .filter(|t| !t.secure && t.role != "AXTabGroup" && t.rect.w > 0.0 && t.rect.h > 0.0)
            .take(MAX_AX_ELEMENTS)
            .enumerate()
            .map(|(i, t)| Element {
                id: format!("e{}", i + 1),
                role: t.role.clone(),
                title: t.names.first().cloned().unwrap_or_default(),
                x: t.rect.x,
                y: t.rect.y,
                w: t.rect.w,
                h: t.rect.h,
            })
            .collect();
        Ok(Snapshot {
            app: read.app,
            window: title,
            elements,
        })
    }

    fn move_to(&self, x: f64, y: f64, check: Check) -> Result<(), String> {
        match current_session() {
            LinuxSession::X11 => x11::move_to(x, y, check),
            s if s.is_wayland() => wayland::move_to(x, y, check),
            _ => Err(wayland_unsupported_reason("move")),
        }
    }

    fn click(
        &self,
        _app: &AppHandle,
        x: Option<f64>,
        y: Option<f64>,
        button: Button,
        double: bool,
        agreed: Option<i64>,
        check: Check,
    ) -> Result<(), String> {
        match current_session() {
            LinuxSession::X11 => x11::click(x, y, button, double, agreed, check),
            s if s.is_wayland() => wayland::click(x, y, button, double, agreed, check),
            _ => Err(wayland_unsupported_reason("click")),
        }
    }

    fn invoke_control(
        &self,
        _app: &AppHandle,
        key: u64,
        _center: (f64, f64),
        check: Check,
    ) -> Result<bool, String> {
        // Without the number of the window the click itself has to find out who gets it.
        if current_session() != LinuxSession::X11 {
            return Ok(false);
        }
        require_unlocked_screen()?;
        x11::front()?;
        check()?;
        // After a press nobody answered: it may have worked, so it is not repeated.
        within(PRESS_LIMIT, atspi_invoke(key)).unwrap_or(Ok(true))
    }

    fn type_text(&self, text: &str, check: Check) -> Result<(), String> {
        match current_session() {
            LinuxSession::X11 => x11::type_text(text, check),
            s if s.is_wayland() => wayland::type_text(text, check),
            _ => Err(wayland_unsupported_reason("type")),
        }
    }

    fn press_key(&self, combo: &str, check: Check) -> Result<(), String> {
        match current_session() {
            LinuxSession::X11 => x11::press_key(combo, check),
            s if s.is_wayland() => wayland::press_key(combo, check),
            _ => Err(wayland_unsupported_reason("key")),
        }
    }

    fn desk_is_frontmost(&self) -> bool {
        match current_session() {
            LinuxSession::X11 => x11::desk_is_frontmost(),
            s if s.is_wayland() => within(FIND, async {
                let a11y = AccessibilityConnection::new().await.ok()?;
                find_active_atspi_window(&a11y, None).await.ok()
            })
            .flatten()
            .is_some_and(|window| window.is_none()),
            _ => false,
        }
    }

    fn activity(&self) -> Result<Activity, String> {
        match current_session() {
            LinuxSession::X11 => {
                let (x, y, held) = x11::cursor_pos()?;
                // Zero would mean that the person has just touched something, all the time. Unknown: only the pointer tells.
                let idle = x11::idle_ms().map_or(NOT_TOLD, |ms| f64::from(ms) / 1000.0);
                Ok(Activity {
                    x,
                    y,
                    key_idle_secs: idle,
                    click_idle_secs: idle,
                    scroll_idle_secs: idle,
                    held,
                })
            }
            s if s.is_wayland() => Err(wayland_unsupported_reason("activity")),
            _ => Err(wayland_unsupported_reason("activity")),
        }
    }

    fn idle_secs(&self) -> u64 {
        if current_session() != LinuxSession::X11 {
            return 0;
        }
        x11::idle_ms().map_or(0, |ms| u64::from(ms) / 1000)
    }
}
