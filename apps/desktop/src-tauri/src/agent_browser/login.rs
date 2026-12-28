//! Signing in to a site in a normal Chrome or Brave window, for sites that refuse the built-in browser (Google).
//!
//! Only the person starts it. The window has no DevTools, so sites see an ordinary browser, and it has a folder
//! of its own for every browser session of Desk. When the person is done, the window closes and a hidden start
//! of the same folder reads the cookies of that one site, which go to the session that asked.
//! Cookie values are never logged and never reach Desk's page.

use super::bring;
use super::profiles;
#[cfg(test)]
use super::process;
use super::{Running, cdp, ensure_agent_browser_path, find_background_engine, reserve};
use crate::browser::{self, Browser};
use crate::{env, layout, native_browser};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tauri::webview::cookie::{Cookie, SameSite, time::OffsetDateTime};
use url::Url;

#[derive(Clone, Copy, PartialEq)]
enum Step {
    Idle,
    Open,
    Done,
    Cancelled,
}

static STEP: Mutex<Step> = Mutex::new(Step::Idle);

fn step() -> MutexGuard<'static, Step> {
    STEP.lock().unwrap_or_else(|e| e.into_inner())
}

/// One sign-in at a time. Over when this is dropped.
struct Turn;

impl Turn {
    fn take() -> Result<Self, String> {
        let mut step = step();
        if *step != Step::Idle {
            return Err(tr!("Okno logowania jest już otwarte.", "The sign-in window is already open.").into());
        }
        *step = Step::Open;
        Ok(Self)
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        *step() = Step::Idle;
    }
}

fn is_google(url: &Url) -> bool {
    url.host_str().is_some_and(|h| h == "google.com" || h.ends_with(".google.com"))
}

/// Where the window opens. A step in the middle of a Google sign-in belongs to the browser that began it.
fn start_address(url: &Url) -> String {
    if url.host_str() == Some("accounts.google.com") { "https://accounts.google.com/".into() } else { url.to_string() }
}

/// The page to show after the sign-in: "this browser is not secure" would only say the same again.
fn next_address(url: &Url) -> String {
    if url.host_str() != Some("accounts.google.com") || !url.path().contains("rejected") {
        return url.to_string();
    }
    // Any page can link to this address, so it may lead only to Google itself.
    url.query_pairs()
        .filter(|(key, _)| key == "continue")
        .find_map(|(_, value)| Url::parse(&value).ok().filter(|to| to.scheme() == "https" && is_google(to)))
        .map_or_else(|| "https://myaccount.google.com/".into(), String::from)
}

/// The cookies that a browser would send to these addresses are taken, nothing else.
fn cookie_addresses(url: &Url) -> Vec<String> {
    let mut out = vec![url.to_string()];
    if let Ok(root) = url.join("/") {
        out.push(root.to_string());
    }
    if is_google(url) {
        out.extend(["https://accounts.google.com/", "https://www.google.com/", "https://myaccount.google.com/"].map(String::from));
    }
    out
}

/// A cookie as Chromium's DevTools describes it. None for one that the built-in browser cannot keep.
pub(super) fn cookie(raw: &Value) -> Option<Cookie<'static>> {
    let text = |key: &str| raw[key].as_str().filter(|s| !s.contains(char::is_control)).map(str::to_string);
    let (name, value, domain, path) = (text("name")?, text("value")?, text("domain")?, text("path")?);
    if name.is_empty() || domain.trim_matches('.').is_empty() || !path.starts_with('/') || !raw["partitionKey"].is_null() {
        return None;
    }
    // The leading dot means "subdomains too". The library drops one dot, and the cookie would stay on one host.
    let domain = if domain.starts_with('.') { format!(".{domain}") } else { domain };
    let mut cookie = Cookie::build((name, value)).domain(domain).path(path);
    // On a Mac even "secure: no" makes a cookie secure, so a flag is set only when it is on.
    if raw["secure"] == true {
        cookie = cookie.secure(true);
    }
    if raw["httpOnly"] == true {
        cookie = cookie.http_only(true);
    }
    cookie = match raw["sameSite"].as_str() {
        Some("Strict") => cookie.same_site(SameSite::Strict),
        Some("Lax") => cookie.same_site(SameSite::Lax),
        _ => cookie,
    };
    if let Some(at) = raw["expires"].as_f64().filter(|at| *at > 0.0) {
        cookie = cookie.expires(OffsetDateTime::from_unix_timestamp(at as i64).ok()?);
    }
    Some(cookie.build())
}

fn folder_name(browser: &Browser, session: &str) -> String {
    let key = native_browser::storage_session(session);
    let engine = browser::id_of(browser).replace('-', "_");
    format!("{engine}-{}", key.replace(':', "_"))
}

