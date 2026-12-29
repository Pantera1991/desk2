//! Extensions in the real browser of Desk, with a made-up extension from a folder and a made-up site.
//!
//! WebKit needs the main thread, so this file has a `main` of its own: it is the server of the site and starts itself
//! again as a small app with one window for every case. All data stays in a folder that is deleted at the end.
//!
//! `DESK_WINDOW_TESTS=1 DESK_TEST_EXTENSION=<path to a .appex> cargo test --test browser_extensions` tries only that
//! extension: it adds it, opens its popup and prints what the popup says.

#[cfg(not(target_os = "macos"))]
fn main() {}

#[cfg(target_os = "macos")]
mod window;

#[cfg(target_os = "macos")]
fn main() {
    if std::env::var_os(mac::APP).is_some() {
        mac::app();
    } else if window::allowed("browser_extensions") {
        mac::run();
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use desk_lib::browser_extensions::trial;
    use desk_lib::{native_browser as pages, preview::Bounds};
    use serde_json::Value;
    use std::io::{BufRead, BufReader, Write};
    use std::net::{TcpListener, TcpStream};
    use std::path::Path;
    use std::process::{Child, Command, Stdio};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};
    use tauri::AppHandle;

    pub const APP: &str = "DESK_TEST_EXTENSIONS_APP";
    const REAL: &str = "DESK_TEST_EXTENSION";
    const SESSION: &str = "extensions-test";
    const PATIENCE: Duration = Duration::from_secs(40);

    // ── The app ─────────────────────────────────────────────────────────────

    /// One window, almost all of it beside the screen. Says every change of its tabs and the answer to every order;
    /// ends when its input closes.
    pub fn app() {
        let mut app = tauri::Builder::default().activate_ignoring_other_apps(false).build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap();
        app.set_activation_policy(tauri::ActivationPolicy::Accessory);
        tauri::window::WindowBuilder::new(&app, "main")
            .position(-898.0, 200.0)
            .inner_size(900.0, 700.0)
            .decorations(false)
            .focused(false)
            .build()
            .unwrap();
        let handle = app.handle().clone();
        std::thread::spawn(move || {
            pages::stand(&handle, Some(Bounds { x: 0.0, y: 0.0, width: 900.0, height: 700.0 }));
            let of_tabs = handle.clone();
            std::thread::spawn(move || say_tabs(&of_tabs));
            for line in std::io::stdin().lines().map_while(Result::ok) {
                let (order, rest) = line.split_once(' ').unwrap_or((&line, ""));
                match obey(&handle, order, rest) {
                    Ok(said) => println!("{order}: {said}"),
                    Err(e) => println!("{order} failed: {e}"),
                }
            }
            handle.exit(0);
        });
        app.run(|_, _| {});
    }

    fn say_tabs(_app: &AppHandle) {
        let mut last = String::new();
        loop {
            let tabs = pages::native_browser_state().tabs;
            let line = tabs.iter().map(|t| format!("{}{}", t.url, if t.extended { "+" } else { "-" })).collect::<Vec<_>>().join(" ");
            if line != last {
                println!("tabs {line}");
                last = line;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    fn obey(app: &AppHandle, order: &str, rest: &str) -> Result<String, String> {
        let state = |text: Result<String, String>| -> Result<Value, String> { serde_json::from_str(&text?).map_err(|e| e.to_string()) };
        let first = || -> Result<String, String> { Ok(state(trial::state(app))?["added"][0]["id"].as_str().ok_or("nothing is added")?.to_string()) };
        let tab = || pages::native_browser_state().active_tab_id.ok_or_else(|| "no tab".to_string());
        match order {
            "open" => pages::native_browser_open_tab(app.clone(), Some(SESSION.into()), Some(rest.into()), Some(true)).map(|_| rest.into()),
            "open-bot" => pages::native_browser_open_tab(app.clone(), Some("bot:trial".into()), Some(rest.into()), Some(true)).map(|_| rest.into()),
            "open-in" | "agent-in" => {
                let (session, address) = rest.split_once(' ').ok_or("no address")?;
                if order == "agent-in" {
                    return trial::agent_opens(app, session, address);
                }
                pages::native_browser_open_tab(app.clone(), Some(session.into()), Some(address.into()), Some(true)).map(|_| address.into())
            }
            "go" => pages::native_browser_navigate(app.clone(), tab()?, rest.into()).map(|_| rest.into()),
            "back" => pages::native_browser_action(app.clone(), tab()?, "back".into()).map(|_| String::new()),
            "agent" => trial::agent_opens(app, SESSION, rest),
            "sees" => Ok(trial::agent_sees(SESSION).join(" ")),
            "state" => trial::state(app),
            "add" => trial::add(app, rest, true),
            "add-asking" => trial::add(app, rest, false),
            "set" => trial::set(app, &first()?, rest),
            "remove" => trial::remove(app, &first()?),
            "yes" | "no" => {
                let ask = state(trial::state(app))?["asks"][0]["id"].as_u64().ok_or("there is no question")?;
                trial::answer(app, ask, order == "yes")
            }
            "popup" => trial::popup(app, &first()?).map(|()| "open".into()),
            "in-popup" => trial::in_popup(app, rest),
            other => Err(format!("what is {other}?")),
        }
    }

    // ── The site and the extension ──────────────────────────────────────────

    #[derive(Clone, Default)]
    struct Log(Arc<Mutex<Vec<String>>>);

    impl Log {
        fn add(&self, line: String) {
            self.0.lock().unwrap().push(line);
        }
        fn all(&self) -> Vec<String> {
            self.0.lock().unwrap().clone()
        }
    }

    /// Every page says whether the extension got to it before its own script, and how far "back" goes.
    fn answer(mut stream: TcpStream, log: &Log) {
        let mut lines = BufReader::new(stream.try_clone().unwrap()).lines().map_while(Result::ok);
        let target = lines.next().and_then(|l| l.split(' ').nth(1).map(str::to_string)).unwrap_or_default();
        lines.by_ref().take_while(|l| !l.is_empty()).for_each(drop);
        let body = match target.split_once('?') {
            Some(("/say", said)) => {
                log.add(said.replace("%20", " "));
                String::new()
            }
            _ => "<title>page</title><script>
                const say = (line) => navigator.sendBeacon('/say?' + line);
                say(`${location.pathname} extension: ${!!document.documentElement.dataset.trial}, history: ${history.length}`);
                </script>".into(),
        };
        let _ = write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
    }

    fn site() -> (String, Log) {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let (address, log) = (format!("http://{}", server.local_addr().unwrap()), Log::default());
        let of_server = log.clone();
        std::thread::spawn(move || {
            for stream in server.incoming().flatten() {
                let log = of_server.clone();
                std::thread::spawn(move || answer(stream, &log));
            }
        });
        (address, log)
    }

    /// Marks every page and counts them in its own storage.
    fn write_extension(dir: &Path) {
        std::fs::create_dir_all(dir).unwrap();
        let file = |name: &str, text: &str| std::fs::write(dir.join(name), text).unwrap();
        file(
            "manifest.json",
            r#"{ "manifest_version": 3, "name": "Trial", "version": "1.0", "description": "Marks pages.",
                "background": { "service_worker": "background.js" },
                "action": { "default_title": "Trial", "default_popup": "popup.html" },
                "permissions": ["storage", "tabs", "nativeMessaging"], "host_permissions": ["http://127.0.0.1/*"],
                "content_scripts": [{ "matches": ["http://127.0.0.1/*"], "js": ["content.js"], "run_at": "document_start" }] }"#,
        );
        file(
            "background.js",
            "chrome.runtime.onMessage.addListener((m, sender, answer) => {
               (async () => {
                 const { count = 0 } = await chrome.storage.local.get('count');
                 await chrome.storage.local.set({ count: count + 1 });
                 // In memory only, as a password manager keeps an open vault.
                 const { vault = 'locked' } = await chrome.storage.session.get('vault');
                 answer({ count: count + 1, vault });
               })();
               return true;
             });",
        );
        file(
            "content.js",
            "document.documentElement.dataset.trial = 'here';
             chrome.runtime.sendMessage('count').then(({ count, vault }) => {
               new Image().src = `${location.origin}/say?${location.pathname} counted: ${count}`;
               new Image().src = `${location.origin}/say?${location.pathname} vault: ${vault}`;
             });",
        );
        file("popup.html", "<!doctype html><title>popup</title><body style='width:200px;height:100px'>Trial</body>");
        file("own.html", "<!doctype html><title>own</title><body>Own page</body>");
    }

    // ── The cases ───────────────────────────────────────────────────────────

    struct Running {
        child: Child,
        log: Log,
        /// The lines that a case has already waited for.
        seen: usize,
    }

    impl Running {
        fn start(home: &Path, log: &Log) -> Self {
            let mut child = Command::new(std::env::current_exe().unwrap())
                .env(APP, "1")
                // Where WebKit and Desk keep their data: never the folder of the person.
                .env("CFFIXED_USER_HOME", home)
                .env("HOME", home)
                .env("DESK_SUPPORT_DIR", home.join("desk"))
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            let (out, of_app) = (child.stdout.take().unwrap(), log.clone());
            std::thread::spawn(move || BufReader::new(out).lines().map_while(Result::ok).for_each(|line| of_app.add(line)));
            Self { child, log: log.clone(), seen: log.all().len() }
        }

        /// Gives an order; `expect` then looks only at what came after it.
        fn tell(&mut self, order: &str) -> &mut Self {
            self.seen = self.log.all().len();
            writeln!(self.child.stdin.as_mut().unwrap(), "{order}").unwrap();
            self
        }

        fn line(&self, what: &str, found: impl Fn(&str) -> bool) -> String {
            let start = Instant::now();
            loop {
                let all = self.log.all();
                if let Some(line) = all[self.seen..].iter().find(|l| found(l)) {
                    return line.clone();
                }
                assert!(start.elapsed() < PATIENCE, "{what}: it did not happen.\n{}", all.join("\n"));
                std::thread::sleep(Duration::from_millis(50));
            }
        }

        fn expect(&self, part: &str) -> &Self {
            self.line(part, |l| l.contains(part));
            self
        }

        fn expect_last_tabs(&self, line: &str) {
            let start = Instant::now();
            while self.log.all().iter().rfind(|l| l.starts_with("tabs ")).is_none_or(|l| l != line) {
                assert!(start.elapsed() < PATIENCE, "{line}: it did not happen.\n{}", self.log.all().join("\n"));
                std::thread::sleep(Duration::from_millis(50));
            }
        }

        fn quit(mut self) {
            drop(self.child.stdin.take());
            let start = Instant::now();
            while self.child.try_wait().unwrap().is_none() {
                assert!(start.elapsed() < PATIENCE, "the app does not quit");
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }

    impl Drop for Running {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }

    /// A folder for the data, the site, and the extension that is added in the way `add` says.
    fn with_extension(add: &str) -> (tempfile::TempDir, String, Log, Running) {
        let home = tempfile::tempdir().unwrap();
        let extension = home.path().join("trial");
        write_extension(&extension);
        let (site, log) = site();
        let mut app = Running::start(home.path(), &log);
        app.tell(&format!("{add} {}", extension.display())).expect(&format!("{add}: ")).expect("\"error\":null");
        (home, site, log, app)
    }

    /// It works on the pages of the person, also on the first one after a new start, and can be turned off.
    fn on_pages_of_the_person() {
        let (home, site, log, mut app) = with_extension("add");
        app.tell(&format!("open {site}/one")).expect("/one extension: true, history: 1").expect("/one counted: 1");
        app.quit();

        let mut app = Running::start(home.path(), &log);
        app.tell(&format!("open {site}/first")).expect("/first extension: true, history: 1").expect("/first counted: 2");
        app.tell(&format!("go {site}/next")).expect("/next extension: true, history: 2");
        app.tell("back").expect(&format!("tabs {site}/first+"));
        app.tell("set {\"enabled\":false}").expect("\"enabled\":false");
        app.tell(&format!("go {site}/off")).expect("/off extension: false");
        app.tell("set {\"enabled\":true}").expect("\"enabled\":true").expect("\"error\":null");
        app.tell(&format!("go {site}/on")).expect("/on extension: true");
        app.quit();
    }

    /// Pages of agents have no extensions until the person allows it, and lose them again.
    fn not_on_pages_of_agents() {
        let (_home, site, _, mut app) = with_extension("add");
        app.tell(&format!("open {site}/mine")).expect("/mine extension: true");
        app.tell(&format!("agent {site}/agent")).expect("/agent extension: false");
        app.tell("set {\"agentPages\":true}").expect("/agent extension: true");
        app.expect_last_tabs(&format!("tabs {site}/mine+ {site}/agent+"));
        app.tell("set {\"agentPages\":false}").expect("/agent extension: false");
        app.expect_last_tabs(&format!("tabs {site}/mine+ {site}/agent-"));
        app.quit();
    }

    /// Its popup knows the page in front. A page of its own opens for the person, and agents do not see it.
    fn popup_and_own_page() {
        let (_home, site, _, mut app) = with_extension("add");
        app.tell(&format!("open {site}/shop")).expect("/shop extension: true");
        app.tell("popup").expect("popup: open");
        let ask = "const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }); return tab.url;";
        let start = Instant::now();
        // The popup opens a moment after the press.
        while !app.tell(&format!("in-popup {ask}")).line("the popup", |l| l.starts_with("in-popup")).contains(&format!("{site}/shop")) {
            assert!(start.elapsed() < PATIENCE, "the popup does not know the page.\n{}", app.log.all().join("\n"));
            std::thread::sleep(Duration::from_millis(200));
        }
        // Another extension cannot pass for Bitwarden, whose copied password Desk would hand back.
        let pretend = "return await chrome.runtime.sendNativeMessage('com.bitwarden.desktop', { command: 'readFromClipboard' }).then(() => 'answered', () => 'refused');";
        app.tell(&format!("in-popup {pretend}")).expect("in-popup: refused");
        app.tell("in-popup const tab = await chrome.tabs.create({ url: chrome.runtime.getURL('own.html') }); return String(!!tab);").expect("in-popup: true");
        app.expect("tabs ").expect("/own.html+");
        let seen = app.tell("sees").line("what agents see", |l| l.starts_with("sees: "));
        assert_eq!(seen, format!("sees: {site}/shop"));
        // An address typed there gets a page of the web, and the page of the extension is gone.
        app.tell(&format!("go {site}/typed")).expect("/typed extension: true");
        app.expect_last_tabs(&format!("tabs {site}/shop+ {site}/typed+"));
        // WebKit does not load its page in a tab of the web, where agents could look at it.
        // Until it has refused, the tab still says the address it was sent to, so the look comes after the loading.
        app.tell("popup").expect("popup: open");
        let turn = "const active = async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]; const { id } = await active(); await chrome.tabs.update(id, { url: chrome.runtime.getURL('own.html') }).catch(() => {}); const moment = () => new Promise((done) => setTimeout(done, 1000)); await moment(); for (let i = 0; i < 15 && (await active()).status === 'loading'; i++) await moment(); return 'shows ' + (await active()).url;";
        let shows = loop {
            let line = app.tell(&format!("in-popup {turn}")).line("the popup", |l| l.starts_with("in-popup"));
            if line.contains("shows") {
                break line;
            }
            assert!(start.elapsed() < PATIENCE, "the popup does not open again.\n{}", app.log.all().join("\n"));
            std::thread::sleep(Duration::from_millis(200));
        };
        assert_eq!(shows, format!("in-popup: shows {site}/typed"));
        app.expect_last_tabs(&format!("tabs {site}/shop+ {site}/typed+"));
        let seen = app.tell("sees").line("what agents see", |l| l.starts_with("sees: "));
        assert_eq!(seen, format!("sees: {site}/shop {site}/typed"));
        app.quit();
    }

    /// Unlocked once, it is unlocked on the pages of the person in every session. The agents there get none of it.
    fn in_every_session() {
        let (_home, site, _, mut app) = with_extension("add");
        app.tell(&format!("open-in session:one {site}/one")).expect("/one extension: true").expect("/one vault: locked");
        app.tell("popup").expect("popup: open");
        let start = Instant::now();
        while !app.tell("in-popup await chrome.storage.session.set({ vault: 'open' }); return 'unlocked';").line("the popup", |l| l.starts_with("in-popup")).contains("unlocked") {
            assert!(start.elapsed() < PATIENCE, "the popup does not open.\n{}", app.log.all().join("\n"));
            std::thread::sleep(Duration::from_millis(200));
        }
        app.tell(&format!("open-in session:two {site}/two")).expect("/two extension: true").expect("/two vault: open");
        app.tell(&format!("open-in desk {site}/desk")).expect("/desk extension: true").expect("/desk vault: open");
        for session in ["session:one", "session:two", "bot:trial"] {
            app.tell(&format!("agent-in {session} {site}/agent")).expect("/agent extension: false");
        }
        app.quit();
    }

    /// Whatever is open in the browser of a bot is there for the bot, also when the person opened it.
    fn not_in_the_browser_of_a_bot() {
        let (_home, site, _, mut app) = with_extension("add");
        app.tell(&format!("open-bot {site}/bot")).expect("/bot extension: false");
        app.tell("set {\"agentPages\":true}").expect("/bot extension: true");
        app.quit();
    }

    /// In the "ask" mode nothing happens before the answer. Yes counts at once and after a new start; no until then.
    fn asks_first() {
        let (home, site, log, mut app) = with_extension("add-asking");
        app.tell(&format!("open {site}/ask")).expect("/ask extension: false");
        while !app.tell("state").line("the question", |l| l.starts_with("state: ")).contains("\"site\":\"127.0.0.1\"") {
            std::thread::sleep(Duration::from_millis(100));
        }
        app.tell("no").expect("\"asks\":[]");
        app.tell(&format!("go {site}/refused")).expect("/refused extension: false");
        app.tell("state").expect("\"asks\":[]");
        app.quit();

        let mut app = Running::start(home.path(), &log);
        app.tell(&format!("open {site}/again")).expect("/again extension: false");
        while !app.tell("state").line("the question", |l| l.starts_with("state: ")).contains("\"site\":\"127.0.0.1\"") {
            std::thread::sleep(Duration::from_millis(100));
        }
        // On the open page, without loading it again.
        app.tell("yes").expect("/again counted: 1");
        app.quit();

        let mut app = Running::start(home.path(), &log);
        app.tell(&format!("open {site}/later")).expect("/later extension: true");
        app.tell("state").expect("\"asks\":[]");
        app.quit();
    }

    /// Removing it deletes what it saved; without its file it says so.
    fn forgets_its_data() {
        let (home, site, _, mut app) = with_extension("add");
        app.tell(&format!("open {site}/a")).expect("/a counted: 1");
        app.tell(&format!("go {site}/b")).expect("/b counted: 2");
        app.tell("remove").expect("\"added\":[]");
        app.tell(&format!("go {site}/without")).expect("/without extension: false");
        // WebKit puts an added extension also on the page that is open, and that page would be counted before "/new".
        let elsewhere = site.replace("127.0.0.1", "localhost");
        app.tell(&format!("go {elsewhere}/elsewhere")).expect("/elsewhere extension: false");
        let folder = home.path().join("trial");
        app.tell(&format!("add {}", folder.display())).expect("\"error\":null");
        app.tell(&format!("go {site}/new")).expect("/new counted: 1");
        std::fs::remove_file(folder.join("manifest.json")).unwrap();
        app.tell("state").expect("manifest.json");
        app.quit();
    }

    /// An extension that is on this Mac, for example the real one of a password manager.
    fn real(path: &str) {
        let home = tempfile::tempdir().unwrap();
        let (site, log) = site();
        let mut app = Running::start(home.path(), &log);
        let added = app.tell(&format!("add {path}")).line("adding", |l| l.starts_with("add"));
        let mut state: Value = serde_json::from_str(added.strip_prefix("add: ").expect(&added)).unwrap();
        state["added"][0]["icon"] = Value::Bool(state["added"][0]["icon"].is_string());
        eprintln!("{}", state["added"]);
        assert!(state["added"][0]["error"].is_null());
        app.tell(&format!("open {site}/real")).expect("/real extension: ");
        app.tell("popup").expect("popup: open");
        let start = Instant::now();
        loop {
            let said = app.tell("in-popup return document.body.innerText.replace(/\\s+/g, ' ').trim();").line("the popup", |l| l.starts_with("in-popup"));
            if said.len() > 40 && said.starts_with("in-popup: ") {
                eprintln!("{said}");
                break;
            }
            assert!(start.elapsed() < PATIENCE, "the popup stays empty: {said}");
            std::thread::sleep(Duration::from_millis(300));
        }
        app.tell("remove").expect("\"added\":[]");
        app.quit();
    }

    pub fn run() {
        if let Ok(path) = std::env::var(REAL) {
            return real(&path);
        }
        if objc2::runtime::AnyClass::get(c"WKWebExtensionController").is_none() {
            return eprintln!("NOT RUN: this macOS has no extensions (15.4 is the first)");
        }
        let cases: [(&str, fn()); 7] = [
            ("pages of the person", on_pages_of_the_person),
            ("pages of agents", not_on_pages_of_agents),
            ("the browser of a bot", not_in_the_browser_of_a_bot),
            ("every session", in_every_session),
            ("the popup and a page of its own", popup_and_own_page),
            ("asking on every site", asks_first),
            ("removing", forgets_its_data),
        ];
        let running = cases.map(|(name, case)| (name, std::thread::spawn(case)));
        let failed = running.into_iter().map(|(name, case)| (name, case.join().is_ok())).inspect(|(name, ok)| eprintln!("{name}: {}", if *ok { "ok" } else { "FAILED" })).filter(|(_, ok)| !ok).count();
        std::process::exit(i32::from(failed > 0));
    }
}
