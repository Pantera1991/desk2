//! End-to-end integration tests for Part A items 7–18 (result truth & protocol contract).
//! All temporary project copies and screenshots live under `/Volumes/agents/build/front-silnik/tmp`
//! via `create_temp_dir` and are cleaned up automatically on drop.

use front_check::cdp::CdpBrowser;
use front_check::check::{CheckOptions, WarmSession};
use front_check::chrome::HeadlessChrome;
use front_check::config::FrontConfig;
use front_check::launch::RunningServer;
use front_check::map::{MapOptions, map_project};
use front_check::probe::{ProbeConfig, collect_view_findings, run_probe};
use front_check::sandbox::create_temp_dir;
use front_check::scripts::DETERMINISM_INIT_JS;
use front_check::types::{
    FrontDataMode, FrontEvent, FrontKind, FrontPhase, FrontProblemStatus, FrontProject,
    FrontReason, FrontRunScope, FrontSize, FrontStep, FrontStepAct, FrontViewStatus, VariantSpec,
    load_snapshot,
};
use std::fs;
use std::process::Command;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::RwLock;

fn run_git(dir: &std::path::Path, args: &[&str]) {
    let out = Command::new("git")
        .current_dir(dir)
        .args(args)
        .output()
        .expect("git command failed to spawn");
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
}

/// Items 7 & 15:
/// - Unchanged view preserves its open problem across checks (never falsely turns `ok`).
/// - Fixing the defect marks the problem `fixed` while keeping its last `places`, and updates
///   versioned `FrontShot` + `before`.
/// - Reintroducing the defect marks it `back`.
/// - Marking a problem `kept` keeps it `kept` and out of open problem count.
#[tokio::test]
async fn unchanged_view_keeps_problem_and_transitions_fixed_back_kept() {
    let app_dir = create_temp_dir("test-item7-").unwrap();
    let shots_dir = create_temp_dir("test-item7-shots-").unwrap();

    let broken_html = r#"<!doctype html>
<html><body>
  <h1>Gallery</h1>
  <img src="/does-not-exist.png" alt="Broken Hero" width="120" height="80">
</body></html>"#;
    let fixed_html = r#"<!doctype html>
<html><body>
  <h1>Gallery</h1>
  <p>All assets healthy now.</p>
</body></html>"#;

    fs::write(app_dir.path().join("index.html"), broken_html).unwrap();

    let mut map_opts = MapOptions::default();
    map_opts.save_screenshots_dir = Some(shots_dir.path().to_path_buf());
    let mapped = map_project(app_dir.path(), map_opts, None).await.unwrap();
    let mut map = mapped.map;

    assert_eq!(map.states.len(), 1);
    let view_id = map.views.keys().next().unwrap().clone();
    assert_eq!(map.views[&view_id].status, FrontViewStatus::Problem);
    let initial_shot = map.views[&view_id]
        .shot
        .clone()
        .expect("map with shots dir must produce FrontShot");
    let broken_prob = map
        .problems
        .values()
        .find(|p| p.kind == FrontKind::BrokenImage)
        .expect("expected BrokenImage problem during map")
        .clone();
    assert_eq!(broken_prob.status, FrontProblemStatus::New);
    // Item 14: Plain HTML broken image must NOT guess a source file!
    assert_eq!(broken_prob.file, None);
    assert_eq!(broken_prob.line, None);

    let mut session = WarmSession::start(map.project.clone(), None, Duration::from_secs(15), Some(1))
        .await
        .unwrap();

    // 1) Check with NO changes -> view is NOT re-probed, MUST KEEP `Problem` status & open problem!
    let mut check_opts = CheckOptions::default();
    check_opts.concurrency = Some(1);
    check_opts.save_screenshots_dir = Some(shots_dir.path().to_path_buf());
    check_opts.update_baseline = true;

    let r1 = session.check(&mut map, &check_opts, None).await.unwrap();
    assert_eq!(r1.run.phase, FrontPhase::Done);
    assert_eq!(r1.run.problems, 1, "unchanged problem must remain open");
    assert_eq!(map.views[&view_id].status, FrontViewStatus::Problem);
    assert_eq!(map.problems[&broken_prob.id].status, FrontProblemStatus::New);

    // 2) Fix the broken image -> problem transitions to `Fixed` (keeping its last `places`),
    //    view becomes `Ok` with `changed: true`, `before: Some(initial_shot)`, and new versioned `shot`.
    fs::write(app_dir.path().join("index.html"), fixed_html).unwrap();
    let r2 = session.check(&mut map, &check_opts, None).await.unwrap();
    assert_eq!(r2.run.phase, FrontPhase::Done);
    assert_eq!(r2.run.problems, 0);
    assert_eq!(map.views[&view_id].status, FrontViewStatus::Ok);
    assert!(map.views[&view_id].changed);
    let after_shot = map.views[&view_id].shot.clone().unwrap();
    let before_shot = map.views[&view_id]
        .before
        .clone()
        .expect("changed view must carry previous FrontShot in `before`");
    assert_eq!(before_shot.name, initial_shot.name);
    assert_ne!(after_shot.name, initial_shot.name);
    assert_eq!(map.problems[&broken_prob.id].status, FrontProblemStatus::Fixed);
    assert!(
        !map.problems[&broken_prob.id].places.is_empty(),
        "fixed problem must retain its last places"
    );

    // 3) Re-introduce the broken image -> problem transitions from `Fixed` to `Back`!
    fs::write(app_dir.path().join("index.html"), broken_html).unwrap();
    let r3 = session.check(&mut map, &check_opts, None).await.unwrap();
    assert_eq!(r3.run.phase, FrontPhase::Done);
    assert_eq!(r3.run.problems, 1);
    assert_eq!(map.views[&view_id].status, FrontViewStatus::Problem);
    assert_eq!(map.problems[&broken_prob.id].status, FrontProblemStatus::Back);

    // 4) Mark problem as `Kept` (user said "on purpose") -> stays `Kept` even when re-probed!
    map.problems.get_mut(&broken_prob.id).unwrap().status = FrontProblemStatus::Kept;
    let mut kept_opts = check_opts.clone();
    kept_opts.probe_unchanged = true;
    let r4 = session.check(&mut map, &kept_opts, None).await.unwrap();
    assert_eq!(r4.run.phase, FrontPhase::Done);
    assert_eq!(map.problems[&broken_prob.id].status, FrontProblemStatus::Kept);
    assert_eq!(r4.run.problems, 0, "kept problem must not count as open");

    session.close().await;
}