/// The folder of the window. Regular sessions share the owner's folder; bots stay isolated.
fn folder(support: &Path, browser: &Browser, session: &str) -> Result<PathBuf, String> {
    let name = folder_name(browser, session);
    let dir = ensure_agent_browser_path(support, &["login", &name]).map_err(|e| e.to_string())?;
    std::path::absolute(dir).map_err(|e| e.to_string())
}

fn login_engine(support: &Path, pref: &str, session: &str) -> Option<Browser> {
    #[cfg(target_os = "macos")]
    if matches!(pref, "" | "auto" | "system" | "chrome")
        && let Some(chrome) = browser::find_exact("chrome")
        && support.join("agent-browser/login").join(folder_name(&chrome, session))
            .join("Default/Preferences").is_file()
    {
        // Keep the sign-ins of an existing Chrome login window with Chrome.
        return Some(chrome);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (support, session);
    find_background_engine(pref)
}

/// A hidden start of the folder, only to read the cookies for `addresses`.
fn read(browser: Browser, profile: &Path, addresses: &[String]) -> Result<Vec<Cookie<'static>>, String> {
    let port = reserve(0)?.local_addr().map_err(|e| e.to_string())?.port();
    let running = Running::start_to_read(browser, profile, port)?;
    let list = ask(running, port, "Network.getCookies", json!({ "urls": addresses }))?;
    Ok(list.iter().filter_map(cookie).collect())
}

/// Asks a hidden browser for cookies, as its DevTools describe them, and closes it.
pub(super) fn ask(mut running: Running, port: u16, method: &str, params: Value) -> Result<Vec<Value>, String> {
    let browser_name = running.browser.name;
    let found = (|| {
        let start = Instant::now();
        let ws = loop {
            if !running.alive()? {
                return Err(tr!(
                    format!("{browser_name} zamknęła się przed odczytaniem logowań. Spróbuj jeszcze raz."),
                    format!("{browser_name} exited before reading sign-ins. Try again.")
                ));
            }
            match cdp::list_tabs_with_ws(port) {
                Ok(tabs) => {
                    if let Some((_, ws)) = tabs.into_iter().next() {
                        break ws;
                    }
                }
                Err(_) if start.elapsed() <= Duration::from_secs(15) => {}
                Err(e) => return Err(e),
            }
            if start.elapsed() > Duration::from_secs(15) {
                return Err(tr!(
                    format!("{browser_name} nie otworzyła karty w tle, żeby odczytać logowania. Spróbuj jeszcze raz."),
                    format!("{browser_name} did not open a background tab to read sign-ins. Try again.")
                ));
            }
            std::thread::sleep(Duration::from_millis(100));
        };
        tauri::async_runtime::block_on(cdp::cdp_call_batch_with_timeout(
            port,
            &ws,
            vec![(method, params)],
            Duration::from_secs(30),
        ))
    })();
    let stopped = running.stop();
    let found = found?;
    stopped?;
    Ok(found.first().and_then(|r| r["cookies"].as_array()).cloned().unwrap_or_default())
}

