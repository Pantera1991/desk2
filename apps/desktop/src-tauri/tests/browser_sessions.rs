//! Integration test for per-session browser isolation with shared owner sign-in (macOS WKWebView).
//!
//! Verifies in a real offscreen Accessory Tauri app:
//! 1. Two sessions in the same project (`seschat:proj-claude-0` & `seschat:proj-claude-1`) work
//!    concurrently on different pages, clicking buttons and navigating back/forward:
//!    - Neither sees, switches to, navigates, or closes the other's tabs.
//!    - Each keeps its own active tab, history, and DOM state.
//!    - Background session never switches the on-screen session/tab or steals keyboard focus from
//!      Desk (`main`) or from an owner-focused tab in the visible session.
//!    - Both regular sessions share the owner's login cookie (without copying cookies), while an
//!      owner-opened tab in Session 0 cannot be hijacked or closed by Session 0's agent.
//! 2. Manager (`seschat:proj-lead`) and its sub-session (`seschat:proj-sub-1`) work concurrently
//!    with complete tab and control isolation while sharing owner sign-in.
//! 3. A bot (`bot:isolated-worker`) stays isolated in both tabs and login cookies.

#[cfg(target_os = "macos")]
mod window;

fn main() {
    #[cfg(target_os = "macos")]
    {
        if std::env::var_os(mac::PORT).is_some() {
            mac::app();
        } else if window::allowed("browser_sessions") {
            mac::run();
        }
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use desk_lib::browser_tool;
    use desk_lib::native_browser as pages;
    use desk_lib::preview::Bounds;
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use serde_json::{Value, json};
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::process::{Command, Stdio};
    use std::sync::mpsc;
    use std::time::{Duration, Instant};
    use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl};
    use tauri::webview::WebviewBuilder;
    use tauri::window::WindowBuilder;

    pub const PORT: &str = "DESK_BROWSER_SESSIONS_TEST_PORT";
    const PATIENCE: Duration = Duration::from_secs(90);

    fn read_http_request(stream: &mut TcpStream) -> (String, String) {
        let mut buf = [0u8; 8192];
        let n = stream.read(&mut buf).unwrap_or(0);
        let req = String::from_utf8_lossy(&buf[..n]);
        let path = req
            .lines()
            .next()
            .and_then(|l| l.split_whitespace().nth(1))
            .unwrap_or("/")
            .to_string();
        let cookies = req
            .lines()
            .filter_map(|line| {
                let (k, v) = line.split_once(':')?;
                k.trim().eq_ignore_ascii_case("cookie").then(|| v.trim().to_string())
            })
            .collect::<Vec<_>>()
            .join("; ");
        (path, cookies)
    }

    fn answer(mut stream: TcpStream) {
        let (path, cookies) = read_http_request(&mut stream);
        let auth = if cookies.contains("owner_auth=ok") { "SIGNED_IN" } else { "ANON" };
        let (extra_header, body) = match path.as_str() {
            "/desk" => (
                "",
                r#"<!doctype html><meta charset="utf-8"><title>Desk</title>
                <textarea id="chat"></textarea>"#.to_string(),
            ),
            "/login" => (
                "Set-Cookie: owner_auth=ok; Path=/; Max-Age=3600\r\n",
                r#"<!doctype html><meta charset="utf-8"><title>Login OK</title>
                <main>Logged in as owner</main>"#.to_string(),
            ),
            "/alpha-one" => (
                "",
                format!(
                    r#"<!doctype html><meta charset="utf-8"><title>Alpha Page 1</title>
                    <main>
                      <p id="marker">ALPHA-ONE</p>
                      <p id="auth">AUTH:{auth}</p>
                      <button id="btn-a" onclick="const n = Number(this.dataset.n||0)+1; this.dataset.n=n; document.getElementById('out').textContent='A:'+n;">Action A</button>
                      <a id="next-a" href="/alpha-two">Next Alpha</a>
                      <pre id="out">A:0</pre>
                    </main>"#
                ),
            ),
            "/alpha-two" => (
                "",
                format!(
                    r#"<!doctype html><meta charset="utf-8"><title>Alpha Page 2</title>
                    <main><p id="marker">ALPHA-TWO</p><p id="auth">AUTH:{auth}</p></main>"#
                ),
            ),
            "/beta-one" => (
                "",
                format!(
                    r#"<!doctype html><meta charset="utf-8"><title>Beta Page 1</title>
                    <main>
                      <p id="marker">BETA-ONE</p>
                      <p id="auth">AUTH:{auth}</p>
                      <button id="btn-b" onclick="const n = Number(this.dataset.n||0)+1; this.dataset.n=n; document.getElementById('out').textContent='B:'+n;">Action B</button>
                      <pre id="out">B:0</pre>
                    </main>"#
                ),
            ),
            "/beta-two" => (
                "",
                format!(
                    r#"<!doctype html><meta charset="utf-8"><title>Beta Page 2</title>
                    <main><p id="marker">BETA-TWO</p><p id="auth">AUTH:{auth}</p></main>"#
                ),
            ),
            "/mgr-main" => (
                "",
                format!(
                    r#"<!doctype html><meta charset="utf-8"><title>Manager Page</title>
                    <main>
                      <p id="marker">MANAGER-ONLY</p>
                      <p id="auth">AUTH:{auth}</p>
                      <button onclick="document.getElementById('out').textContent='MGR:clicked';">Manager Click</button>
                      <pre id="out">MGR:0</pre>
                    </main>"#
                ),
            ),
            "/sub-task" => (
                "",
                format!(
                    r#"<!doctype html><meta charset="utf-8"><title>Subsession Page</title>
                    <main>
                      <p id="marker">SUB-ONLY</p>
                      <p id="auth">AUTH:{auth}</p>
                      <button onclick="document.getElementById('out').textContent='SUB:clicked';">Sub Click</button>
                      <pre id="out">SUB:0</pre>
                    </main>"#
                ),
            ),
            "/owner-read" => (
                "",
                r#"<!doctype html><meta charset="utf-8"><title>Owner Manual Tab</title>
                <main><p>OWNER-READING</p><input id="owner-input" aria-label="Owner input"></main>"#.to_string(),
            ),
            "/bot-check" => (
                "",
                format!(
                    r#"<!doctype html><meta charset="utf-8"><title>Bot Check</title>
                    <main><p id="marker">BOT-ONLY</p><p id="auth">AUTH:{auth}</p></main>"#
                ),
            ),
            // Signs in long after it has loaded, with a cookie that has no date.
            "/late-login" => (
                "",
                r#"<!doctype html><meta charset="utf-8"><title>Late</title><main><p id="late">WAITING</p></main>
                <script>setTimeout(() => { document.cookie = "owner_auth=ok; path=/"; document.getElementById("late").textContent = "LATE-IN"; }, 1200)</script>"#.to_string(),
            ),
            _ => ("", "<!doctype html><title>404</title>".to_string()),
        };
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n{extra_header}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let _ = stream.write_all(response.as_bytes());
    }

    fn first_responder_label(app: &AppHandle) -> String {
        let (tx, rx) = mpsc::channel();
        let handle = app.clone();
        app.run_on_main_thread(move || {
            let window = handle.get_window("main").unwrap();
            let ns_win = window.ns_window().unwrap();
            let mut views: Vec<(String, usize)> = Vec::new();
            for (label, wv) in handle.webviews() {
                let (ptx, prx) = mpsc::channel();
                if wv.with_webview(move |v| { let _ = ptx.send(v.inner() as usize); }).is_ok()
                    && let Ok(ptr) = prx.try_recv()
                {
                    views.push((label, ptr));
                }
            }
            let who = unsafe {
                let win = ns_win.cast::<AnyObject>().as_ref().unwrap();
                let mut cur: Option<Retained<AnyObject>> = msg_send![win, firstResponder];
                let mut found = "none".to_string();
                while let Some(at) = cur {
                    let ptr = Retained::as_ptr(&at) as usize;
                    if let Some((label, _)) = views.iter().find(|(_, p)| *p == ptr) {
                        found = label.clone();
                        break;
                    }
                    let is_view: objc2::runtime::Bool = msg_send![&*at, isKindOfClass: class!(NSView)];
                    cur = if is_view.as_bool() { msg_send![&*at, superview] } else { None };
                }
                found
            };
            let _ = tx.send(who);
        })
        .unwrap();
        rx.recv_timeout(Duration::from_secs(5)).unwrap()
    }

    fn focus_main(app: &AppHandle) {
        let (tx, rx) = mpsc::channel();
        let handle = app.clone();
        app.run_on_main_thread(move || {
            if let Some(wv) = handle.get_webview("main") {
                let _ = wv.set_focus();
            }
            let _ = tx.send(());
        })
        .unwrap();
        rx.recv_timeout(Duration::from_secs(5)).unwrap();
    }

    fn try_step(app: &AppHandle, chat: &str, args: Value) -> Result<String, String> {
        let checked = browser_tool::pressed(app, chat, &args)?;
        let res = browser_tool::run(app, chat, &args, &checked)?;
        Ok(res["text"].as_str().unwrap_or("").to_string())
    }

    fn step(app: &AppHandle, chat: &str, args: Value) -> String {
        try_step(app, chat, args.clone()).unwrap_or_else(|e| panic!("browser_tool ({chat}) {args} failed: {e}"))
    }

    fn first_tab_id(tabs_output: &str) -> String {
        tabs_output
            .lines()
            .find_map(|line| {
                let trimmed = line.trim();
                trimmed.starts_with('t').then(|| trimmed.split_whitespace().next().unwrap().to_string())
            })
            .unwrap_or_else(|| panic!("no tab id found in:\n{tabs_output}"))
    }

    fn check(failures: &mut Vec<String>, cond: bool, msg: impl Into<String>) {
        let msg = msg.into();
        if cond {
            println!("PASS {msg}");
        } else {
            println!("FAIL {msg}");
            failures.push(msg);
        }
    }

    pub fn app() {
        let port: u16 = std::env::var(PORT).unwrap().parse().unwrap();
        let base = format!("http://127.0.0.1:{port}");
        let mut app = tauri::Builder::default().activate_ignoring_other_apps(false)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        app.set_activation_policy(tauri::ActivationPolicy::Accessory);

        let window = WindowBuilder::new(&app, "main")
            .position(-900.0, 200.0)
            .inner_size(900.0, 700.0)
            .decorations(false)
            .focused(false)
            .build()
            .unwrap();
        window
            .add_child(
                WebviewBuilder::new("main", WebviewUrl::External(Url::parse(&format!("{base}/desk")).unwrap())).focused(false),
                LogicalPosition::new(0.0, 0.0),
                LogicalSize::new(450.0, 700.0),
            )
            .unwrap();

        let handle = app.handle().clone();
        std::thread::spawn(move || {
            let mut failures = Vec::new();
            std::thread::sleep(Duration::from_millis(250));

            pages::stand(&handle, Some(Bounds { x: 450.0, y: 0.0, width: 450.0, height: 700.0 }));

            let s0 = "seschat:acme-claude-0";
            let s1 = "seschat:acme-claude-1";
            let s0_browser = browser_tool::session_of(s0);
            let s1_browser = browser_tool::session_of(s1);
            check(&mut failures, s0_browser != s1_browser, format!("same-project sessions have distinct browsers: {s0_browser} vs {s1_browser}"));

            // Owner signs in once (in Session 0's browser -> shared owner store).
            pages::native_browser_select_session(handle.clone(), s0_browser.clone(), None).unwrap();
            step(&handle, s0, json!({ "action": "open", "url": format!("{base}/login") }));
            focus_main(&handle);

            // ── Scenario 1: Two sessions in the same project work CONCURRENTLY ──
            let (res_a, res_b) = std::thread::scope(|scope| {
                let h0 = handle.clone();
                let b0 = base.clone();
                let t0 = scope.spawn(move || {
                    step(&h0, s0, json!({ "action": "open", "url": format!("{b0}/alpha-one") }));
                    let click = step(&h0, s0, json!({ "action": "click", "text": "Action A" }));
                    let read1 = step(&h0, s0, json!({ "action": "read" }));
                    step(&h0, s0, json!({ "action": "open", "url": format!("{b0}/alpha-two") }));
                    let at2 = step(&h0, s0, json!({ "action": "read" }));
                    step(&h0, s0, json!({ "action": "back" }));
                    let back = step(&h0, s0, json!({ "action": "read" }));
                    let tabs = step(&h0, s0, json!({ "action": "tabs" }));
                    (click, read1, at2, back, tabs)
                });

                let h1 = handle.clone();
                let b1 = base.clone();
                let t1 = scope.spawn(move || {
                    step(&h1, s1, json!({ "action": "open", "url": format!("{b1}/beta-one") }));
                    let click = step(&h1, s1, json!({ "action": "click", "text": "Action B" }));
                    let read1 = step(&h1, s1, json!({ "action": "read" }));
                    step(&h1, s1, json!({ "action": "open", "url": format!("{b1}/beta-two"), "newTab": true }));
                    let read2 = step(&h1, s1, json!({ "action": "read" }));
                    let tabs = step(&h1, s1, json!({ "action": "tabs" }));
                    (click, read1, read2, tabs)
                });

                (t0.join().unwrap(), t1.join().unwrap())
            });

            let (_click_a, read_a1, read_a2, back_a, tabs_a) = res_a;
            let (_click_b, read_b1, read_b2, tabs_b) = res_b;

            check(&mut failures, read_a1.contains("ALPHA-ONE") && read_a1.contains("A:1"), format!("s0 clicked Action A on /alpha-one: {read_a1}"));
            check(&mut failures, read_a1.contains("AUTH:SIGNED_IN"), format!("s0 sees shared owner login: {read_a1}"));
            check(&mut failures, read_a2.contains("ALPHA-TWO"), format!("s0 navigated to /alpha-two: {read_a2}"));
            check(&mut failures, back_a.contains("ALPHA-ONE"), format!("s0 kept its own back history: {back_a}"));

            check(&mut failures, read_b1.contains("BETA-ONE") && read_b1.contains("B:1"), format!("s1 clicked Action B on /beta-one: {read_b1}"));
            check(&mut failures, read_b1.contains("AUTH:SIGNED_IN"), format!("s1 sees shared owner login without re-login: {read_b1}"));
            check(&mut failures, read_b2.contains("BETA-TWO"), format!("s1 opened its own second tab /beta-two: {read_b2}"));

            check(&mut failures, tabs_a.contains("/alpha-one") && !tabs_a.contains("/beta-one"), format!("s0 tabs exclude s1:\n{tabs_a}"));
            check(&mut failures, tabs_b.contains("/beta-one") && !tabs_b.contains("/alpha-one"), format!("s1 tabs exclude s0:\n{tabs_b}"));

            // Cross-session switch and close MUST fail.
            let tab_a = first_tab_id(&tabs_a);
            let tab_b = first_tab_id(&tabs_b);
            check(&mut failures, try_step(&handle, s0, json!({ "action": "switch", "tab": tab_b })).is_err(), "s0 cannot switch to s1 tab");
            check(&mut failures, try_step(&handle, s1, json!({ "action": "switch", "tab": tab_a })).is_err(), "s1 cannot switch to s0 tab");
            check(&mut failures, try_step(&handle, s0, json!({ "action": "close", "tab": tab_b })).is_err(), "s0 cannot close s1 tab");

            // On-screen session and focus stayed untouched on s0 and `main`.
            let snap = pages::native_browser_state();
            check(&mut failures, snap.active_session == s0_browser, format!("on-screen session stayed {s0_browser}, got {}", snap.active_session));
            check(&mut failures, snap.tabs.iter().all(|t| t.session_id == s0_browser), "snapshot tabs belong only to on-screen session");
            let fr = first_responder_label(&handle);
            check(&mut failures, fr == "main", format!("concurrent s0/s1 kept keyboard focus on main, got {fr}"));

            // Owner opens a manual tab in s0 and focuses it: s1 working in background + s0 agent opening
            // a new tab must NEVER steal focus or replace the owner's on-screen tab.
            let owner_snap = pages::native_browser_open_tab(
                handle.clone(),
                Some(s0_browser.clone()),
                Some(format!("{base}/owner-read")),
                Some(true),
            )
            .unwrap();
            let owner_tab = owner_snap.active_tab_id.clone().unwrap();
            let owner_label = format!("desk-browser-tab-{}", owner_tab.trim_start_matches('t'));
            std::thread::sleep(Duration::from_millis(200));
            check(&mut failures, first_responder_label(&handle) == owner_label, "owner manual tab holds keyboard focus");

            step(&handle, s1, json!({ "action": "open", "url": format!("{base}/beta-one") }));
            step(&handle, s1, json!({ "action": "click", "text": "Action B" }));
            step(&handle, s0, json!({ "action": "open", "url": format!("{base}/alpha-two"), "newTab": true }));
            std::thread::sleep(Duration::from_millis(120));

            let snap_after = pages::native_browser_state();
            check(&mut failures, snap_after.active_session == s0_browser, "owner session stayed active on screen");
            check(&mut failures, snap_after.active_tab_id.as_deref() == Some(owner_tab.as_str()), "owner manual tab stayed on screen");
            check(&mut failures, first_responder_label(&handle) == owner_label, "owner manual tab kept keyboard focus during concurrent agent steps");
            check(&mut failures, try_step(&handle, s0, json!({ "action": "close", "tab": owner_tab })).is_err(), "s0 agent cannot close owner's manual tab");

            // ── Scenario 2: Manager + Manager sub-session work CONCURRENTLY ──
            let mgr = "seschat:acme-lead";
            let sub = "seschat:acme-sub-1";
            let (mgr_res, sub_res) = std::thread::scope(|scope| {
                let hm = handle.clone();
                let bm = base.clone();
                let tm = scope.spawn(move || {
                    step(&hm, mgr, json!({ "action": "open", "url": format!("{bm}/mgr-main") }));
                    step(&hm, mgr, json!({ "action": "click", "text": "Manager Click" }));
                    let read = step(&hm, mgr, json!({ "action": "read" }));
                    let tabs = step(&hm, mgr, json!({ "action": "tabs" }));
                    (read, tabs)
                });
                let hs = handle.clone();
                let bs = base.clone();
                let ts = scope.spawn(move || {
                    step(&hs, sub, json!({ "action": "open", "url": format!("{bs}/sub-task") }));
                    step(&hs, sub, json!({ "action": "click", "text": "Sub Click" }));
                    let read = step(&hs, sub, json!({ "action": "read" }));
                    let tabs = step(&hs, sub, json!({ "action": "tabs" }));
                    (read, tabs)
                });
                (tm.join().unwrap(), ts.join().unwrap())
            });
            check(&mut failures, mgr_res.0.contains("MANAGER-ONLY") && mgr_res.0.contains("MGR:clicked") && mgr_res.0.contains("AUTH:SIGNED_IN"), format!("manager worked with shared login: {}", mgr_res.0));
            check(&mut failures, sub_res.0.contains("SUB-ONLY") && sub_res.0.contains("SUB:clicked") && sub_res.0.contains("AUTH:SIGNED_IN"), format!("sub-session worked with shared login: {}", sub_res.0));
            check(&mut failures, mgr_res.1.contains("/mgr-main") && !mgr_res.1.contains("/sub-task") && !mgr_res.1.contains("/alpha-one"), format!("manager tabs isolated:\n{}", mgr_res.1));
            check(&mut failures, sub_res.1.contains("/sub-task") && !sub_res.1.contains("/mgr-main") && !sub_res.1.contains("/alpha-one"), format!("sub-session tabs isolated:\n{}", sub_res.1));
            let mgr_tab = first_tab_id(&mgr_res.1);
            let sub_tab = first_tab_id(&sub_res.1);
            check(&mut failures, try_step(&handle, mgr, json!({ "action": "switch", "tab": sub_tab })).is_err(), "manager cannot switch to sub-session tab");
            check(&mut failures, try_step(&handle, sub, json!({ "action": "switch", "tab": mgr_tab })).is_err(), "sub-session cannot switch to manager tab");

            // ── Scenario 3: Bot stays isolated in BOTH tabs and login cookies ──
            let bot = "bot:isolated-worker";
            step(&handle, bot, json!({ "action": "open", "url": format!("{base}/bot-check") }));
            let bot_read = step(&handle, bot, json!({ "action": "read" }));
            let bot_tabs = step(&handle, bot, json!({ "action": "tabs" }));
            check(&mut failures, bot_read.contains("BOT-ONLY") && bot_read.contains("AUTH:ANON"), format!("bot does not see owner login cookie: {bot_read}"));
            check(&mut failures, bot_tabs.contains("/bot-check") && !bot_tabs.contains("/alpha-one") && !bot_tabs.contains("/mgr-main"), format!("bot tabs isolated:\n{bot_tabs}"));

            // Still on s0's owner tab with focus intact after Manager, sub-session, and bot all worked!
            let final_snap = pages::native_browser_state();
            check(&mut failures, final_snap.active_session == s0_browser, "s0 remained active after manager, sub-session, and bot");
            check(&mut failures, final_snap.active_tab_id.as_deref() == Some(owner_tab.as_str()), "owner tab remained active after manager, sub-session, and bot");
            check(&mut failures, first_responder_label(&handle) == owner_label, "owner keyboard focus remained intact");

            // ── Scenario 4: in the channel of the team the bot is the same bot ──
            let in_team = "bot-team:isolated-worker";
            step(&handle, in_team, json!({ "action": "open", "url": format!("{base}/bot-check"), "newTab": true }));
            let team_read = step(&handle, in_team, json!({ "action": "read" }));
            check(&mut failures, team_read.contains("AUTH:ANON"), format!("bot in the team does not see owner login cookie: {team_read}"));

            // ── Scenario 5: a session ends, and the next one gets its name ──
            browser_tool::session_closed(&handle, "acme-claude-0");
            let left = pages::native_browser_state();
            check(&mut failures, left.tabs.iter().map(|t| &t.id).eq([&owner_tab]), format!("only the page of the person stays: {:?}", left.tabs.iter().map(|t| &t.url).collect::<Vec<_>>()));
            check(&mut failures, try_step(&handle, s0, json!({ "action": "read" })).is_err(), "the next agent does not start in the page of the person");
            let of_sub = step(&handle, s1, json!({ "action": "tabs" }));
            check(&mut failures, of_sub.contains("/beta-one"), format!("the other session keeps its tabs:\n{of_sub}"));

            // ── Scenario 6: a deleted bot takes its sign-ins along, the owner's stay ──
            step(&handle, bot, json!({ "action": "open", "url": format!("{base}/login") }));
            step(&handle, bot, json!({ "action": "open", "url": format!("{base}/bot-check") }));
            check(&mut failures, step(&handle, bot, json!({ "action": "read" })).contains("AUTH:SIGNED_IN"), "bot has its own sign-in");
            pages::forget_bot(&handle, "isolated-worker").unwrap();
            check(&mut failures, step(&handle, bot, json!({ "action": "tabs" })).contains("No tabs"), "a deleted bot has no tabs");
            step(&handle, bot, json!({ "action": "open", "url": format!("{base}/bot-check") }));
            check(&mut failures, step(&handle, bot, json!({ "action": "read" })).contains("AUTH:ANON"), "sign-in of a deleted bot is gone");
            // Closing a tab prolongs such a cookie. It must not come back after the store was emptied.
            for round in 1..=4 {
                step(&handle, bot, json!({ "action": "open", "url": format!("{base}/late-login") }));
                step(&handle, bot, json!({ "action": "wait", "text": "LATE-IN" }));
                pages::forget_bot(&handle, "isolated-worker").unwrap();
                std::thread::sleep(Duration::from_millis(300));
                step(&handle, bot, json!({ "action": "open", "url": format!("{base}/bot-check") }));
                check(&mut failures, step(&handle, bot, json!({ "action": "read" })).contains("AUTH:ANON"), format!("a late sign-in of a deleted bot is gone ({round})"));
            }
            step(&handle, sub, json!({ "action": "open", "url": format!("{base}/sub-task") }));
            check(&mut failures, step(&handle, sub, json!({ "action": "read" })).contains("AUTH:SIGNED_IN"), "sign-in of the owner stays");

            println!("DONE failures={}", failures.len());
            handle.exit(if failures.is_empty() { 0 } else { 1 });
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
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();

        let out = child.stdout.take().unwrap();
        let reader = std::thread::spawn(move || {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                eprintln!("  {line}");
            }
        });

        let start = Instant::now();
        let status = loop {
            if let Some(status) = child.try_wait().unwrap() {
                break status;
            }
            if start.elapsed() > PATIENCE {
                let _ = child.kill();
                let _ = child.wait();
                panic!("browser_sessions test timed out after {PATIENCE:?}");
            }
            std::thread::sleep(Duration::from_millis(100));
        };
        let _ = reader.join();
        assert!(status.success(), "browser_sessions test failed (status: {status})");
    }
}