/// Item 8: Warm check detects changes already committed to git (when `git status` is clean).
#[tokio::test]
async fn warm_check_detects_committed_git_changes_not_just_git_status() {
    let repo_dir = create_temp_dir("test-item8-git-").unwrap();
    fs::write(
        repo_dir.path().join("index.html"),
        "<!doctype html><html><body><h1>Version One</h1></body></html>",
    )
    .unwrap();
    run_git(repo_dir.path(), &["init"]);
    run_git(repo_dir.path(), &["config", "user.email", "test@example.com"]);
    run_git(repo_dir.path(), &["config", "user.name", "Test"]);
    run_git(repo_dir.path(), &["add", "-A"]);
    run_git(repo_dir.path(), &["commit", "-m", "initial"]);

    let mapped = map_project(repo_dir.path(), MapOptions::default(), None)
        .await
        .unwrap();
    let mut map = mapped.map;

    let mut session = WarmSession::start(map.project.clone(), None, Duration::from_secs(15), Some(1))
        .await
        .unwrap();

    // Edit AND commit so `git status --porcelain` is completely clean!
    fs::write(
        repo_dir.path().join("index.html"),
        "<!doctype html><html><body><h1>Version Two</h1><section><p>Extra block</p></section></body></html>",
    )
    .unwrap();
    run_git(repo_dir.path(), &["add", "-A"]);
    run_git(repo_dir.path(), &["commit", "-m", "update heading"]);

    let status_out = Command::new("git")
        .current_dir(repo_dir.path())
        .args(["status", "--porcelain"])
        .output()
        .unwrap();
    assert!(
        String::from_utf8_lossy(&status_out.stdout).trim().is_empty(),
        "working tree must be clean for this test"
    );

    let mut opts = CheckOptions::default();
    opts.concurrency = Some(1);
    let outcome = session.check(&mut map, &opts, None).await.unwrap();
    assert_eq!(outcome.run.phase, FrontPhase::Done);
    assert_eq!(outcome.run.scope, FrontRunScope::Changed);
    assert!(
        outcome.run.changed_files.contains(&"index.html".to_string()),
        "copy-vs-project diff must detect committed index.html edit, got {:?}",
        outcome.run.changed_files
    );
    assert_eq!(outcome.run.changed, 1);

    session.close().await;
}

