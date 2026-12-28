//! Platform-independent Linux AT-SPI, X11 and Wayland logic so that session
//! detection, capability reporting, AT-SPI tree conversion, password blocking,
//! keysym mapping and multi-monitor portal coordinates are unit-tested on every OS.
use super::{
    Capabilities, Permissions,
    frame::Rect,
    keys::Focus,
    quick::judge::{Thing, Value, View, Window},
};
use std::hash::{DefaultHasher, Hash, Hasher};

/// Detected Linux display session type.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum LinuxSession {
    X11,
    WaylandGnome,
    WaylandKde,
    WaylandOther,
    Unknown,
}

impl LinuxSession {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::X11 => "x11",
            Self::WaylandGnome => "wayland-gnome",
            Self::WaylandKde => "wayland-kde",
            Self::WaylandOther => "wayland-other",
            Self::Unknown => "unknown",
        }
    }

    pub(crate) fn is_wayland(self) -> bool {
        matches!(self, Self::WaylandGnome | Self::WaylandKde | Self::WaylandOther)
    }
}

/// Detects the Linux display server and desktop environment from standard env vars.
pub(crate) fn detect_session(
    wayland_display: Option<&str>,
    xdg_session_type: Option<&str>,
    xdg_current_desktop: Option<&str>,
    display: Option<&str>,
) -> LinuxSession {
    let session_type = xdg_session_type
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let has_wayland = wayland_display.is_some_and(|v| !v.trim().is_empty())
        || session_type == "wayland";
    if has_wayland {
        let desktop = xdg_current_desktop
            .unwrap_or_default()
            .to_ascii_lowercase();
        if desktop.contains("gnome") || desktop.contains("ubuntu") || desktop.contains("cinnamon") {
            return LinuxSession::WaylandGnome;
        }
        if desktop.contains("kde") || desktop.contains("plasma") {
            return LinuxSession::WaylandKde;
        }
        return LinuxSession::WaylandOther;
    }
    if session_type == "x11" || display.is_some_and(|v| !v.trim().is_empty()) {
        return LinuxSession::X11;
    }
    LinuxSession::Unknown
}

/// Builds `Permissions` for Linux based on session type and live probe results.
pub(crate) fn permissions_for_linux(
    session: LinuxSession,
    atspi_ok: bool,
    xtest_ok: bool,
    portal_ok: bool,
    has_portal_token: bool,
) -> Permissions {
    match session {
        LinuxSession::X11 => {
            let reason = match (atspi_ok, xtest_ok) {
                (true, true) => None,
                (false, true) => Some(
                    tr!(
                        "Włącz ułatwienia dostępu (AT-SPI) w ustawieniach systemu, aby Desk mógł czytać okna.",
                        "Enable accessibility (AT-SPI) in system settings so Desk can read windows."
                    )
                    .into(),
                ),
                (true, false) => Some(
                    tr!(
                        "Serwer X11 nie udostępnia rozszerzenia XTest, więc Desk nie może klikać.",
                        "The X11 server does not expose the XTest extension, so Desk cannot click."
                    )
                    .into(),
                ),
                (false, false) => Some(
                    tr!(
                        "Brakuje dostępu AT-SPI oraz rozszerzenia X11 XTest.",
                        "AT-SPI accessibility and X11 XTest extension are missing."
                    )
                    .into(),
                ),
            };
            Permissions {
                supported: true,
                accessibility: atspi_ok && xtest_ok,
                screen_recording: false,
                input_monitoring: true,
                reason,
                platform: Some("linux"),
                session: Some(session.as_str()),
                capabilities: Some(Capabilities {
                    read: atspi_ok,
                    click: xtest_ok,
                    stop: true,
                    portal_consent: None,
                    portal_supported: None,
                }),
            }
        }
        LinuxSession::WaylandGnome | LinuxSession::WaylandKde => {
            let reason = match (atspi_ok, portal_ok, has_portal_token) {
                (true, true, true) => None,
                (true, true, false) => Some(
                    tr!(
                        "Przy pierwszym kliknięciu system poprosi o jednorazową zgodę w oknie zdalnego pulpitu.",
                        "On the first click, the system will ask once for Remote Desktop portal permission."
                    )
                    .into(),
                ),
                (false, true, _) => Some(
                    tr!(
                        "Włącz ułatwienia dostępu (AT-SPI) w ustawieniach systemu, aby Desk mógł czytać przyciski okien.",
                        "Enable accessibility (AT-SPI) in system settings so Desk can read window controls."
                    )
                    .into(),
                ),
                (_, false, _) => Some(
                    tr!(
                        "Portal zdalnego pulpitu Wayland (RemoteDesktop) jest niedostępny — Desk nie może klikać.",
                        "The Wayland RemoteDesktop portal is unavailable — Desk cannot click."
                    )
                    .into(),
                ),
            };
            Permissions {
                supported: true,
                accessibility: atspi_ok && portal_ok,
                screen_recording: false,
                input_monitoring: true,
                reason,
                platform: Some("linux"),
                session: Some(session.as_str()),
                capabilities: Some(Capabilities {
                    read: atspi_ok,
                    click: portal_ok,
                    stop: true,
                    portal_consent: Some(has_portal_token),
                    portal_supported: Some(portal_ok),
                }),
            }
        }
        LinuxSession::WaylandOther => {
            let reason = if !portal_ok {
                Some(
                    tr!(
                        "To środowisko Wayland nie obsługuje portalu RemoteDesktop, więc Desk nie może tu klikać.",
                        "This Wayland desktop does not support the RemoteDesktop portal, so Desk cannot click here."
                    )
                    .into(),
                )
            } else if !atspi_ok {
                Some(
                    tr!(
                        "Włącz ułatwienia dostępu (AT-SPI), aby Desk mógł czytać okna.",
                        "Enable accessibility (AT-SPI) so Desk can read windows."
                    )
                    .into(),
                )
            } else {
                None
            };
            Permissions {
                supported: portal_ok || atspi_ok,
                accessibility: atspi_ok && portal_ok,
                screen_recording: false,
                input_monitoring: true,
                reason,
                platform: Some("linux"),
                session: Some(session.as_str()),
                capabilities: Some(Capabilities {
                    read: atspi_ok,
                    click: portal_ok,
                    stop: true,
                    portal_consent: Some(has_portal_token),
                    portal_supported: Some(portal_ok),
                }),
            }
        }
        LinuxSession::Unknown => Permissions {
            supported: false,
            accessibility: false,
            screen_recording: false,
            input_monitoring: false,
            reason: Some(
                tr!(
                    "Nie wykryto sesji graficznej X11 ani Wayland.",
                    "No X11 or Wayland graphical session was detected."
                )
                .into(),
            ),
            platform: Some("linux"),
            session: Some(session.as_str()),
            capabilities: Some(Capabilities {
                read: false,
                click: false,
                stop: false,
                portal_consent: None,
                portal_supported: None,
            }),
        },
    }
}

