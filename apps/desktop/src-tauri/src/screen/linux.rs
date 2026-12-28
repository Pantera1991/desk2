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
        check_password, detect_session, permissions_for_linux, select_stream_point,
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

async fn find_active_atspi_window(
    a11y: &AccessibilityConnection,
    preferred_pid: Option<u32>,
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
        if super::guard::is_stopped() {
            return Ok(None);
        }
        if app_ref.is_null() {
            continue;
        }
        let Some(bus) = app_ref.name_as_str().map(ToOwned::to_owned) else {
            continue;
        };
        let pid = bus_pid(conn, &bus).await.unwrap_or(0);
        if pid == self_pid {
            continue;
        }
        if let Some(want) = preferred_pid
            && pid != 0
            && pid != want
        {
            continue;
        }
        let Ok(app_proxy) = app_ref.as_accessible_proxy(conn).await else {
            continue;
        };
        let app_name = app_proxy
            .name()
            .await
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| process_name(pid));
        let Ok(windows) = app_proxy.get_children().await else {
            continue;
        };
        for win_ref in windows {
            if win_ref.is_null() {
                continue;
            }
            let Ok(win_proxy) = win_ref.as_accessible_proxy(conn).await else {
                continue;
            };
            let Ok(states) = win_proxy.get_state().await else {
                continue;
            };
            if !states.contains(State::Active) {
                continue;
            }
            let title = win_proxy.name().await.unwrap_or_default();
            let modal = states.contains(State::Modal);
            let win_bus = win_ref.name_as_str().unwrap_or(&bus).to_string();
            let win_path = win_ref.path_as_str().to_string();
            let key = node_key(&win_bus, &win_path);
            return Ok(Some(ActiveAtspiWindow {
                app_name,
                window_title: title,
                window_key: key,
                modal,
                bus: win_bus,
                path: win_path,
                pid,
            }));
        }
    }
    Ok(None)
}

async fn read_atspi_window_nodes(
    a11y: &AccessibilityConnection,
    win: &ActiveAtspiWindow,
    limit: Duration,
) -> Result<(Vec<RawAtspiNode>, bool, HashMap<u64, (String, String)>), String> {
    let conn = a11y.connection();
    let until = Instant::now() + limit;
    let mut raw = Vec::new();
    let mut ref_map = HashMap::new();
    let mut queue: VecDeque<(String, String, Option<usize>)> = VecDeque::new();
    queue.push_back((win.bus.clone(), win.path.clone(), None));
    let mut visited = 0usize;
    let mut complete = true;

    while let Some((bus, path, parent)) = queue.pop_front() {
        visited += 1;
        if visited > MAX_NODES || Instant::now() > until || super::guard::is_stopped() {
            complete = false;
            break;
        }
        let Ok(dest) = zbus::names::BusName::try_from(bus.as_str()) else {
            continue;
        };
        let Ok(obj_path) = zbus::zvariant::ObjectPath::try_from(path.as_str()) else {
            continue;
        };
        let Ok(proxy) = AccessibleProxy::builder(conn)
            .destination(dest.clone())
            .and_then(|b| b.path(obj_path.clone()))
            .map(|b| b.cache_properties(zbus::proxy::CacheProperties::No))
            .map_err(|e| e.to_string())?
            .build()
            .await
        else {
            continue;
        };

        let role_raw = proxy.get_role().await.unwrap_or(Role::Invalid);
        let role = map_role(role_raw);
        let password = role == AtspiRole::PasswordText;
        let states = proxy.get_state().await.unwrap_or_default();
        let name = proxy.name().await.unwrap_or_default();
        let description = proxy.description().await.unwrap_or_default();
        let help = proxy.help_text().await.unwrap_or_default();
        let interfaces = proxy.get_interfaces().await.unwrap_or_default();

        let rect = if interfaces.contains(Interface::Component) {
            ComponentProxy::builder(conn)
                .destination(dest.clone())
                .and_then(|b| b.path(obj_path.clone()))
                .ok()
                .map(|b| b.cache_properties(zbus::proxy::CacheProperties::No))
                .and_then(|b| Some(b))
                .map(|b| async move {
                    let comp = b.build().await.ok()?;
                    comp.get_extents(CoordType::Screen).await.ok()
                })
        } else {
            None
        };
        let rect = match rect {
            Some(fut) => match fut.await {
                Some((x, y, w, h)) => Rect {
                    x: f64::from(x),
                    y: f64::from(y),
                    w: f64::from(w),
                    h: f64::from(h),
                },
                None => Rect { x: 0.0, y: 0.0, w: 0.0, h: 0.0 },
            },
            None => Rect { x: 0.0, y: 0.0, w: 0.0, h: 0.0 },
        };

        // Never inspect text content of password fields.
        let text_value = if !password
            && matches!(role, AtspiRole::Entry | AtspiRole::Text | AtspiRole::SpinButton)
            && interfaces.contains(Interface::Text)
        {
            if let Ok(builder) = TextProxy::builder(conn)
                .destination(dest)
                .and_then(|b| b.path(obj_path))
            {
                if let Ok(tp) = builder
                    .cache_properties(zbus::proxy::CacheProperties::No)
                    .build()
                    .await
                {
                    let count = tp.character_count().await.unwrap_or(0).clamp(0, 4096);
                    if count == 0 {
                        Some(String::new())
                    } else {
                        tp.get_text(0, count).await.ok()
                    }
                } else {
                    None
                }
            } else {
                None
            }
        } else {
            None
        };

        let key = node_key(&bus, &path);
        let my_idx = raw.len();
        ref_map.insert(key, (bus.clone(), path.clone()));
        raw.push(RawAtspiNode {
            key,
            role,
            name,
            description,
            help,
            rect,
            enabled: states.contains(State::Enabled) && states.contains(State::Sensitive),
            visible: states.contains(State::Visible),
            showing: states.contains(State::Showing),
            focused: states.contains(State::Focused),
            checked: states.contains(State::Checked),
            selected: states.contains(State::Selected),
            indeterminate: states.contains(State::Indeterminate),
            password,
            parent,
            text_value,
        });

        if password {
            continue;
        }
        if let Ok(children) = proxy.get_children().await {
            for child in children {
                if child.is_null() {
                    continue;
                }
                if let Some(cbus) = child.name_as_str() {
                    queue.push_back((cbus.to_string(), child.path_as_str().to_string(), Some(my_idx)));
                }
            }
        }
    }
    Ok((raw, complete, ref_map))
}

