//! Automated state-tree mapper:
//! Explores a frontend from statically discovered routes and visible interactive controls
//! in BFS order so every discovered state records its shortest path (`steps`) and `parent`,
//! deduplicates data-only variations via text-free layout fingerprints (collapsing repeated rows),
//! attributes executed project files via CDP coverage + source maps, and records unchecked
//! areas in `FrontRun.skipped`.

use crate::cdp::{CdpBrowser, CdpPage, MockConfig};
use crate::chrome::HeadlessChrome;
use crate::coverage::{CoverageBench, CoverageCollector, is_shared_affecting_file};
use crate::discover::{discover_fronts, discover_static_routes};
use crate::launch::RunningServer;
use crate::probe::{ProbeConfig, merge_view_problems, run_probe};
use crate::resources::CancelToken;
use crate::scripts::{DETERMINISM_INIT_JS, INSPECT_STATE_JS, perform_action_js};
use crate::snapshot::{capture_dom_snapshot_hash, state_fingerprint};
use crate::types::{
    FrontDataMode, FrontEvent, FrontMap, FrontPhase, FrontProblem, FrontProject, FrontRun,
    FrontSize, FrontSkipped, FrontState, FrontStep, FrontStepAct, FrontView, FrontViewStatus,
    MapTiming, SkipWhy, StateMeta, VariantSpec, ViewBaseline, now_unix_ms,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::RwLock;

#[derive(Debug, Clone)]
pub struct MapOptions {
    pub front_dir: Option<String>,
    pub max_states: usize,
    pub max_depth: usize,
    pub timeout: Duration,
    pub step_timeout: Duration,
    pub server_timeout: Duration,
    pub probe: ProbeConfig,
    pub run_probe_during_map: bool,
    pub cancel: CancelToken,
}

impl Default for MapOptions {
    fn default() -> Self {
        Self {
            front_dir: None,
            max_states: 80,
            max_depth: 4,
            timeout: Duration::from_secs(180),
            step_timeout: Duration::from_secs(8),
            server_timeout: Duration::from_secs(75),
            probe: ProbeConfig::default(),
            run_probe_during_map: true,
            cancel: CancelToken::new(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct MapOutcome {
    pub map: FrontMap,
    pub run: FrontRun,
    pub views: Vec<FrontView>,
    pub problems: Vec<FrontProblem>,
    pub coverage_bench: CoverageBench,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InspectedAction {
    act: String,
    label: String,
    selector: String,
    #[serde(default)]
    value: Option<String>,
    #[serde(default)]
    is_link: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InspectedState {
    skeleton: String,
    route_key: String,
    url: String,
    screen: String,
    login_detected: bool,
    server_error: bool,
    #[serde(default)]
    vite_css: Vec<String>,
    #[serde(default)]
    actions: Vec<InspectedAction>,
}

struct QueueNode {
    state_idx: usize,
    depth: usize,
    actions: Vec<InspectedAction>,
}

/// Discover, launch in isolation, crawl, and build a `FrontMap` for `project_root`.
pub async fn map_project(
    project_root: &Path,
    opts: MapOptions,
    mut on_event: Option<&mut dyn FnMut(FrontEvent)>,
) -> Result<MapOutcome, String> {
    let total_start = Instant::now();
    let run_id = format!("map-{}", now_unix_ms());
    let started_at = now_unix_ms();

    let disc_start = Instant::now();
    let fronts = discover_fronts(project_root)?;
    let discover_ms = disc_start.elapsed().as_millis() as u64;

    let project = select_front(&fronts, opts.front_dir.as_deref())?;
    let initial_timeout = opts.step_timeout.max(Duration::from_secs(25));
    let mut run = FrontRun {
        id: run_id.clone(),
        phase: FrontPhase::Starting,
        started_at,
        ms: 0,
        states: 0,
        views: 0,
        checked: 0,
        changed: 0,
        problems: 0,
        reason: None,
        skipped: Vec::new(),
    };
    emit(&mut on_event, FrontEvent::Run { run: run.clone() });

    // Launch isolated dev/static server + isolated headless Chrome.
    let (server, copy_ms, server_start_ms) =
        match RunningServer::start(&project, opts.server_timeout).await {
            Ok(v) => v,
            Err(e) => {
                run.phase = FrontPhase::Failed;
                run.reason = Some(e.clone());
                run.ms = total_start.elapsed().as_millis() as u64;
                emit(&mut on_event, FrontEvent::Run { run });
                return Err(e);
            }
        };

    let (chrome, browser_start_ms) = HeadlessChrome::launch(server.port).await?;
    let cdp = CdpBrowser::connect(&chrome.browser_ws_url).await?;
    let mocks = Arc::new(MockConfig::load_for_project(Path::new(&project.root)));
    let data_mode = Arc::new(RwLock::new(FrontDataMode::Normal));

    let page = cdp
        .new_page(server.port, mocks.clone(), data_mode.clone())
        .await?;
    page.add_init_script(DETERMINISM_INIT_JS).await?;
    let (vw, vh, mobile) = FrontSize::Desktop.viewport();
    apply_viewport(&page, vw, vh, mobile).await?;

    let mut coverage = CoverageCollector::new(
        Path::new(&project.root),
        &server.copy_root,
        &project.dir,
        server.port,
    );
    coverage.enable(&page).await;

    let probe_js = opts.probe.resolve_js(Some(Path::new(&project.root)));
    let default_variant = VariantSpec {
        size: FrontSize::Desktop,
        theme: project
            .themes
            .first()
            .cloned()
            .unwrap_or_else(|| "light".into()),
        language: project
            .languages
            .first()
            .cloned()
            .unwrap_or_else(|| "en".into()),
        data: FrontDataMode::Normal,
    };
    let _ = crate::check::apply_variant_pre_nav(&page, &default_variant).await;

    run.phase = FrontPhase::Mapping;
    emit(&mut on_event, FrontEvent::Run { run: run.clone() });

    let crawl_start = Instant::now();
    let crawl_deadline = Instant::now() + opts.timeout;

    let mut states: Vec<FrontState> = Vec::new();
    let mut meta: BTreeMap<String, StateMeta> = BTreeMap::new();
    let mut baselines: BTreeMap<String, ViewBaseline> = BTreeMap::new();
    let mut views: Vec<FrontView> = Vec::new();
    let mut problems_map: BTreeMap<String, FrontProblem> = BTreeMap::new();
    let mut skipped: Vec<FrontSkipped> = Vec::new();
    let mut skipped_keys: BTreeSet<String> = BTreeSet::new();
    let mut seen_fp: HashMap<String, usize> = HashMap::new();
    let mut queue: VecDeque<QueueNode> = VecDeque::new();
    let mut snapshot_ms_total = 0u64;
    let mut probe_ms_total = 0u64;

    let front_abs = if project.dir.is_empty() {
        Path::new(&project.root).to_path_buf()
    } else {
        Path::new(&project.root).join(&project.dir)
    };
    let initial_routes = discover_static_routes(&front_abs);

    // Phase 1: Seed depth-0 states from all statically discovered routes.
    for route in initial_routes {
        if opts.cancel.is_cancelled() || Instant::now() >= crawl_deadline {
            record_skip(&mut skipped, &mut skipped_keys, route, SkipWhy::Time);
            continue;
        }
        if states.len() >= opts.max_states {
            record_skip(&mut skipped, &mut skipped_keys, route, SkipWhy::Time);
            continue;
        }
        let target_url = join_route_url(&server.base_url, &route);
        reset_coverage(&page).await;
        let _ = page.take_stats().await;
        if let Err(err) = navigate_and_settle(&page, &target_url, initial_timeout).await {
            record_skip(
                &mut skipped,
                &mut skipped_keys,
                format!("{route} ({err})"),
                SkipWhy::Unreachable,
            );
            continue;
        }
        let Ok(insp) = inspect_page(&page, initial_timeout).await else {
            record_skip(&mut skipped, &mut skipped_keys, route, SkipWhy::Unreachable);
            continue;
        };
        if insp.server_error {
            record_skip(&mut skipped, &mut skipped_keys, route, SkipWhy::Server);
            continue;
        }
        if insp.login_detected {
            record_skip(&mut skipped, &mut skipped_keys, route.clone(), SkipWhy::Login);
        }

        let fp = state_fingerprint(&insp.route_key, &insp.skeleton);
        if seen_fp.contains_key(&fp) {
            continue;
        }

        let files = coverage.collect_state_files(&page, &insp.vite_css).await;
        let step = FrontStep {
            act: FrontStepAct::Open,
            target: route.clone(),
            value: None,
        };
        let state_idx = states.len();
        let state_id = format!("s{:03}", state_idx + 1);
        let state = FrontState {
            id: state_id.clone(),
            parent: None,
            screen: insp.screen.clone(),
            name: "domyślny".into(),
            steps: vec![step],
            files: files.clone(),
        };
        seen_fp.insert(fp.clone(), state_idx);
        meta.insert(
            state_id.clone(),
            StateMeta {
                fingerprint: fp,
                url: insp.url.clone(),
                selectors: vec![String::new()],
            },
        );
        states.push(state.clone());

        // Capture baseline DOMSnapshot hash + optional initial probe.
        capture_baseline_and_probe(
            &page,
            server.port,
            &state,
            &default_variant,
            &probe_js,
            opts.run_probe_during_map,
            &mut baselines,
            &mut views,
            &mut problems_map,
            &mut snapshot_ms_total,
            &mut probe_ms_total,
        )
        .await;

        queue.push_back(QueueNode {
            state_idx,
            depth: 0,
            actions: insp.actions,
        });

        run.states = states.len();
        run.views = views.len();
        run.checked = views.len();
        run.problems = problems_map.len();
        emit(
            &mut on_event,
            FrontEvent::States {
                run: run_id.clone(),
                states: vec![state],
            },
        );
    }

    // Phase 2: BFS tree exploration of interactive controls, reusing the current page
    // whenever returning to the parent state succeeds without a full reload.
    let mut current_fp: Option<String> = None;
    let mut budget_hit = false;

    while let Some(node) = queue.pop_front() {
        if opts.cancel.is_cancelled() || Instant::now() >= crawl_deadline {
            budget_hit = true;
            record_skip(
                &mut skipped,
                &mut skipped_keys,
                format!("akcje ze stanu {}", states[node.state_idx].id),
                SkipWhy::Time,
            );
            continue;
        }
        if node.depth >= opts.max_depth {
            if !node.actions.is_empty() {
                record_skip(
                    &mut skipped,
                    &mut skipped_keys,
                    format!("głębsze stany z {} (limit głębokości {})", states[node.state_idx].screen, opts.max_depth),
                    SkipWhy::Time,
                );
            }
            continue;
        }

        let parent_id = states[node.state_idx].id.clone();
        let parent_steps = states[node.state_idx].steps.clone();
        let parent_files = states[node.state_idx].files.clone();
        let parent_meta = meta[&parent_id].clone();

        for action in node.actions {
            if opts.cancel.is_cancelled() || Instant::now() >= crawl_deadline {
                budget_hit = true;
                record_skip(
                    &mut skipped,
                    &mut skipped_keys,
                    format!("{}: {}", states[node.state_idx].screen, action.label),
                    SkipWhy::Time,
                );
                continue;
            }
            if states.len() >= opts.max_states {
                budget_hit = true;
                record_skip(
                    &mut skipped,
                    &mut skipped_keys,
                    format!("{}: {} (limit {} stanów)", states[node.state_idx].screen, action.label, opts.max_states),
                    SkipWhy::Time,
                );
                continue;
            }

            // Ensure page is positioned at `parent` state (avoiding restart from `/` when already there!).
            if current_fp.as_deref() != Some(parent_meta.fingerprint.as_str()) {
                if replay_steps(
                    &page,
                    &server.base_url,
                    &parent_steps,
                    &parent_meta.selectors,
                    opts.step_timeout,
                )
                .await
                .is_err()
                {
                    record_skip(
                        &mut skipped,
                        &mut skipped_keys,
                        format!("powrót do {}", parent_id),
                        SkipWhy::Unreachable,
                    );
                    current_fp = None;
                    break;
                }
                current_fp = Some(parent_meta.fingerprint.clone());
            }

            let _ = page.take_stats().await;
            reset_coverage(&page).await;
            let action_res = execute_action(
                &page,
                &action.act,
                &action.selector,
                &action.label,
                action.value.as_deref(),
                opts.step_timeout,
            )
            .await;
            if action_res.is_err() {
                continue;
            }
            let _ = settle_page(&page, 450).await;

            let Ok(insp) = inspect_page(&page, opts.step_timeout).await else {
                current_fp = None;
                continue;
            };
            let new_fp = state_fingerprint(&insp.route_key, &insp.skeleton);
            current_fp = Some(new_fp.clone());

            if insp.server_error {
                record_skip(
                    &mut skipped,
                    &mut skipped_keys,
                    format!("{} -> {}", states[node.state_idx].screen, action.label),
                    SkipWhy::Server,
                );
                continue;
            }
            if insp.login_detected {
                record_skip(
                    &mut skipped,
                    &mut skipped_keys,
                    format!("{} -> {}", states[node.state_idx].screen, action.label),
                    SkipWhy::Login,
                );
            }

            if !seen_fp.contains_key(&new_fp) {
                let mut child_files: BTreeSet<String> =
                    coverage.collect_state_files(&page, &insp.vite_css).await.into_iter().collect();
                // Inherit shared shell/style files from parent, but NOT sibling view components.
                if insp.route_key == route_key_from_url(&parent_meta.url) {
                    for f in &parent_files {
                        if is_shared_affecting_file(f, &project.dir) {
                            child_files.insert(f.clone());
                        }
                    }
                }
                let step = FrontStep {
                    act: match action.act.as_str() {
                        "type" => FrontStepAct::Type,
                        "key" => FrontStepAct::Key,
                        _ => FrontStepAct::Click,
                    },
                    target: action.label.clone(),
                    value: action.value.clone(),
                };
                let mut steps = parent_steps.clone();
                steps.push(step);
                let mut selectors = parent_meta.selectors.clone();
                selectors.push(action.selector.clone());

                let state_idx = states.len();
                let state_id = format!("s{:03}", state_idx + 1);
                let state = FrontState {
                    id: state_id.clone(),
                    parent: Some(parent_id.clone()),
                    screen: insp.screen.clone(),
                    name: format!("po: {}", action.label),
                    steps,
                    files: child_files.into_iter().collect(),
                };
                seen_fp.insert(new_fp.clone(), state_idx);
                meta.insert(
                    state_id.clone(),
                    StateMeta {
                        fingerprint: new_fp.clone(),
                        url: insp.url.clone(),
                        selectors,
                    },
                );
                states.push(state.clone());

                capture_baseline_and_probe(
                    &page,
                    server.port,
                    &state,
                    &default_variant,
                    &probe_js,
                    opts.run_probe_during_map,
                    &mut baselines,
                    &mut views,
                    &mut problems_map,
                    &mut snapshot_ms_total,
                    &mut probe_ms_total,
                )
                .await;

                if node.depth + 1 < opts.max_depth {
                    queue.push_back(QueueNode {
                        state_idx,
                        depth: node.depth + 1,
                        actions: insp.actions,
                    });
                }

                run.states = states.len();
                run.views = views.len();
                run.checked = views.len();
                run.problems = problems_map.len();
                emit(
                    &mut on_event,
                    FrontEvent::States {
                        run: run_id.clone(),
                        states: vec![state],
                    },
                );
            }

            // Cheap return to parent state without full replay whenever possible!
            if current_fp.as_deref() != Some(parent_meta.fingerprint.as_str()) {
                let returned = try_cheap_return(
                    &page,
                    &parent_meta,
                    &insp.url,
                    action.is_link,
                    opts.step_timeout,
                )
                .await;
                if returned {
                    current_fp = Some(parent_meta.fingerprint.clone());
                } else {
                    current_fp = None;
                }
            }
        }
    }

    let crawl_ms = crawl_start.elapsed().as_millis() as u64;
    let coverage_ms = coverage.bench.cdp_coverage_ms + coverage.bench.sourcemap_ms;

    // Collect shared files detected across all states.
    let mut shared_files = BTreeSet::new();
    for st in &states {
        for f in &st.files {
            if is_shared_affecting_file(f, &project.dir) {
                shared_files.insert(f.clone());
            }
        }
    }

    let total_ms = total_start.elapsed().as_millis() as u64;
    let timing_ms = MapTiming {
        discover_ms,
        copy_ms,
        server_start_ms,
        browser_start_ms,
        crawl_ms,
        coverage_ms,
        snapshot_ms: snapshot_ms_total,
        screenshot_ms: 0,
        probe_ms: probe_ms_total,
        total_ms,
    };

    let map = FrontMap {
        version: 1,
        project,
        states: states.clone(),
        meta,
        baselines,
        skipped: skipped.clone(),
        shared_files: shared_files.into_iter().collect(),
        mapped_at: now_unix_ms(),
        timing_ms,
    };

    let problems: Vec<FrontProblem> = problems_map.into_values().collect();
    run.phase = if opts.cancel.is_cancelled() {
        FrontPhase::Stopped
    } else {
        FrontPhase::Done
    };
    run.ms = total_ms;
    run.states = states.len();
    run.views = views.len();
    run.checked = views.len();
    run.problems = problems.len();
    run.skipped = skipped;
    if budget_hit {
        run.reason = Some("Osiągnięto limit czasu lub liczby stanów — pominięte elementy są na liście skipped.".into());
    }

    emit(
        &mut on_event,
        FrontEvent::Views {
            run: run_id.clone(),
            views: views.clone(),
        },
    );
    if !problems.is_empty() {
        emit(
            &mut on_event,
            FrontEvent::Problems {
                run: run_id.clone(),
                problems: problems.clone(),
            },
        );
    }
    emit(&mut on_event, FrontEvent::Run { run: run.clone() });

    page.close().await;
    cdp.close().await;
    drop(chrome);
    drop(server);

    Ok(MapOutcome {
        map,
        run,
        views,
        problems,
        coverage_bench: coverage.bench,
    })
}

pub fn select_front(fronts: &[FrontProject], front_dir: Option<&str>) -> Result<FrontProject, String> {
    if fronts.is_empty() {
        return Err("Nie rozpoznano żadnego projektu frontowego w tym katalogu.".into());
    }
    if let Some(wanted) = front_dir {
        let wanted = wanted.trim_matches('/');
        fronts
            .iter()
            .find(|f| f.dir == wanted)
            .cloned()
            .ok_or_else(|| format!("Nie znaleziono frontu w podkatalogu `{wanted}`."))
    } else {
        Ok(fronts[0].clone())
    }
}

#[allow(clippy::too_many_arguments)]
async fn capture_baseline_and_probe(
    page: &CdpPage,
    server_port: u16,
    state: &FrontState,
    variant: &VariantSpec,
    probe_js: &str,
    run_probe_flag: bool,
    baselines: &mut BTreeMap<String, ViewBaseline>,
    views: &mut Vec<FrontView>,
    problems_map: &mut BTreeMap<String, FrontProblem>,
    snapshot_ms_total: &mut u64,
    probe_ms_total: &mut u64,
) {
    let _ = crate::check::apply_variant_post_nav(page, variant).await;
    let view_id = format!("{}:{}", state.id, variant.key());
    let mut status = FrontViewStatus::Ok;

    if let Ok((snap_hash, snap_ms)) = capture_dom_snapshot_hash(page, server_port).await {
        *snapshot_ms_total += snap_ms;
        baselines.insert(
            view_id.clone(),
            ViewBaseline {
                snapshot_hash: snap_hash,
                screenshot_hash: None,
            },
        );
    }

    if run_probe_flag {
        let net = page.take_stats().await;
        let js_errs = take_page_js_errors(page).await;
        if let Ok((report, pms)) = run_probe(page, probe_js, variant.size == FrontSize::Phone).await {
            *probe_ms_total += pms;
            let before = problems_map.len();
            merge_view_problems(
                problems_map,
                &view_id,
                &report,
                &net,
                &js_errs,
                &state.steps,
                &state.files,
            );
            if !report.problems.is_empty()
                || !js_errs.is_empty()
                || !net.js_errors.is_empty()
                || !net.failed_requests.is_empty()
                || problems_map.len() > before
            {
                status = FrontViewStatus::Problem;
            }
        }
    }

    views.push(FrontView {
        id: view_id,
        state: state.id.clone(),
        size: variant.size,
        theme: variant.theme.clone(),
        language: variant.language.clone(),
        data: Some(variant.data),
        status,
        changed: false,
    });
}

async fn try_cheap_return(
    page: &CdpPage,
    parent_meta: &StateMeta,
    current_url: &str,
    was_link: bool,
    step_timeout: Duration,
) -> bool {
    if current_url != parent_meta.url || was_link {
        let _ = page
            .eval_json("window.history.back()", Duration::from_secs(2))
            .await;
    } else {
        // Try Escape to close modals/popovers/menus cheaply.
        let _ = page
            .call(
                "Input.dispatchKeyEvent",
                json!({ "type": "rawKeyDown", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27 }),
                Duration::from_secs(2),
            )
            .await;
        let _ = page
            .call(
                "Input.dispatchKeyEvent",
                json!({ "type": "keyUp", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27 }),
                Duration::from_secs(2),
            )
            .await;
    }
    let _ = settle_page(page, 250).await;
    if let Ok(after) = inspect_page(page, step_timeout).await {
        let fp = state_fingerprint(&after.route_key, &after.skeleton);
        return fp == parent_meta.fingerprint;
    }
    false
}

pub async fn apply_viewport(
    page: &CdpPage,
    width: u32,
    height: u32,
    mobile: bool,
) -> Result<(), String> {
    page.call(
        "Emulation.setDeviceMetricsOverride",
        json!({
            "width": width,
            "height": height,
            "deviceScaleFactor": 1,
            "mobile": mobile,
        }),
        Duration::from_secs(3),
    )
    .await?;
    let _ = page
        .call(
            "Emulation.setTouchEmulationEnabled",
            json!({ "enabled": mobile }),
            Duration::from_secs(2),
        )
        .await;
    Ok(())
}

pub async fn navigate_and_settle(
    page: &CdpPage,
    url: &str,
    timeout: Duration,
) -> Result<(), String> {
    // Detect hash-only navigation on the same document vs full document load.
    let current_href = page
        .eval_json("location.href", Duration::from_secs(2))
        .await
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_default();

    let is_hash_only = same_doc_different_hash(&current_href, url);
    if !is_hash_only {
        // Mark the previous document so we never mistake its `complete` readyState for the new page.
        let _ = page
            .eval_json("globalThis.__frontPrevDoc = 1", Duration::from_secs(1))
            .await;
    }

    let nav = page
        .call("Page.navigate", json!({ "url": url }), timeout)
        .await?;
    if let Some(err) = nav.get("errorText").and_then(Value::as_str)
        && !err.is_empty()
    {
        return Err(err.to_string());
    }

    let deadline = Instant::now() + timeout;
    if is_hash_only {
        tokio::time::sleep(Duration::from_millis(60)).await;
        if page.has_active_in_flight().await {
            page.wait_network_idle(Duration::from_secs(4)).await;
        }
    } else {
        // Wait for the new document to commit and reach `complete` readyState.
        while Instant::now() < deadline {
            let ready = page
                .eval_json(
                    "!globalThis.__frontPrevDoc && document.readyState === 'complete'",
                    Duration::from_secs(2),
                )
                .await
                .ok()
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if ready {
                break;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        // Wait for SPA frameworks (React/Vue/Vite cold module transform, Tailwind v4) to mount visible content.
        // Exits immediately (in ~0ms) once content is visible; waits up to 20s only on cold heavy bundles.
        let mount_deadline = deadline.min(Instant::now() + Duration::from_secs(20));
        while Instant::now() < mount_deadline {
            let mounted = page
                .eval_json(
                    "Boolean(document.body && ((document.body.innerText || '').trim().length > 0 || document.querySelector('a,button,input,img,svg,canvas,h1,h2,main')))",
                    Duration::from_secs(2),
                )
                .await
                .ok()
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if mounted {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
    settle_page(page, 450).await?;
    Ok(())
}

fn same_doc_different_hash(a: &str, b: &str) -> bool {
    let (a_base, a_hash) = a.split_once('#').unwrap_or((a, ""));
    let (b_base, b_hash) = b.split_once('#').unwrap_or((b, ""));
    !a_base.is_empty() && a_base == b_base && a_hash != b_hash
}

pub async fn settle_page(page: &CdpPage, ms: u64) -> Result<(), String> {
    // 1. Let framework click/route handlers run so lazy ES imports & useEffect fetches start.
    let expr = format!(
        "(async () => globalThis.__frontEngine ? await globalThis.__frontEngine.settle({ms}) : null)()"
    );
    let _ = page
        .eval_json(&expr, Duration::from_millis(ms + 2500))
        .await?;
    // 2. Yield briefly so CDP Network events report newly started lazy chunks/fetches,
    //    then wait up to 1.5s if any local module/API request is in flight.
    tokio::time::sleep(Duration::from_millis(20)).await;
    if page.has_active_in_flight().await {
        page.wait_network_idle(Duration::from_millis(1500)).await;
        let _ = page
            .eval_json(
                "(async () => globalThis.__frontEngine ? await globalThis.__frontEngine.settle(200) : null)()",
                Duration::from_secs(3),
            )
            .await;
    }
    Ok(())
}

pub async fn replay_steps(
    page: &CdpPage,
    base_url: &str,
    steps: &[FrontStep],
    selectors: &[String],
    step_timeout: Duration,
) -> Result<(), String> {
    for (idx, step) in steps.iter().enumerate() {
        match step.act {
            FrontStepAct::Open => {
                let url = join_route_url(base_url, &step.target);
                navigate_and_settle(page, &url, step_timeout).await?;
            }
            FrontStepAct::Click => {
                let sel = selectors.get(idx).map(String::as_str).unwrap_or("");
                execute_action(page, "click", sel, &step.target, None, step_timeout).await?;
                settle_page(page, 220).await?;
            }
            FrontStepAct::Type => {
                let sel = selectors.get(idx).map(String::as_str).unwrap_or("");
                execute_action(
                    page,
                    "type",
                    sel,
                    &step.target,
                    step.value.as_deref(),
                    step_timeout,
                )
                .await?;
                settle_page(page, 180).await?;
            }
            FrontStepAct::Key => {
                execute_action(
                    page,
                    "key",
                    "",
                    &step.target,
                    step.value.as_deref(),
                    step_timeout,
                )
                .await?;
                settle_page(page, 180).await?;
            }
        }
    }
    Ok(())
}

pub async fn execute_action(
    page: &CdpPage,
    act: &str,
    selector: &str,
    label: &str,
    value: Option<&str>,
    timeout: Duration,
) -> Result<(), String> {
    let expr = perform_action_js(act, selector, label, value);
    let res = page.eval_json(&expr, timeout).await?;
    if res.get("ok").and_then(Value::as_bool) == Some(true) {
        Ok(())
    } else {
        Err(res
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("action failed")
            .to_string())
    }
}

pub async fn take_page_js_errors(page: &CdpPage) -> Vec<String> {
    page.eval_json(
        "globalThis.__frontEngine ? globalThis.__frontEngine.takeErrors() : []",
        Duration::from_secs(2),
    )
    .await
    .ok()
    .and_then(|v| serde_json::from_value::<Vec<String>>(v).ok())
    .unwrap_or_default()
}

async fn inspect_page(page: &CdpPage, timeout: Duration) -> Result<InspectedState, String> {
    let val = page.eval_json(INSPECT_STATE_JS, timeout).await?;
    serde_json::from_value(val).map_err(|e| format!("Failed to parse page inspection: {e}"))
}

async fn reset_coverage(page: &CdpPage) {
    let _ = page
        .call("Profiler.stopPreciseCoverage", json!({}), Duration::from_secs(2))
        .await;
    let _ = page
        .call(
            "Profiler.startPreciseCoverage",
            json!({ "callCount": false, "detailed": false }),
            Duration::from_secs(2),
        )
        .await;
    let _ = page
        .call("CSS.takeCoverageDelta", json!({}), Duration::from_secs(2))
        .await;
}

pub fn join_route_url(base_url: &str, route: &str) -> String {
    let base = base_url.trim_end_matches('/');
    if route.starts_with("http://") || route.starts_with("https://") {
        route.to_string()
    } else if route.starts_with('/') {
        format!("{base}{route}")
    } else {
        format!("{base}/{route}")
    }
}

fn route_key_from_url(raw: &str) -> String {
    let Ok(u) = url::Url::parse(raw) else {
        return "/".into();
    };
    let mut s = u.path().to_string();
    if let Some(frag) = u.fragment()
        && frag.starts_with('/')
    {
        s.push('#');
        s.push_str(frag.split('?').next().unwrap_or(frag));
    }
    s
}

fn record_skip(
    skipped: &mut Vec<FrontSkipped>,
    seen: &mut BTreeSet<String>,
    what: String,
    why: SkipWhy,
) {
    let key = format!("{:?}:{what}", why);
    if seen.insert(key) {
        skipped.push(FrontSkipped { what, why });
    }
}

fn emit(cb: &mut Option<&mut dyn FnMut(FrontEvent)>, event: FrontEvent) {
    if let Some(f) = cb.as_deref_mut() {
        f(event);
    }
}