/// Platform-independent AT-SPI role subset mapped into `judge::View`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum AtspiRole {
    Button,
    ToggleButton,
    Link,
    MenuItem,
    CheckMenuItem,
    RadioMenuItem,
    CheckBox,
    RadioButton,
    PageTab,
    PageTabList,
    Entry,
    PasswordText,
    SpinButton,
    Text,
    DocumentWeb,
    DocumentText,
    ComboBox,
    Label,
    Static,
    Heading,
    Image,
    Icon,
    Slider,
    ListItem,
    TableRow,
    TreeItem,
    Other,
}

/// One node read from Linux AT-SPI2.
#[derive(Clone, Debug)]
pub(crate) struct RawAtspiNode {
    pub key: u64,
    pub role: AtspiRole,
    pub name: String,
    pub description: String,
    pub help: String,
    pub rect: Rect,
    pub enabled: bool,
    /// On the screen now. A control on another page of a tab is "visible" and still not there.
    pub showing: bool,
    pub focused: bool,
    pub checked: bool,
    pub selected: bool,
    pub indeterminate: bool,
    pub password: bool,
    pub parent: Option<usize>,
    /// Never populated when `password` is true.
    pub text_value: Option<String>,
}

pub(crate) fn map_atspi_role(role: AtspiRole) -> Option<&'static str> {
    match role {
        AtspiRole::Button | AtspiRole::ToggleButton => Some("AXButton"),
        AtspiRole::Link => Some("AXLink"),
        AtspiRole::MenuItem | AtspiRole::CheckMenuItem | AtspiRole::RadioMenuItem => {
            Some("AXMenuItem")
        }
        AtspiRole::CheckBox => Some("AXCheckBox"),
        AtspiRole::RadioButton => Some("AXRadioButton"),
        AtspiRole::PageTab => Some("AXTab"),
        AtspiRole::PageTabList => Some("AXTabGroup"),
        AtspiRole::Entry | AtspiRole::PasswordText | AtspiRole::SpinButton => Some("AXTextField"),
        AtspiRole::Text | AtspiRole::DocumentWeb | AtspiRole::DocumentText => Some("AXTextArea"),
        AtspiRole::ComboBox => Some("AXComboBox"),
        AtspiRole::Label | AtspiRole::Static => Some("AXStaticText"),
        AtspiRole::Heading => Some("AXHeading"),
        AtspiRole::Image | AtspiRole::Icon => Some("AXImage"),
        AtspiRole::Slider => Some("AXSlider"),
        AtspiRole::ListItem | AtspiRole::TableRow | AtspiRole::TreeItem => Some("AXRow"),
        AtspiRole::Other => None,
    }
}