/// Item 9: Check discovers newly added routes AND newly added buttons on affected states,
/// and removes deleted routes emitting `FrontEvent::Gone`.
#[tokio::test]
async fn check_discovers_new_route_new_button_and_emits_gone_on_deleted_route() {
    let app_dir = create_temp_dir("test-item9-").unwrap();
    fs::write(
        app_dir.path().join("index.html"),
        r#"<!doctype html>
<html><body>
  <h1>Home</h1>
  <button id="btn-info" onclick="document.getElementById('panel').innerHTML='<article><h2>Info</h2></article>'">Info</button>
  <div id="panel"></div>
</body></html>"#,
    )
    .unwrap();
    fs::write(
        app_dir.path().join("about.html"),
        "<!doctype html><html><body><h1>About</h1><p>Company page</p></body></html>",
    )
    .unwrap();

    let mapped = map_project(app_dir.path(), MapOptions::default(), None)
        .await
        .unwrap();
    let mut map = mapped.map;
    let about_state = map
        .states
        .iter()
        .find(|s| s.steps.first().map(|st| st.target.as_str()) == Some("/about.html"))
        .expect("initial map must include /about.html")
        .clone();

    let mut session = WarmSession::start(map.project.clone(), None, Duration::from_secs(15), Some(1))
        .await
        .unwrap();

    // 1) Add a brand new page `pricing.html` AND a brand new button `Promo` on `index.html`.
    fs::write(
        app_dir.path().join("pricing.html"),
        "<!doctype html><html><body><h1>Pricing</h1><ul><li>Starter</li></ul></body></html>",
    )
    .unwrap();
    fs::write(
        app_dir.path().join("index.html"),
        r#"<!doctype html>
<html><body>
  <h1>Home</h1>
  <button id="btn-info" onclick="document.getElementById('panel').innerHTML='<article><h2>Info</h2></article>'">Info</button>
  <button id="btn-promo" onclick="document.getElementById('panel').innerHTML='<dialog open><h2>Promo</h2><form><input placeholder=Code><button>Apply</button></form></dialog>'">Promo</button>
  <div id="panel"></div>
</body></html>"#,
    )
    .unwrap();

    let mut events_add = Vec::<FrontEvent>::new();
    let mut opts = CheckOptions::default();
    opts.concurrency = Some(1);
    opts.update_baseline = true;
    let mut cb_add = |ev: FrontEvent| events_add.push(ev);
    let r_add = session
        .check(&mut map, &opts, Some(&mut cb_add))
        .await
        .unwrap();
    assert_eq!(r_add.run.phase, FrontPhase::Done);

    let added_states: Vec<_> = events_add
        .iter()
        .filter_map(|e| match e {
            FrontEvent::States { states, .. } => Some(states.clone()),
            _ => None,
        })
        .flatten()
        .collect();
    assert!(
        added_states
            .iter()
            .any(|s| s.steps.first().map(|st| st.target.as_str()) == Some("/pricing.html")),
        "expected new route /pricing.html to be discovered, got: {added_states:?}"
    );
    assert!(
        added_states.iter().any(|s| s.name == "Promo"),
        "expected new button state `Promo` to be discovered, got: {added_states:?}"
    );

    // 2) Delete `about.html` -> check MUST emit `FrontEvent::Gone` and prune it from `map`.
    fs::remove_file(app_dir.path().join("about.html")).unwrap();
    let mut events_del = Vec::<FrontEvent>::new();
    let mut cb_del = |ev: FrontEvent| events_del.push(ev);
    let r_del = session
        .check(&mut map, &opts, Some(&mut cb_del))
        .await
        .unwrap();
    assert_eq!(r_del.run.phase, FrontPhase::Done);

    let gone_events: Vec<_> = events_del
        .iter()
        .filter_map(|e| match e {
            FrontEvent::Gone { states, views, .. } => Some((states.clone(), views.clone())),
            _ => None,
        })
        .collect();
    assert!(
        gone_events
            .iter()
            .any(|(st, vw)| st.contains(&about_state.id) && !vw.is_empty()),
        "expected FrontEvent::Gone containing {}, got: {gone_events:?}",
        about_state.id
    );
    assert!(!map.states.iter().any(|s| s.id == about_state.id));

    session.close().await;
}