async fn atspi_focused_is_password() -> Result<bool, String> {
    let Ok(a11y) = AccessibilityConnection::new().await else {
        return Ok(false);
    };
    let Some(win) = find_active_atspi_window(&a11y, None).await? else {
        return Ok(false);
    };
    let (raw, _, _) = read_atspi_window_nodes(&a11y, &win, Duration::from_millis(450)).await?;
    Ok(raw.iter().any(|n| n.focused && (n.password || n.role == AtspiRole::PasswordText)))
}

async fn atspi_invoke(key: u64) -> Result<bool, String> {
    let Some((bus, path)) = node_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        .cloned()
    else {
        return Ok(false);
    };
    let Ok(a11y) = AccessibilityConnection::new().await else {
        return Ok(false);
    };
    let conn = a11y.connection();
    let Ok(dest) = zbus::names::BusName::try_from(bus.as_str()) else {
        return Ok(false);
    };
    let Ok(obj_path) = zbus::zvariant::ObjectPath::try_from(path.as_str()) else {
        return Ok(false);
    };
    let Ok(acc) = AccessibleProxy::builder(conn)
        .destination(dest.clone())
        .and_then(|b| b.path(obj_path.clone()))
        .map(|b| b.cache_properties(zbus::proxy::CacheProperties::No))
        .map_err(|e| e.to_string())?
        .build()
        .await
    else {
        return Ok(false);
    };
    if acc.get_role().await.ok() == Some(Role::PasswordText) {
        return check_password(true).map(|()| false);
    }
    let states = acc.get_state().await.unwrap_or_default();
    if !states.contains(State::Enabled) {
        return Ok(false);
    }
    let interfaces = acc.get_interfaces().await.unwrap_or_default();
    if !interfaces.contains(Interface::Action) {
        return Ok(false);
    }
    let Ok(act) = ActionProxy::builder(conn)
        .destination(dest)
        .and_then(|b| b.path(obj_path))
        .map(|b| b.cache_properties(zbus::proxy::CacheProperties::No))
        .map_err(|e| e.to_string())?
        .build()
        .await
    else {
        return Ok(false);
    };
    Ok(act.do_action(0).await.unwrap_or(false))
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
        let (conn, root, _) = connect()?;
        let (win, pid, _) = front_window_raw()?;
        let pid = may_touch(pid)?;
        for part in keys::parts(text) {
            check()?;
            let (now_win, now_pid, _) = front_window_raw()?;
            if now_win != win || now_pid != pid {
                return Err(tr!(
                    "Aktywne okno się zmieniło. Nic więcej nie wpisano.",
                    "The active window changed. Nothing more was typed."
                )
                .into());
            }
            check_password(runtime().block_on(atspi_focused_is_password())?)?;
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
            check_password(runtime().block_on(atspi_focused_is_password())?)?;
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

    async fn send_combo_portal(mod_syms: &[u32], sym: u32) -> Result<(), String> {
        ensure_portal().await?;
        let guard = portal_slot().lock().await;
        let state = guard.as_ref().ok_or_else(|| wayland_unsupported_reason("key"))?;
        for &m in mod_syms {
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
        runtime().block_on(move_abs(x, y))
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
            runtime().block_on(move_abs(x, y))?;
            check()?;
        } else if x.is_some() || y.is_some() {
            return Err("Specify both x and y, or neither".into());
        }
        runtime().block_on(press_button(button, double))
    }

    pub(super) fn type_text(text: &str, check: Check) -> Result<(), String> {
        if text.chars().count() > MAX_TYPED {
            return Err("Text is too long".into());
        }
        let initial = super::front_via_atspi()?;
        for part in keys::parts(text) {
            check()?;
            let now = super::front_via_atspi()?;
            if now.id != initial.id || now.app != initial.app {
                return Err(tr!(
                    "Aktywne okno się zmieniło. Nic więcej nie wpisano.",
                    "The active window changed. Nothing more was typed."
                )
                .into());
            }
            check_password(runtime().block_on(atspi_focused_is_password())?)?;
            for ch in part.chars() {
                runtime().block_on(send_keysym_portal(char_to_keysym(ch)))?;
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
            check_password(runtime().block_on(atspi_focused_is_password())?)?;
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
    runtime().block_on(async {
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
}

impl ScreenPlatform for LinuxPlatform {
    fn supported(&self) -> bool {
        current_session() != LinuxSession::Unknown
    }

    fn permissions(&self) -> Permissions {
        let session = current_session();
        let atspi_ok = runtime().block_on(atspi_is_enabled());
        let xtest_ok = session == LinuxSession::X11 && x11::xtest_available();
        let portal_ok = session.is_wayland() && runtime().block_on(portal_is_available());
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
            LinuxSession::X11 => x11::front().or_else(|_| front_via_atspi()),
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
        let preferred_pid = if current_session() == LinuxSession::X11 {
            match x11::front_window_raw() {
                Ok((_, pid, _)) if pid == std::process::id() => return Ok(None),
                Ok((_, pid, _)) if pid != 0 => Some(pid),
                _ => None,
            }
        } else {
            None
        };

        runtime().block_on(async {
            let Ok(a11y) = AccessibilityConnection::new().await else {
                return Err(tr!(
                    "Ułatwienia dostępu AT-SPI są wyłączone, więc Desk nie może odczytać przycisków okna.",
                    "AT-SPI accessibility is disabled, so Desk cannot read window controls."
                )
                .into());
            };
            let Some(win) = find_active_atspi_window(&a11y, preferred_pid).await? else {
                return Ok(None);
            };
            // A program may call itself anything, so the name of its file counts too.
            if programs::closed(&win.app_name) || programs::closed(&process_name(win.pid)) {
                return Ok(None);
            }
            if skip_app == Some(win.app_name.as_str()) {
                return Ok(None);
            }
            let (raw, complete, ref_map) = read_atspi_window_nodes(&a11y, &win, limit).await?;
            *node_cache().lock().unwrap_or_else(|e| e.into_inner()) = ref_map;
            let view = build_view(win.window_key, win.window_title, win.modal, &raw, complete);
            Ok(Some(WindowRead {
                app: win.app_name,
                view,
            }))
        })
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
            .filter(|t| !t.secure && t.rect.w > 0.0 && t.rect.h > 0.0)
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
        check()?;
        runtime().block_on(atspi_invoke(key))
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
            s if s.is_wayland() => runtime().block_on(async {
                let Ok(a11y) = AccessibilityConnection::new().await else {
                    return false;
                };
                find_active_atspi_window(&a11y, None)
                    .await
                    .ok()
                    .flatten()
                    .is_none()
            }),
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