fn hash_text(text: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    text.hash(&mut hasher);
    hasher.finish()
}

/// Converts AT-SPI nodes of the active window into the shared `judge::View`.
/// Password fields never expose their value or hash.
pub(crate) fn build_view(
    window_key: u64,
    window_title: String,
    modal: bool,
    raw: &[RawAtspiNode],
    complete: bool,
) -> View {
    let mut view = View {
        windows: vec![Window {
            key: window_key,
            title: window_title,
            modal,
        }],
        things: Vec::new(),
        focused: None,
        complete,
    };
    let mut index_map: Vec<Option<usize>> = vec![None; raw.len()];

    for (raw_idx, node) in raw.iter().enumerate() {
        if !node.showing || node.rect.w <= 0.0 || node.rect.h <= 0.0 {
            continue;
        }
        let Some(role) = map_atspi_role(node.role) else {
            continue;
        };
        let secure = node.password || node.role == AtspiRole::PasswordText;
        let is_field = matches!(role, "AXTextField" | "AXTextArea" | "AXComboBox");
        let is_chosen = matches!(role, "AXCheckBox" | "AXRadioButton" | "AXTab");

        let mut names = Vec::new();
        for cand in [&node.name, &node.description, &node.help] {
            let trimmed = cand.trim();
            if !trimmed.is_empty() && !names.iter().any(|n| n == trimmed) {
                names.push(trimmed.to_string());
            }
        }

        let value = if secure {
            Value::None
        } else if is_field {
            match node.text_value.as_deref() {
                Some(text) if text.is_empty() => Value::Field { hash: 0, len: 0 },
                Some(text) => Value::Field {
                    hash: hash_text(text),
                    len: text.encode_utf16().count(),
                },
                None => Value::Field { hash: 0, len: 0 },
            }
        } else if is_chosen || role == "AXRow" {
            let state = if node.indeterminate {
                2
            } else if node.checked || node.selected {
                1
            } else {
                0
            };
            Value::State(state)
        } else {
            Value::None
        };

        let parent = node.parent.and_then(|p| index_map.get(p).copied().flatten());
        let out_idx = view.things.len();
        index_map[raw_idx] = Some(out_idx);
        if node.focused {
            view.focused = Some(out_idx);
        }
        view.things.push(Thing {
            key: node.key,
            role: role.to_string(),
            subrole: if secure {
                "AXSecureTextField".into()
            } else {
                String::new()
            },
            names,
            value,
            rect: node.rect,
            enabled: node.enabled,
            secure,
            window: 0,
            parent,
            web: node.role == AtspiRole::DocumentWeb,
        });
    }
    view
}

/// What has the keyboard, and its key. A window that was read only in part may have it where nobody looked.
pub(crate) fn focused(raw: &[RawAtspiNode], complete: bool) -> (Focus, Option<u64>) {
    let with: Vec<&RawAtspiNode> = raw.iter().filter(|node| node.focused).collect();
    if let Some(secret) = with.iter().find(|node| node.password) {
        return (Focus::Secret, Some(secret.key));
    }
    let field = |node: &&&RawAtspiNode| matches!(node.role, AtspiRole::Entry | AtspiRole::Text | AtspiRole::SpinButton | AtspiRole::ComboBox);
    match with.iter().find(field).or(with.last().filter(|_| complete)) {
        Some(node) => (Focus::Field, Some(node.key)),
        None => (Focus::Unknown, None),
    }
}

/// Ensures Desk never clicks or types into its own Linux process.
pub(crate) fn allowed_linux_pid(current_pid: u32, target_pid: u32) -> Result<u32, String> {
    if target_pid == 0 {
        return Err(tr!(
            "Nie można ustalić okna docelowego. Nic nie wykonano.",
            "Cannot determine the target window. Nothing was done."
        )
        .into());
    }
    if target_pid == current_pid {
        return Err(tr!(
            "Live nie może klikać ani wpisywać w oknach Desk.",
            "Live cannot click or type inside Desk windows."
        )
        .into());
    }
    Ok(target_pid)
}