/// Item 10: Compile-error overlay produces `failed` + `reason: "code"` + log;
/// dead server produces `failed` + `reason: "lost"` (never `done`).
#[tokio::test]
async fn compile_error_overlay_and_dead_server_fail_honestly_with_reason_and_log() {
    let app_dir = create_temp_dir("test-item10-").unwrap();
    fs::write(
        app_dir.path().join("index.html"),
        "<!doctype html><html><body><h1>Healthy</h1></body></html>",
    )
    .unwrap();

    let mapped = map_project(app_dir.path(), MapOptions::default(), None)
        .await
        .unwrap();
    let mut map = mapped.map;

    let mut session = WarmSession::start(map.project.clone(), None, Duration::from_secs(15), Some(1))
        .await
        .unwrap();

    // 1) Inject a Vite-style compile error overlay into the page.
    fs::write(
        app_dir.path().join("index.html"),
        r#"<!doctype html>
<html><body>
  <vite-error-overlay></vite-error-overlay>
  <script>
    const el = document.querySelector('vite-error-overlay');
    const sr = el.attachShadow({ mode: 'open' });
    sr.innerHTML = '<pre>SyntaxError: Unexpected token (src/App.tsx:12:4)</pre>';
  </script>
</body></html>"#,
    )
    .unwrap();

    let mut opts = CheckOptions::default();
    opts.concurrency = Some(1);
    let r_code = session.check(&mut map, &opts, None).await.unwrap();
    assert_eq!(r_code.run.phase, FrontPhase::Failed);
    assert_eq!(r_code.run.reason, Some(FrontReason::Code));
    assert!(
        r_code
            .run
            .log
            .as_deref()
            .unwrap_or("")
            .contains("SyntaxError"),
        "compile error log should contain overlay text, got {:?}",
        r_code.run.log
    );

    // 2) Stop the server mid-session -> check MUST fail with `FrontReason::Lost` (never `Done`!).
    session.server.stop();
    let r_lost = session.check(&mut map, &opts, None).await.unwrap();
    assert_eq!(r_lost.run.phase, FrontPhase::Failed);
    assert_eq!(r_lost.run.reason, Some(FrontReason::Lost));

    session.close().await;
}