/// Deletes what the sign-in windows of a storage session keep, so the next one starts signed out.
pub(super) fn forget(support: &Path, session: &str) -> Result<(), String> {
    let _turn = Turn::take()?;
    let key = native_browser::storage_session(session);
    let isolated = native_browser::is_isolated_session(&key);
    let target = key.replace(':', "_");
    let root = ensure_agent_browser_path(support, &["login"]).map_err(|e| e.to_string())?;
    for entry in std::fs::read_dir(root).map_err(|e| e.to_string())?.flatten() {
        // "<browser>-<session>", see `folder`. A link is not a folder here, so it is left alone.
        let ours = entry.file_name().to_str().and_then(|name| name.split_once('-')).is_some_and(|(_, of)| {
            if isolated {
                of == target
            } else {
                !of.starts_with("bot_") && !of.starts_with("profile_")
            }
        });
        if ours && entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            std::fs::remove_dir_all(entry.path()).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WaitResult {
    /// The user clicked Done (or closed the window after interacting with it).
    Finished,
    /// The user cancelled in Desk.
    Cancelled,
    /// The browser process exited on its own immediately after launch before the user could sign in.
    ExitedEarly,
}

const EARLY_EXIT_WINDOW: Duration = Duration::from_secs(2);

fn classify_exit(elapsed: Duration, user_step: Step) -> WaitResult {
    match user_step {
        Step::Cancelled => WaitResult::Cancelled,
        Step::Done => WaitResult::Finished,
        _ if elapsed < EARLY_EXIT_WINDOW => WaitResult::ExitedEarly,
        _ => WaitResult::Finished,
    }
}

/// Returns when the person is done, cancelled, or the browser window exited immediately on its own.
fn wait(running: &mut Running) -> Result<WaitResult, String> {
    let started = Instant::now();
    loop {
        if !running.alive()? {
            return Ok(classify_exit(started.elapsed(), *step()));
        }
        let now = *step();
        if now != Step::Open {
            running.quit()?;
            return Ok(if now == Step::Done { WaitResult::Finished } else { WaitResult::Cancelled });
        }
        std::thread::sleep(Duration::from_millis(150));
    }
}

fn sign_in(app: &AppHandle, tab: &str) -> Result<bool, String> {
    let (session, address) = native_browser::address(tab)?;
    let url = Url::parse(&address).map_err(|e| e.to_string())?;
    let _turn = Turn::take()?;
    let support = env::support_dir();
    let pref = layout::load(&layout::desk2_path(&support)).browser;
    let browser = login_engine(&support, &pref, &session).ok_or_else(|| {
        tr!("Do logowania potrzebna jest przeglądarka Chrome albo Brave.", "Signing in needs Chrome or Brave.").to_string()
    })?;
    let browser_name = browser.name;
    let profile = folder(&support, &browser, &session)?;
    profiles::check_source_unlocked(&profile, "Default", browser_name).map_err(|_| {
        tr!(
            format!("Poprzednie okno logowania {browser_name} jest jeszcze otwarte. Zamknij je i spróbuj jeszcze raz."),
            format!("A previous {browser_name} sign-in window is still open. Close it and try again.")
        )
    })?;
    let mut running = Running::start_page(browser.clone(), &profile, &start_address(&url))?;
    match wait(&mut running)? {
        WaitResult::Cancelled => return Ok(false),
        WaitResult::ExitedEarly => {
            return Err(tr!(
                format!("Okno {browser_name} zamknęło się samo przed zakończeniem logowania. Zamknij pozostałe okna tej przeglądarki i spróbuj jeszcze raz."),
                format!("The {browser_name} window closed on its own before sign-in finished. Close remaining windows of that browser and try again.")
            ));
        }
        WaitResult::Finished => {}
    }
    let cookies = bring::active_dated(
        read(browser, &profile, &cookie_addresses(&url))?,
        OffsetDateTime::now_utc(),
    );
    if cookies.is_empty() {
        return Err(tr!("Ta strona nie zapisała logowania. Spróbuj jeszcze raz.", "The site saved no sign-in. Try again.").into());
    }
    #[cfg(target_os = "macos")]
    {
        let stored = native_browser::fill_session(app, &session, false, cookies)?;
        if stored == 0 {
            return Err(tr!(
                "Przeglądarka Deska nie mogła zapisać ciasteczek logowania z tej strony.",
                "Desk's browser could not save the sign-in cookies from this site."
            )
            .into());
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        native_browser::add_cookies(app, tab, cookies)?;
    }
    native_browser::navigate(app, tab, &next_address(&url))?;
    Ok(true)
}

/// Opens the page of a tab in Chrome or Brave and waits there for the person. True: the tab is signed in now.
#[tauri::command]
pub(crate) async fn browser_login(app: AppHandle, tab_id: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || sign_in(&app, &tab_id)).await.map_err(|e| e.to_string())?
}

/// The person is done in the window, or gives up (`ok: false`).
#[tauri::command]
pub(crate) fn browser_login_end(ok: bool) {
    let mut step = step();
    if *step == Step::Open {
        *step = if ok { Step::Done } else { Step::Cancelled };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn a_cookie_keeps_its_reach_and_only_the_flags_that_are_on() {
        let raw = json!({"name": "SID", "value": "a=b", "domain": ".google.com", "path": "/", "expires": 2000000000.5, "secure": true, "httpOnly": true, "sameSite": "Lax"});
        let wide = cookie(&raw).unwrap();
        // What the web view gets: with the dot, so for every subdomain.
        assert_eq!((wide.domain(), wide.value(), wide.path()), (Some(".google.com"), "a=b", Some("/")));
        assert_eq!((wide.secure(), wide.http_only(), wide.same_site()), (Some(true), Some(true), Some(SameSite::Lax)));
        assert_eq!(wide.expires_datetime().unwrap().unix_timestamp(), 2000000000);

        let one = cookie(&json!({"name": "s", "value": "", "domain": "shop.example", "path": "/", "expires": -1, "secure": false, "httpOnly": false})).unwrap();
        assert_eq!((one.domain(), one.secure(), one.http_only(), one.expires()), (Some("shop.example"), None, None, None));
    }

    #[test]
    fn a_cookie_the_web_view_cannot_keep_is_left_out() {
        let good = json!({"name": "s", "value": "1", "domain": "shop.example", "path": "/"});
        assert!(cookie(&good).is_some());
        for (key, bad) in [("name", json!("")), ("domain", json!(".")), ("path", json!("x")), ("value", json!("a\nb")), ("partitionKey", json!({"topLevelSite": "https://a.example"}))] {
            let mut raw = good.clone();
            raw[key] = bad;
            assert!(cookie(&raw).is_none(), "{key}");
        }
    }

    #[test]
    fn only_the_site_of_the_page_is_asked_for() {
        assert_eq!(cookie_addresses(&url("https://shop.example/a/b?c=1")), ["https://shop.example/a/b?c=1", "https://shop.example/"]);
        assert!(cookie_addresses(&url("https://mail.google.com/")).contains(&"https://accounts.google.com/".to_string()));
        assert!(!is_google(&url("https://notgoogle.com/")));
        assert!(!is_google(&url("https://google.com.shop.example/")));
    }

    #[test]
    fn a_refused_google_sign_in_goes_on_to_the_page_it_was_for() {
        let refused = url("https://accounts.google.com/v3/signin/rejected?continue=https%3A%2F%2Fmail.google.com%2Fmail&rrk=46");
        assert_eq!(start_address(&refused), "https://accounts.google.com/");
        assert_eq!(next_address(&refused), "https://mail.google.com/mail");
        for bad in ["javascript:1", "https://evil.example/", "https://google.com@evil.example/", "http://mail.google.com/"] {
            let refused = url(&format!("https://accounts.google.com/v3/signin/rejected?continue={bad}"));
            assert_eq!(next_address(&refused), "https://myaccount.google.com/", "{bad}");
        }
        let consent = url("https://accounts.google.com/o/oauth2/auth?client_id=1");
        assert_eq!(next_address(&consent), consent.as_str());
        let shop = url("https://shop.example/login");
        assert_eq!((start_address(&shop), next_address(&shop)), (shop.to_string(), shop.to_string()));
    }

    #[test]
    fn signing_out_forgets_the_windows_of_that_session_only() {
        let t = tempfile::tempdir().unwrap();
        let root = ensure_agent_browser_path(t.path(), &["login"]).unwrap();
        for name in ["chrome-desk", "brave-desk", "chrome-bot_my-desk"] {
            std::fs::create_dir(root.join(name)).unwrap();
        }
        // Another test may hold the only turn for a moment.
        while forget(t.path(), "desk").is_err() {
            std::thread::sleep(Duration::from_millis(5));
        }
        let left: Vec<_> = std::fs::read_dir(&root).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(left, ["chrome-bot_my-desk"]);
    }

    #[test]
    fn detects_premature_login_window_exit_separately_from_user_completion() {
        assert_eq!(classify_exit(Duration::from_millis(300), Step::Open), WaitResult::ExitedEarly);
        assert_eq!(classify_exit(Duration::from_millis(300), Step::Done), WaitResult::Finished);
        assert_eq!(classify_exit(Duration::from_millis(300), Step::Cancelled), WaitResult::Cancelled);
        assert_eq!(classify_exit(Duration::from_secs(5), Step::Open), WaitResult::Finished);
    }

    #[test]
    fn one_sign_in_at_a_time() {
        let turn = loop {
            match Turn::take() {
                Ok(turn) => break turn,
                Err(_) => std::thread::sleep(Duration::from_millis(5)),
            }
        };
        assert!(Turn::take().is_err());
        browser_login_end(false);
        assert!(*step() == Step::Cancelled);
        browser_login_end(true);
        assert!(*step() == Step::Cancelled, "the first answer counts");
        drop(turn);
        browser_login_end(true);
        assert!(*step() == Step::Idle);
    }

    /// Needs Chrome or Brave. Runs hidden, on a site of this test and in a folder of this test.
    #[test]
    #[ignore = "starts the installed browser"]
    fn cookies_survive_the_window_also_those_without_a_date() {
        use std::io::{Read, Write};
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let site = format!("http://127.0.0.1:{}/login", server.local_addr().unwrap().port());
        std::thread::spawn(move || {
            for stream in server.incoming() {
                let mut stream = stream.unwrap();
                let _ = stream.read(&mut [0; 4096]);
                let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nSet-Cookie: kept=1; Max-Age=9999; HttpOnly\r\nSet-Cookie: visit=2; Path=/\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
            }
        });
        let dir = tempfile::tempdir().unwrap();
        let browser = process::test_headless_engine();
        let mut window = Running::start_page_hidden(browser.clone(), dir.path(), &site).unwrap();
        std::thread::sleep(Duration::from_secs(4));
        window.quit().unwrap();
        let mut found: Vec<_> = read(browser, dir.path(), &cookie_addresses(&url(&site))).unwrap().iter().map(|c| (c.name().to_string(), c.value().to_string(), c.http_only())).collect();
        found.sort();
        assert_eq!(found, [("kept".into(), "1".into(), Some(true)), ("visit".into(), "2".into(), None)]);
        assert!(process::devtools_active_port(dir.path()).is_none_or(|(port, _)| process::endpoint(port).is_none()));
    }
}