/// Maps a desktop coordinate `(x, y)` to a Wayland RemoteDesktop PipeWire stream
/// and stream-local coordinate `(node_id, local_x, local_y)`.
pub(crate) fn select_stream_point(
    x: f64,
    y: f64,
    streams: &[(u32, (i32, i32), (i32, i32))],
) -> Result<(u32, f64, f64), String> {
    if !x.is_finite() || !y.is_finite() || streams.is_empty() {
        return Err(tr!(
            "Wayland nie przekazał układu ekranu, więc Desk nie może wyliczyć miejsca kliknięcia.",
            "Wayland did not provide the screen layout, so Desk cannot compute the click position."
        )
        .into());
    }
    for &(node_id, (sx, sy), (sw, sh)) in streams {
        let fx = f64::from(sx);
        let fy = f64::from(sy);
        let fw = f64::from(sw);
        let fh = f64::from(sh);
        if sw > 0 && sh > 0 && x >= fx && x < fx + fw && y >= fy && y < fy + fh {
            return Ok((node_id, x - fx, y - fy));
        }
    }
    // Single-monitor fallback when the compositor omits stream position metadata.
    if streams.len() == 1 {
        let (node_id, (sx, sy), (sw, sh)) = streams[0];
        if sw > 0 && sh > 0 {
            let lx = (x - f64::from(sx)).clamp(0.0, f64::from(sw - 1));
            let ly = (y - f64::from(sy)).clamp(0.0, f64::from(sh - 1));
            return Ok((node_id, lx, ly));
        }
    }
    Err(tr!(
        "Wskazany punkt leży poza udostępnionym ekranem Wayland, więc Desk nie kliknął.",
        "The target point lies outside the shared Wayland screen, so Desk did not click."
    )
    .into())
}

/// Maps Desk's normalized key names (`keys::key_name`) to X11/XKB keysyms.
pub(crate) fn x11_keysym(name: &str) -> Option<u32> {
    Some(match name {
        "return" | "enter" => 0xFF0D,
        "tab" => 0xFF09,
        "space" => 0x0020,
        "backspace" => 0xFF08,
        "delete" => 0xFFFF,
        "escape" | "esc" => 0xFF1B,
        "left" => 0xFF51,
        "up" => 0xFF52,
        "right" => 0xFF53,
        "down" => 0xFF54,
        "home" => 0xFF50,
        "end" => 0xFF57,
        "pageup" => 0xFF55,
        "pagedown" => 0xFF56,
        other if other.len() == 1 => {
            let b = other.as_bytes()[0];
            if b.is_ascii_lowercase() || b.is_ascii_digit() {
                u32::from(b)
            } else {
                return None;
            }
        }
        _ => return None,
    })
}

/// Converts a Unicode character (including Polish diacritics) to its X11/XKB keysym.
pub(crate) fn char_to_keysym(ch: char) -> u32 {
    match ch {
        '\n' | '\r' => 0xFF0D,
        '\t' => 0xFF09,
        c if (0x0020..=0x007E).contains(&(c as u32)) || (0x00A0..=0x00FF).contains(&(c as u32)) => {
            c as u32
        }
        c => 0x0100_0000 | (c as u32),
    }
}