/// Items 11 & 12:
/// - `Date()` without `new` returns a string (no `TypeError`).
/// - Clock starts at a deterministic epoch and ticks forward with `performance.now()`.
/// - CSS transitions use `1ms` so `transitionend` actually fires (unlike `0s`).
#[tokio::test]
async fn clock_runs_date_call_works_and_transitionend_fires() {
    let app_dir = create_temp_dir("test-item11-12-").unwrap();
    fs::write(
        app_dir.path().join("index.html"),
        r#"<!doctype html>
<html>
<head>
  <style>
    #box { width: 80px; height: 80px; opacity: 1; transition: opacity 0.6s ease; }
    #box.hidden { opacity: 0; }
  </style>
</head>
<body>
  <div id="box">Box</div>
  <script>
    window.__clockAndTransition = (async () => {
      const asString = Date();
      const t0 = Date.now();
      const customYear = new Date(2020, 0, 1).getFullYear();
      await new Promise((r) => setTimeout(r, 45));
      const t1 = Date.now();

      const box = document.getElementById('box');
      const transitionFired = await new Promise((resolve) => {
        let done = false;
        box.addEventListener('transitionend', () => {
          if (!done) { done = true; resolve(true); }
        });
        requestAnimationFrame(() => requestAnimationFrame(() => box.classList.add('hidden')));
        setTimeout(() => { if (!done) resolve(false); }, 2000);
      });
      return {
        dateIsString: typeof asString === 'string',
        dateHas2026: String(asString).includes('2026'),
        deltaMs: t1 - t0,
        customYear,
        transitionFired,
      };
    })();
  </script>
</body></html>"#,
    )
    .unwrap();

    let project = FrontProject {
        root: app_dir.path().to_string_lossy().into(),
        dir: "".into(),
        label: "HTML".into(),
        start: "builtin:static".into(),
        screens: 1,
        sizes: vec![FrontSize::Desktop],
        themes: vec!["light".into()],
        languages: vec!["en".into()],
        data_modes: FrontDataMode::all(),
        allowed: true,
    };

    let (server, _, _) = RunningServer::start(&project, Duration::from_secs(10))
        .await
        .unwrap();
    let (chrome, _) = HeadlessChrome::launch(server.port).await.unwrap();
    let cdp = CdpBrowser::connect(&chrome.browser_ws_url).await.unwrap();
    let page = cdp
        .new_page(
            server.port,
            Arc::new(FrontConfig::default()),
            Arc::new(RwLock::new(FrontDataMode::Normal)),
        )
        .await
        .unwrap();
    page.add_init_script(DETERMINISM_INIT_JS).await.unwrap();

    page.call(
        "Page.navigate",
        serde_json::json!({ "url": format!("{}/", server.base_url) }),
        Duration::from_secs(5),
    )
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_millis(500)).await;

    let res = page
        .eval_json("window.__clockAndTransition", Duration::from_secs(5))
        .await
        .unwrap();
    assert_eq!(res["dateIsString"], true, "Date() without new must return string");
    assert_eq!(res["dateHas2026"], true, "Date() must use deterministic epoch");
    assert_eq!(res["customYear"], 2020, "new Date(2020,0,1) must still construct normally");
    assert!(
        res["deltaMs"].as_f64().unwrap_or(0.0) >= 20.0,
        "Date.now() must advance over time, got deltaMs={}",
        res["deltaMs"]
    );
    assert_eq!(
        res["transitionFired"], true,
        "transitionend must fire with 1ms transition-duration"
    );

    page.close().await;
    cdp.close().await;
    drop(chrome);
    drop(server);
}

