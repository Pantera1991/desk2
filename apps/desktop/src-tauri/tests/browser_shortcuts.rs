//! Keyboard editing shortcuts in the built-in browser on macOS:
//! Cmd+A, Cmd+C, Cmd+V, Cmd+X, Cmd+Z, Cmd+Shift+Z, and Ctrl+A (beginning of line)
//! in both a child browser page (`WKWebView`) and Desk's address bar (`main` `WKWebView`).
//!
//! Boots an offscreen Accessory Tauri app with Desk's real `desk_lib::menu(app, false)`
//! without activating the app or modifying the owner's system clipboard.

#[cfg(not(target_os = "macos"))]
fn main() {}

#[cfg(target_os = "macos")]
mod window;

#[cfg(target_os = "macos")]
fn main() {
    if std::env::var_os(mac::PORT).is_some() {
        mac::app();
    } else if window::allowed("browser_shortcuts") {
        mac::run();
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use desk_lib::{native_browser as pages, preview::Bounds};
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{class, msg_send};
    use objc2_app_kit::{NSEvent, NSEventModifierFlags as M, NSEventType};
    use objc2_foundation::{NSPoint, NSString};
    use std::io::{BufRead, BufReader, Write};
    use std::net::{TcpListener, TcpStream};
    use std::process::{Command, Stdio};
    use std::sync::mpsc;
    use std::time::{Duration, Instant};
    use tauri::webview::WebviewBuilder;
    use tauri::window::WindowBuilder;
    use tauri::{AppHandle, Listener, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl};

    pub const PORT: &str = "DESK_SHORTCUTS_TEST_PORT";
    const PATIENCE: Duration = Duration::from_secs(60);

    fn html_page(title: &str, input_id: &str) -> String {
        format!(
            r#"<!doctype html><meta charset="utf-8"><title>{title}</title>
            <input id="{input_id}" type="text" value="" style="width:300px;height:30px">
            <script>
              const el = document.getElementById('{input_id}');
              window.__events = [];
              for (const ev of ['copy', 'cut', 'paste']) {{
                el.addEventListener(ev, (e) => {{
                  window.__events.push(ev);
                  // Never touch the owner's real clipboard during automated tests.
                  e.preventDefault();
                }});
              }}
              window.__prep = (text) => {{
                el.focus();
                el.value = text;
                el.setSelectionRange(el.value.length, el.value.length);
                window.__events = [];
                return el.value;
              }};
              window.__edit = (extra) => {{
                el.focus();
                el.setSelectionRange(el.value.length, el.value.length);
                document.execCommand('insertText', false, extra);
                return el.value;
              }};
              window.__state = () => JSON.stringify({{
                value: el.value,
                start: el.selectionStart,
                end: el.selectionEnd,
                events: window.__events,
              }});
            </script>"#
        )
    }

    fn answer(mut stream: TcpStream) {
        let mut lines = BufReader::new(stream.try_clone().unwrap()).lines().map_while(Result::ok);
        let target = lines.next().and_then(|l| l.split(' ').nth(1).map(str::to_string)).unwrap_or_default();
        let body = match target.as_str() {
            // With a mockup of an agent: a frame with no origin of its own, which tells what is selected in its field.
            "/desk" => html_page("Desk", "address") + r#"
                <iframe id="mockup" sandbox="allow-scripts" srcdoc="<input id='f' value='in the mockup'><script>
                  const f = document.getElementById('f');
                  onmessage = () => { f.focus(); f.setSelectionRange(3, 3); };
                  setInterval(() => parent.postMessage([document.activeElement === f, f.selectionStart, f.selectionEnd], '*'), 30);
                </script>"></iframe>
                <script>
                  window.addEventListener('message', (e) => { window.__mockup = e.data; });
                  window.__into = () => { const m = document.getElementById('mockup'); m.focus(); m.contentWindow.postMessage('go', '*'); return 'ok'; };
                </script>"#,
            _ => html_page("Site", "field"),
        };
        let _ = write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
    }

    fn eval_webview(app: &AppHandle, label: &str, script: &str) -> String {
        let wv = app.get_webview(label).expect("webview exists");
        let (tx, rx) = mpsc::channel();
        wv.eval_with_callback(script, move |out| {
            let _ = tx.send(out);
        })
        .unwrap();
        let raw = rx.recv_timeout(Duration::from_secs(5)).expect("eval reply");
        serde_json::from_str::<String>(&raw).unwrap_or(raw)
    }

    fn wait_ready(app: &AppHandle, label: &str) {
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(15) {
            if let Some(wv) = app.get_webview(label) {
                let (tx, rx) = mpsc::channel();
                if wv.eval_with_callback("typeof window.__prep === 'function' ? 'yes' : 'no'", move |out| {
                    let _ = tx.send(out);
                })
                .is_ok()
                    && rx.recv_timeout(Duration::from_secs(2)).is_ok_and(|s| s.contains("yes"))
                {
                    return;
                }
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        panic!("{label} never became ready");
    }

    fn focus_webview(app: &AppHandle, label: &str) {
        let (tx, rx) = mpsc::channel();
        let app_c = app.clone();
        let label_s = label.to_string();
        app.run_on_main_thread(move || {
            if label_s == "main" {
                if let Some(wv) = app_c.get_webview("main") {
                    let _ = wv.with_webview(|view| unsafe {
                        let Some(v) = view.inner().cast::<AnyObject>().as_ref() else { return };
                        let Some(win): Option<Retained<AnyObject>> = msg_send![v, window] else { return };
                        let _: Bool = msg_send![&*win, makeFirstResponder: v];
                    });
                }
            } else {
                let _ = pages::native_browser_activate_tab(app_c.clone(), label_s);
            }
            let _ = tx.send(());
        })
        .unwrap();
        rx.recv_timeout(Duration::from_secs(5)).unwrap();
    }

    /// Finds the enabled NSMenuItem in `menu` whose keyEquivalent + modifierMask matches `(chars_no_mod, flags)`
    /// (the exact AppKit match rule used by NSMenu::performKeyEquivalent:).
    unsafe fn find_matching_menu_action(menu: &AnyObject, chars_no_mod: &str, flags: M) -> Option<objc2::runtime::Sel> {
        unsafe {
            let items: Retained<AnyObject> = msg_send![menu, itemArray];
            let count: usize = msg_send![&*items, count];
            let want_mods = flags & (M::Command | M::Shift | M::Option | M::Control);
            for i in 0..count {
                let item: Retained<AnyObject> = msg_send![&*items, objectAtIndex: i];
                let sub: Option<Retained<AnyObject>> = msg_send![&*item, submenu];
                if let Some(sub) = sub {
                    if let Some(sel) = find_matching_menu_action(&sub, chars_no_mod, flags) {
                        return Some(sel);
                    }
                }
                let enabled: Bool = msg_send![&*item, isEnabled];
                if !enabled.as_bool() {
                    continue;
                }
                let ke: Retained<NSString> = msg_send![&*item, keyEquivalent];
                let mask: M = msg_send![&*item, keyEquivalentModifierMask];
                let item_mods = mask & (M::Command | M::Shift | M::Option | M::Control);
                if ke.to_string() == chars_no_mod && item_mods == want_mods {
                    let action: Option<objc2::runtime::Sel> = msg_send![&*item, action];
                    if action.is_some() {
                        return action;
                    }
                }
            }
            None
        }
    }

    /// Sends a real macOS keyDown NSEvent:
    /// - For menu shortcuts (`menu_shortcut = true`), resolves the matching action in Desk's real
    ///   `NSApp.mainMenu` and dispatches it down `win.firstResponder`'s responder chain (equivalent to
    ///   `NSApp.sendAction:to:nil` when Desk is key, without activating the offscreen Accessory test app).
    /// - For non-menu keys (`menu_shortcut = false`, e.g. Ctrl+A), dispatches `keyDown:` directly to `firstResponder`.
    fn send_key(app: &AppHandle, chars: &str, chars_no_mod: &str, flags: M, key_code: u16, menu_shortcut: bool) -> bool {
        let (tx, rx) = mpsc::channel();
        let app_c = app.clone();
        let chars = chars.to_string();
        let chars_no_mod = chars_no_mod.to_string();
        app.run_on_main_thread(move || {
            let handled = unsafe {
                let win = app_c.get_window("main").unwrap().ns_window().unwrap().cast::<AnyObject>();
                let win_num: isize = msg_send![win, windowNumber];
                if menu_shortcut {
                    let ns_app: Retained<AnyObject> = msg_send![class!(NSApplication), sharedApplication];
                    let menu: Option<Retained<AnyObject>> = msg_send![&*ns_app, mainMenu];
                    let menu = menu.expect("Desk macOS mainMenu installed");
                    let Some(action) = find_matching_menu_action(&menu, &chars_no_mod, flags) else {
                        let _ = tx.send(false);
                        return;
                    };
                    // Walk the window's responder chain starting from firstResponder, then window itself.
                    let mut cur: Option<Retained<AnyObject>> = msg_send![win, firstResponder];
                    let mut sent = false;
                    while let Some(r) = cur {
                        let responds: Bool = msg_send![&*r, respondsToSelector: action];
                        if responds.as_bool() {
                            let ok: Bool = msg_send![&*ns_app, sendAction: action, to: &*r, from: std::ptr::null::<AnyObject>()];
                            sent = ok.as_bool();
                            break;
                        }
                        cur = msg_send![&*r, nextResponder];
                    }
                    if !sent {
                        let responds: Bool = msg_send![win, respondsToSelector: action];
                        if responds.as_bool() {
                            let ok: Bool = msg_send![&*ns_app, sendAction: action, to: win, from: std::ptr::null::<AnyObject>()];
                            sent = ok.as_bool();
                        }
                    }
                    sent
                } else {
                    let ev: Option<Retained<NSEvent>> = msg_send![
                        class!(NSEvent),
                        keyEventWithType: NSEventType::KeyDown,
                        location: NSPoint::new(10.0, 10.0),
                        modifierFlags: flags,
                        timestamp: 0.0f64,
                        windowNumber: win_num,
                        context: std::ptr::null::<AnyObject>(),
                        characters: &*NSString::from_str(&chars),
                        charactersIgnoringModifiers: &*NSString::from_str(&chars_no_mod),
                        isARepeat: Bool::NO,
                        keyCode: key_code
                    ];
                    let ev = ev.expect("NSEvent created");
                    let fr: Option<Retained<AnyObject>> = msg_send![win, firstResponder];
                    if let Some(fr) = fr {
                        let _: () = msg_send![&*fr, keyDown: &*ev];
                        true
                    } else {
                        false
                    }
                }
            };
            let _ = tx.send(handled);
        })
        .unwrap();
        rx.recv_timeout(Duration::from_secs(5)).unwrap()
    }

    fn wait_state(app: &AppHandle, label: &str, what: &str, pred: impl Fn(&serde_json::Value) -> bool) -> serde_json::Value {
        let start = Instant::now();
        let mut last = serde_json::Value::Null;
        while start.elapsed() < Duration::from_secs(5) {
            let raw = eval_webview(app, label, "window.__state()");
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
                if pred(&v) {
                    return v;
                }
                last = v;
            }
            std::thread::sleep(Duration::from_millis(40));
        }
        panic!("{label}: {what} did not take effect (last state: {last})");
    }

    fn wait_undo_manager(app: &AppHandle, label: &str, want_redo: bool) {
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(5) {
            let (tx, rx) = mpsc::channel();
            let app_c = app.clone();
            let label_s = label.to_string();
            let _ = app.run_on_main_thread(move || {
                let ready = unsafe {
                    if let Some(wv) = app_c.get_webview(&label_s) {
                        let (tx2, rx2) = mpsc::channel();
                        let _ = wv.with_webview(move |view| {
                            let ok = view.inner().cast::<AnyObject>().as_ref().is_some_and(|v| {
                                let um: Option<Retained<AnyObject>> = msg_send![v, undoManager];
                                um.is_some_and(|u| {
                                    let b: Bool = if want_redo {
                                        msg_send![&*u, canRedo]
                                    } else {
                                        msg_send![&*u, canUndo]
                                    };
                                    b.as_bool()
                                })
                            });
                            let _ = tx2.send(ok);
                        });
                        rx2.try_recv().unwrap_or(false)
                    } else {
                        false
                    }
                };
                let _ = tx.send(ready);
            });
            if rx.recv_timeout(Duration::from_secs(2)).unwrap_or(false) {
                return;
            }
            std::thread::sleep(Duration::from_millis(30));
        }
        panic!("{label}: undoManager canRedo={want_redo} never became true");
    }

    /// `other`: the page or field that must not notice any of it.
    fn verify_target(app: &AppHandle, target_name: &str, webview_label: &str, activate_arg: &str, other: &str) {
        eval_webview(app, other, "window.__prep('of the other')");
        focus_webview(app, activate_arg);
        assert_eq!(eval_webview(app, webview_label, "window.__prep('hello world')"), "hello world");

        // 1. Cmd+A selects all text (0..11).
        assert!(send_key(app, "a", "a", M::Command, 0, true), "{target_name}: Cmd+A menu item missing");
        wait_state(app, webview_label, "Cmd+A selectAll", |v| v["start"] == 0 && v["end"] == 11);

        // 2. Cmd+C / Cmd+X / Cmd+V deliver copy / cut / paste to the focused input.
        assert!(send_key(app, "c", "c", M::Command, 8, true), "{target_name}: Cmd+C menu item missing");
        wait_state(app, webview_label, "Cmd+C copy", |v| v["events"].as_array().is_some_and(|a| a.iter().any(|x| x == "copy")));

        assert!(send_key(app, "x", "x", M::Command, 7, true), "{target_name}: Cmd+X menu item missing");
        wait_state(app, webview_label, "Cmd+X cut", |v| v["events"].as_array().is_some_and(|a| a.iter().any(|x| x == "cut")));

        assert!(send_key(app, "v", "v", M::Command, 9, true), "{target_name}: Cmd+V menu item missing");
        wait_state(app, webview_label, "Cmd+V paste", |v| v["events"].as_array().is_some_and(|a| a.iter().any(|x| x == "paste")));

        // 3. Cmd+Z (Undo) and Cmd+Shift+Z (Redo) revert and restore text edits.
        assert_eq!(eval_webview(app, webview_label, "window.__edit('!')"), "hello world!");
        wait_undo_manager(app, webview_label, false);
        assert!(send_key(app, "z", "z", M::Command, 6, true), "{target_name}: Cmd+Z menu item missing");
        wait_state(app, webview_label, "Cmd+Z undo", |v| v["value"] == "hello world");

        wait_undo_manager(app, webview_label, true);
        assert!(send_key(app, "Z", "Z", M::Command | M::Shift, 6, true), "{target_name}: Cmd+Shift+Z menu item missing");
        wait_state(app, webview_label, "Cmd+Shift+Z redo", |v| v["value"] == "hello world!");

        // 4. Ctrl+A moves caret to start of line (0..0) like Safari/Chrome on macOS, NOT select-all.
        assert_eq!(eval_webview(app, webview_label, "window.__prep('hello world')"), "hello world");
        assert!(send_key(app, "\x01", "a", M::Control, 0, false), "{target_name}: Ctrl+A dispatch failed");
        wait_state(app, webview_label, "Ctrl+A moveToBeginningOfLine", |v| v["start"] == 0 && v["end"] == 0);

        let untouched: serde_json::Value = serde_json::from_str(&eval_webview(app, other, "window.__state()")).unwrap();
        let same = untouched["value"] == "of the other" && untouched["start"] == untouched["end"] && untouched["events"] == serde_json::json!([]);
        assert!(same, "{target_name}: a shortcut also reached {other}: {untouched}");

        println!("PASS {target_name}");
    }

    /// Puts Cmd+A into the queue of the app, where the monitor of mac_keys.rs meets it as it does a real press.
    fn press_cmd_a(app: &AppHandle, window: &str, repeat: bool) {
        let (app_c, window) = (app.clone(), window.to_string());
        app.run_on_main_thread(move || unsafe {
            let win = app_c.get_window(&window).unwrap().ns_window().unwrap().cast::<AnyObject>();
            let win_num: isize = msg_send![win, windowNumber];
            let ev: Option<Retained<NSEvent>> = msg_send![
                class!(NSEvent),
                keyEventWithType: NSEventType::KeyDown,
                location: NSPoint::new(10.0, 10.0),
                modifierFlags: M::Command,
                timestamp: 0.0f64,
                windowNumber: win_num,
                context: std::ptr::null::<AnyObject>(),
                characters: &*NSString::from_str("a"),
                charactersIgnoringModifiers: &*NSString::from_str("a"),
                isARepeat: Bool::new(repeat),
                keyCode: 0u16
            ];
            let ns_app: Retained<AnyObject> = msg_send![class!(NSApplication), sharedApplication];
            let _: () = msg_send![&*ns_app, postEvent: &*ev.expect("NSEvent created"), atStart: Bool::NO];
        })
        .unwrap();
    }

    /// Desk's page is told of a press once, and only when the keyboard is in it.
    fn verify_route(app: &AppHandle, tab_id: &str) {
        WindowBuilder::new(app, "picker").position(-1200.0, 950.0).inner_size(200.0, 100.0).focused(false).build().unwrap();
        desk_lib::mac_keys::install(app, Default::default());
        let (tx, told) = mpsc::channel();
        app.listen_any("shortcut", move |e| drop(tx.send(e.payload().to_string())));
        let after = |window: &str, repeat: bool| {
            press_cmd_a(app, window, repeat);
            std::thread::sleep(Duration::from_millis(500));
            told.try_iter().collect::<Vec<_>>()
        };
        focus_webview(app, "main");
        assert_eq!(after("main", false), ["\"selectAll\""], "one press in Desk's page is one Select All");
        assert_eq!(after("main", true), [""; 0], "a key held down is still one press");
        assert_eq!(after("picker", false), [""; 0], "another window keeps its Cmd+A");
        focus_webview(app, tab_id);
        assert_eq!(after("main", false), [""; 0], "a browser page keeps its Cmd+A");
        println!("PASS route");

        // A frame that Desk's page cannot reach into.
        focus_webview(app, "main");
        eval_webview(app, "main", "window.__prep('of Desk')");
        eval_webview(app, "main", "window.__into()");
        let mockup = |want: &str| {
            let start = Instant::now();
            loop {
                let got = eval_webview(app, "main", "JSON.stringify(window.__mockup ?? null)");
                if got == want {
                    return;
                }
                assert!(start.elapsed() < Duration::from_secs(5), "the mockup says {got}, not {want}");
                std::thread::sleep(Duration::from_millis(40));
            }
        };
        mockup("[true,3,3]");
        pages::native_select_all(app.clone());
        mockup("[true,0,13]");
        println!("PASS frame");
    }

    pub fn app() {
        let port: u16 = std::env::var(PORT).unwrap().parse().unwrap();
        let desk_url = Url::parse(&format!("http://127.0.0.1:{port}/desk")).unwrap();
        let site_url = format!("http://127.0.0.1:{port}/site");

        let mut app = tauri::Builder::default().activate_ignoring_other_apps(false)
            .menu(|app| desk_lib::menu(app, false))
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        app.set_activation_policy(tauri::ActivationPolicy::Accessory);
        let win = WindowBuilder::new(&app, "main")
            .position(-1200.0, 200.0)
            .inner_size(900.0, 700.0)
            .decorations(false)
            .focused(false)
            .build()
            .unwrap();
        win.add_child(
            WebviewBuilder::new("main", WebviewUrl::External(desk_url)).focused(false),
            LogicalPosition::new(0.0, 0.0),
            LogicalSize::new(900.0, 120.0),
        )
        .unwrap();

        let handle = app.handle().clone();
        std::thread::spawn(move || {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                wait_ready(&handle, "main");
                pages::stand(&handle, Some(Bounds { x: 0.0, y: 120.0, width: 900.0, height: 580.0 }));
                let snap = pages::native_browser_open_tab(handle.clone(), Some("desk".into()), Some(site_url), Some(true)).unwrap();
                let tab_id = snap.active_tab_id.expect("tab opened");
                let tab_label = format!("desk-browser-tab-{}", tab_id.trim_start_matches('t'));
                wait_ready(&handle, &tab_label);

                verify_target(&handle, "browser page", &tab_label, &tab_id, "main");
                verify_target(&handle, "address bar", "main", "main", &tab_label);
                verify_route(&handle, &tab_id);
            }));
            match result {
                Ok(()) => {
                    println!("ALL_PASS");
                    handle.exit(0);
                }
                Err(payload) => {
                    let msg = payload
                        .downcast_ref::<String>()
                        .map(String::as_str)
                        .or_else(|| payload.downcast_ref::<&str>().copied())
                        .unwrap_or("panic");
                    eprintln!("FAILED: {msg}");
                    handle.exit(1);
                }
            }
        });
        app.run(|_, _| {});
    }

    pub fn run() {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for stream in server.incoming().flatten() {
                std::thread::spawn(move || answer(stream));
            }
        });
        let home = tempfile::tempdir().unwrap();
        let mut child = Command::new(std::env::current_exe().unwrap())
            .env(PORT, port.to_string())
            .env("CFFIXED_USER_HOME", home.path())
            .env("HOME", home.path())
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let start = Instant::now();
        let status = loop {
            if let Some(st) = child.try_wait().unwrap() {
                break st;
            }
            if start.elapsed() > PATIENCE {
                let _ = child.kill();
                let _ = child.wait();
                panic!("browser_shortcuts timed out after {PATIENCE:?}");
            }
            std::thread::sleep(Duration::from_millis(50));
        };
        let out = child.wait_with_output().unwrap();
        let stdout = String::from_utf8_lossy(&out.stdout);
        let stderr = String::from_utf8_lossy(&out.stderr);
        eprint!("{stdout}{stderr}");
        assert!(status.success() && stdout.contains("ALL_PASS"), "browser_shortcuts failed");
    }
}