/// Clear one-sentence message for operations Wayland intentionally forbids.
pub(crate) fn wayland_unsupported_reason(op: &str) -> String {
    match op {
        "window_at" => tr!(
            "Wayland nie pozwala aplikacjom sprawdzać, jakie okno leży pod wskazanym punktem ekranu.",
            "Wayland does not allow apps to inspect which window lies under a given screen point."
        )
        .into(),
        "activity" => tr!(
            "Wayland nie udostępnia globalnego położenia kursora myszy innym aplikacjom.",
            "Wayland does not expose the global mouse pointer position to other apps."
        )
        .into(),
        _ => tr!(
            "To środowisko Wayland nie pozwala wykonać tej czynności, więc Desk jej nie udawał.",
            "This Wayland desktop does not allow that action, so Desk did not pretend to do it."
        )
        .into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screen::quick::judge::{self, Choice, Intent, Kind, Refusal};

    fn node(key: u64, role: AtspiRole, name: &str, x: f64, y: f64) -> RawAtspiNode {
        RawAtspiNode {
            key,
            role,
            name: name.into(),
            description: String::new(),
            help: String::new(),
            rect: Rect { x, y, w: 100.0, h: 32.0 },
            enabled: true,
            showing: true,
            focused: false,
            checked: false,
            selected: false,
            indeterminate: false,
            password: false,
            parent: None,
            text_value: None,
        }
    }

    #[test]
    fn detects_x11_and_wayland_desktop_sessions() {
        assert_eq!(
            detect_session(Some("wayland-0"), Some("wayland"), Some("ubuntu:GNOME"), Some(":0")),
            LinuxSession::WaylandGnome
        );
        assert_eq!(
            detect_session(Some("wayland-0"), Some("wayland"), Some("KDE"), Some(":0")),
            LinuxSession::WaylandKde
        );
        assert_eq!(
            detect_session(Some("wayland-1"), Some("wayland"), Some("Hyprland"), None),
            LinuxSession::WaylandOther
        );
        assert_eq!(
            detect_session(None, Some("x11"), Some("XFCE"), Some(":0")),
            LinuxSession::X11
        );
        assert_eq!(detect_session(None, None, None, None), LinuxSession::Unknown);
    }

    #[test]
    fn reports_clear_capabilities_for_x11_gnome_kde_and_unsupported_wayland() {
        let x11 = permissions_for_linux(LinuxSession::X11, true, true, false, false);
        assert!(x11.supported && x11.accessibility && x11.reason.is_none());
        assert_eq!(x11.session, Some("x11"));

        let gnome_wait = permissions_for_linux(LinuxSession::WaylandGnome, true, false, true, false);
        assert!(gnome_wait.supported && gnome_wait.accessibility);
        assert!(gnome_wait.reason.is_some());
        assert_eq!(gnome_wait.capabilities.as_ref().unwrap().portal_consent, Some(false));

        let sway_no_portal = permissions_for_linux(LinuxSession::WaylandOther, true, false, false, false);
        assert!(!sway_no_portal.accessibility);
        assert!(sway_no_portal.reason.as_deref().unwrap_or("").contains("RemoteDesktop"));
    }

    #[test]
    fn atspi_tree_maps_to_judge_view_and_protects_passwords() {
        let mut pwd = node(2, AtspiRole::PasswordText, "Hasło", 10.0, 50.0);
        pwd.password = true;
        pwd.text_value = Some("sekret".into());
        pwd.focused = true;

        let mut hidden = node(3, AtspiRole::Button, "Ukryty", 10.0, 120.0);
        hidden.showing = false;

        let view = build_view(
            77,
            "Ustawienia".into(),
            false,
            &[
                node(1, AtspiRole::Button, "Zapisz", 10.0, 10.0),
                pwd,
                hidden,
                node(4, AtspiRole::Button, "Wypchnij", 140.0, 10.0),
            ],
            true,
        );

        let mut nodes = [node(1, AtspiRole::DocumentWeb, "", 0.0, 0.0), node(2, AtspiRole::PasswordText, "", 0.0, 0.0)];
        nodes[0].focused = true;
        assert_eq!(focused(&nodes[..1], false).0, Focus::Unknown, "the field inside the page was not reached");
        assert_eq!(focused(&nodes[..1], true).0, Focus::Field);
        (nodes[1].focused, nodes[1].password) = (true, true);
        assert_eq!(focused(&nodes, true), (Focus::Secret, Some(2)));

        assert_eq!(view.things.len(), 3);
        assert!(view.things[1].secure);
        assert_eq!(view.things[1].value, Value::None);
        assert_eq!(judge::choose(&view, &Intent::Click { name: "Zapisz".into() }), Some(Choice::Do(0)));
        assert_eq!(
            judge::choose(&view, &Intent::Type { text: "abc".into(), field: None }),
            Some(Choice::Refuse(Refusal::Password))
        );
        assert_eq!(judge::risky(&view, 2), Some(Kind::Other));
    }

    #[test]
    fn maps_wayland_dual_monitor_coordinates_and_polish_keysyms() {
        let streams = vec![
            (10, (0, 0), (1920, 1080)),
            (11, (1920, 0), (2560, 1440)),
        ];
        assert_eq!(select_stream_point(100.0, 200.0, &streams), Ok((10, 100.0, 200.0)));
        assert_eq!(select_stream_point(2120.0, 300.0, &streams), Ok((11, 200.0, 300.0)));
        assert!(select_stream_point(9999.0, 9999.0, &streams).is_err());

        assert_eq!(x11_keysym("return"), Some(0xFF0D));
        assert_eq!(x11_keysym("escape"), Some(0xFF1B));
        assert_eq!(char_to_keysym('a'), b'a' as u32);
        assert_eq!(char_to_keysym('ą'), 0x0100_0105);
        assert_eq!(char_to_keysym('Ż'), 0x0100_017B);
    }
}