/// Item 13: Separate BrowserContext per tab isolates localStorage/cookies,
/// and `clear_browser_state` wipes storage before replaying a new path.
#[tokio::test]
async fn tabs_have_isolated_browser_contexts_and_replay_clears_storage() {
    let app_dir = create_temp_dir("test-item13-").unwrap();
    fs::write(
        app_dir.path().join("index.html"),
        "<!doctype html><html><body><h1>Storage Isolation</h1></body></html>",
    )
    .unwrap();

    let project = FrontProject {
        root: app_dir.path().to_string_lossy().into(),
        dir: "".into(),
        label: "HTML".into(),
        start: "builtin:static".into(),
        screens: 1,
        sizes: vec![FrontSize::Desktop],
        themes: vec!["light".into()],
        languages: vec!["en".into()],
        data_modes: FrontDataMode::all(),
        allowed: true,
    };

    let (server, _, _) = RunningServer::start(&project, Duration::from_secs(10))
        .await
        .unwrap();
    let (chrome, _) = HeadlessChrome::launch(server.port).await.unwrap();
    let cdp = CdpBrowser::connect(&chrome.browser_ws_url).await.unwrap();
    let cfg = Arc::new(FrontConfig::default());

    let page_a = cdp
        .new_page(server.port, cfg.clone(), Arc::new(RwLock::new(FrontDataMode::Normal)))
        .await
        .unwrap();
    let page_b = cdp
        .new_page(server.port, cfg, Arc::new(RwLock::new(FrontDataMode::Normal)))
        .await
        .unwrap();

    let url = format!("{}/", server.base_url);
    page_a
        .call("Page.navigate", serde_json::json!({ "url": url }), Duration::from_secs(5))
        .await
        .unwrap();
    page_b
        .call("Page.navigate", serde_json::json!({ "url": url }), Duration::from_secs(5))
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(250)).await;

    // Mutate localStorage + cookies on tab A.
    page_a
        .eval_json(
            "(() => { localStorage.setItem('cart', 'item-1'); document.cookie = 'sid=secret; path=/'; return true; })()",
            Duration::from_secs(2),
        )
        .await
        .unwrap();

    // Tab B MUST NOT see tab A's localStorage or cookies!
    let b_state = page_b
        .eval_json(
            "({ cart: localStorage.getItem('cart'), cookie: document.cookie })",
            Duration::from_secs(2),
        )
        .await
        .unwrap();
    assert!(b_state["cart"].is_null(), "tab B leaked tab A localStorage: {b_state}");
    assert_eq!(b_state["cookie"], "", "tab B leaked tab A cookie: {b_state}");

    // Clearing browser state on tab A + reloading must wipe its localStorage & cookies too.
    page_a.clear_browser_state(&server.base_url).await;
    page_a
        .call("Page.navigate", serde_json::json!({ "url": url }), Duration::from_secs(5))
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    let a_after = page_a
        .eval_json(
            "({ cart: localStorage.getItem('cart'), cookie: document.cookie })",
            Duration::from_secs(2),
        )
        .await
        .unwrap();
    assert!(a_after["cart"].is_null(), "clear_browser_state did not clear localStorage: {a_after}");
    assert_eq!(a_after["cookie"], "", "clear_browser_state did not clear cookies: {a_after}");

    page_a.close().await;
    page_b.close().await;
    cdp.close().await;
    drop(chrome);
    drop(server);
}

/// Item 14: `sourceFromElement` extracts real React/Vue/Svelte source info and returns null
/// when absent; `collect_view_findings` never guesses `state.files[0]`.
#[tokio::test]
async fn probe_source_returns_real_framework_metadata_and_none_without_it() {
    let app_dir = create_temp_dir("test-item14-").unwrap();
    let repo_str = app_dir.path().to_string_lossy().replace('\\', "/");
    fs::write(
        app_dir.path().join("index.html"),
        format!(
            r#"<!doctype html>
<html><body>
  <div id="plain">Plain</div>
  <img id="react-img" src="/missing-react.png" alt="React Img" width="40" height="40">
  <div id="vue">Vue</div>
  <div id="svelte">Svelte</div>
  <script>
    document.getElementById('react-img')['__reactFiber$abc'] = {{
      _debugSource: {{ fileName: "{repo_str}/src/Card.tsx", lineNumber: 42 }}
    }};
    document.getElementById('vue').__vueParentComponent = {{
      type: {{ __file: "src/Modal.vue" }}
    }};
    document.getElementById('svelte').__svelte_meta = {{
      loc: {{ file: "src/Badge.svelte", line: 17 }}
    }};
  </script>
</body></html>"#
        ),
    )
    .unwrap();

    let project = FrontProject {
        root: app_dir.path().to_string_lossy().into(),
        dir: "".into(),
        label: "HTML".into(),
        start: "builtin:static".into(),
        screens: 1,
        sizes: vec![FrontSize::Desktop],
        themes: vec!["light".into()],
        languages: vec!["en".into()],
        data_modes: FrontDataMode::all(),
        allowed: true,
    };

    let (server, _, _) = RunningServer::start(&project, Duration::from_secs(10))
        .await
        .unwrap();
    let (chrome, _) = HeadlessChrome::launch(server.port).await.unwrap();
    let cdp = CdpBrowser::connect(&chrome.browser_ws_url).await.unwrap();
    let page = cdp
        .new_page(
            server.port,
            Arc::new(FrontConfig::default()),
            Arc::new(RwLock::new(FrontDataMode::Normal)),
        )
        .await
        .unwrap();
    page.add_init_script(DETERMINISM_INIT_JS).await.unwrap();
    page.call(
        "Page.navigate",
        serde_json::json!({ "url": format!("{}/", server.base_url) }),
        Duration::from_secs(5),
    )
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_millis(350)).await;

    let sources = page
        .eval_json(
            r#"({
              plain: globalThis.__frontEngine.sourceFromElement(document.getElementById('plain')),
              react: globalThis.__frontEngine.sourceFromElement(document.getElementById('react-img')),
              vue: globalThis.__frontEngine.sourceFromElement(document.getElementById('vue')),
              svelte: globalThis.__frontEngine.sourceFromElement(document.getElementById('svelte'))
            })"#,
            Duration::from_secs(3),
        )
        .await
        .unwrap();
    assert!(sources["plain"].is_null());
    assert_eq!(sources["react"]["file"], format!("{repo_str}/src/Card.tsx"));
    assert_eq!(sources["react"]["line"], 42);
    assert_eq!(sources["vue"]["file"], "src/Modal.vue");
    assert_eq!(sources["svelte"]["file"], "src/Badge.svelte");
    assert_eq!(sources["svelte"]["line"], 17);

    // End-to-end probe on the React-annotated broken `<img>` returns normalized `src/Card.tsx:42`.
    let probe_js = ProbeConfig::default().resolve_js(None);
    let (report, _) = run_probe(&page, &probe_js, false).await.unwrap();
    let net = page.take_stats().await;
    let findings = collect_view_findings(
        "st:v",
        &report,
        &net,
        &[],
        &[FrontStep {
            act: FrontStepAct::Open,
            target: "/".into(),
            value: None,
        }],
        app_dir.path(),
        &server.copy_root,
        "",
    );
    let broken = findings
        .iter()
        .find(|p| p.kind == FrontKind::BrokenImage)
        .expect("expected BrokenImage finding");
    assert_eq!(broken.file.as_deref(), Some("src/Card.tsx"));
    assert_eq!(broken.line, Some(42));

    page.close().await;
    cdp.close().await;
    drop(chrome);
    drop(server);
}

/// Items 15, 16, 17 & 18:
/// - `FrontSnapshot` persists & reloads cleanly (`load_snapshot`).
/// - Zero Polish Desk UI strings in states/labels.
/// - State IDs stay identical across re-maps even when an alphabetically earlier page is added.
/// - External config file outside project controls theme/language `localStorage` without touching
///   the project directory (no hardcoded `desk2.prefs`).
#[tokio::test]
async fn contract_snapshot_no_polish_stable_ids_and_external_config() {
    let app_dir = create_temp_dir("test-item15-18-app-").unwrap();
    let external_dir = create_temp_dir("test-item15-18-cfg-").unwrap();

    fs::write(
        app_dir.path().join("index.html"),
        r#"<!doctype html>
<html><body>
  <h1>Storefront</h1>
  <button id="cart-btn" onclick="document.getElementById('out').innerHTML='<section><h2>Cart</h2></section>'">Open Cart</button>
  <div id="out"></div>
</body></html>"#,
    )
    .unwrap();
    fs::write(
        app_dir.path().join("pricing.html"),
        "<!doctype html><html><body><h1>Pricing</h1><p>Free</p></body></html>",
    )
    .unwrap();

    // External config file stored OUTSIDE the project folder!
    let ext_cfg_path = external_dir.path().join("external-front-config.json");
    fs::write(
        &ext_cfg_path,
        r#"{
  "jsonPrefs": {
    "key": "custom.app.prefs",
    "themeField": "mode",
    "languageField": "lang"
  },
  "rules": []
}"#,
    )
    .unwrap();

    let mut map_opts = MapOptions::default();
    map_opts.config_path = Some(ext_cfg_path.clone());
    let first = map_project(app_dir.path(), map_opts.clone(), None)
        .await
        .unwrap();
    let map1 = first.map;

    // Item 16: Verify zero Polish Desk UI strings in states or project label.
    assert_eq!(map1.project.label, "HTML");
    for st in &map1.states {
        assert!(!st.name.contains("domyślny"), "Polish text in state name: {}", st.name);
        assert!(!st.name.starts_with("po:"), "Polish prefix in state name: {}", st.name);
        if st.parent.is_none() {
            assert_eq!(st.name, "", "root screen state name must be empty string");
        } else {
            assert_eq!(st.name, "Open Cart");
        }
    }

    // Item 15: Save map and reload as `FrontSnapshot`.
    let snap_file = external_dir.path().join("front-map.json");
    map1.save(&snap_file).unwrap();
    let reloaded = load_snapshot(&snap_file).unwrap();
    assert_eq!(reloaded.states.len(), map1.states.len());
    assert_eq!(reloaded.views.len(), map1.views.len());
    assert!(reloaded.run.is_some());

    // Item 17: Add an alphabetically earlier page `aaa.html` and re-map ->
    // existing `/` and `/pricing.html` and `Open Cart` states MUST keep the EXACT same IDs!
    let id_home_before = map1
        .states
        .iter()
        .find(|s| s.steps.len() == 1 && s.steps[0].target == "/")
        .unwrap()
        .id
        .clone();
    let id_pricing_before = map1
        .states
        .iter()
        .find(|s| s.steps.len() == 1 && s.steps[0].target == "/pricing.html")
        .unwrap()
        .id
        .clone();
    let id_cart_before = map1
        .states
        .iter()
        .find(|s| s.name == "Open Cart")
        .unwrap()
        .id
        .clone();

    fs::write(
        app_dir.path().join("aaa.html"),
        "<!doctype html><html><body><h1>AAA First Alphabetically</h1></body></html>",
    )
    .unwrap();
    let second = map_project(app_dir.path(), map_opts, None).await.unwrap();
    let map2 = second.map;
    assert_eq!(
        map2.states
            .iter()
            .find(|s| s.steps.len() == 1 && s.steps[0].target == "/")
            .unwrap()
            .id,
        id_home_before
    );
    assert_eq!(
        map2.states
            .iter()
            .find(|s| s.steps.len() == 1 && s.steps[0].target == "/pricing.html")
            .unwrap()
            .id,
        id_pricing_before
    );
    assert_eq!(
        map2.states.iter().find(|s| s.name == "Open Cart").unwrap().id,
        id_cart_before
    );

    // Item 18: Run WarmSession with external config + dark/pl variant and verify custom localStorage
    // key is applied while NO config file was written into `app_dir`.
    assert!(!app_dir.path().join("front-check.mocks.json").exists());
    let mut session = WarmSession::start(
        map2.project.clone(),
        Some(&ext_cfg_path),
        Duration::from_secs(15),
        Some(1),
    )
    .await
    .unwrap();
    let mut map_mut = map2;
    let mut check_opts = CheckOptions::default();
    check_opts.concurrency = Some(1);
    check_opts.config_path = Some(ext_cfg_path.clone());
    check_opts.all_states = true;
    check_opts.variants = vec![VariantSpec {
        size: FrontSize::Desktop,
        theme: "dark".into(),
        language: "pl".into(),
        data: FrontDataMode::Normal,
    }];
    let out = session.check(&mut map_mut, &check_opts, None).await.unwrap();
    assert_eq!(out.run.phase, FrontPhase::Done);

    let stored = session.pages[0]
        .eval_json("localStorage.getItem('custom.app.prefs')", Duration::from_secs(2))
        .await
        .unwrap();
    let parsed: serde_json::Value = serde_json::from_str(stored.as_str().unwrap()).unwrap();
    assert_eq!(parsed["mode"], "dark");
    assert_eq!(parsed["lang"], "pl");
    assert!(!app_dir.path().join("front-check.mocks.json").exists());

    session.close().await;
}
