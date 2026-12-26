//! Automated state-tree mapper matching `packages/protocol/src/front.ts`:
//! - Stable deterministic state IDs (`stable_state_id` from route + steps, never sequential `s001`).
//! - Zero hardcoded Polish Desk UI text in state/skip/error data (state `name` is `""` or exact clicked label).
//! - Clean browser isolation per path: dedicated `BrowserContext`, `clear_browser_state` before replay,
//!   and cheap-return to parent ONLY when both layout fingerprint AND `storageDigest()` match.
//! - Compile error overlay detection (`FrontReason::Code` + log) and server liveness checks (`FrontReason::Lost`).
//! - Persists full views, problems, known action slots, and newest run so `FrontMap::to_snapshot()` works.

use crate::cdp::{CdpBrowser, CdpPage, JsRuntimeError};
use crate::chrome::HeadlessChrome;
use crate::config::FrontConfig;
use crate::coverage::{CoverageBench, CoverageCollector, is_shared_affecting_file};
use crate::discover::{discover_fronts, discover_static_routes};
use crate::launch::{RunningServer, classify_startup_error};
use crate::probe::{
    ProbeConfig, collect_view_findings, reconcile_problems, run_probe, view_has_open_problem,
};
use crate::resources::CancelToken;
use crate::scripts::{DETERMINISM_INIT_JS, INSPECT_STATE_JS, perform_action_js};
use crate::snapshot::{capture_dom_snapshot_hash, capture_screenshot, state_fingerprint};
use crate::types::{
    FrontDataMode, FrontEvent, FrontMap, FrontPhase, FrontProblem, FrontProject, FrontReason,
    FrontRun, FrontRunScope, FrontShot, FrontSize, FrontSkipped, FrontState, FrontStep,
    FrontStepAct, FrontView, FrontViewStatus, MapTiming, SkipWhy, StateMeta, VariantSpec,
    ViewBaseline, now_unix_ms, stable_state_id,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::RwLock;

#[derive(Debug, Clone)]
pub struct MapOptions {
    pub front_dir: Option<String>,
    pub config_path: Option<PathBuf>,
    pub max_states: usize,
    pub max_depth: usize,
    pub timeout: Duration,
    pub step_timeout: Duration,
    pub server_timeout: Duration,
    pub probe: ProbeConfig,
    pub run_probe_during_map: bool,
    pub save_screenshots_dir: Option<PathBuf>,
    pub cancel: CancelToken,
}

impl Default for MapOptions {
    fn default() -> Self {
        Self {
            front_dir: None,
            config_path: None,
            max_states: 80,
            max_depth: 4,
            timeout: Duration::from_secs(180),
            step_timeout: Duration::from_secs(8),
            server_timeout: Duration::from_secs(75),
            probe: ProbeConfig::default(),
            run_probe_during_map: true,
            save_screenshots_dir: None,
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
pub(crate) struct InspectedAction {
    pub act: String,
    pub label: String,
    pub selector: String,
    pub slot: String,
    #[serde(default)]
    pub value: Option<String>,
    #[serde(default)]
    pub is_link: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InspectedState {
    pub skeleton: String,
    pub route_key: String,
    pub url: String,
    pub screen: String,
    pub login_detected: bool,
    pub server_error: bool,
    #[serde(default)]
    pub compile_error: Option<String>,
    #[serde(default)]
    pub vite_css: Vec<String>,
    #[serde(default)]
    pub actions: Vec<InspectedAction>,
}

struct QueueNode {
    state_idx: usize,
    depth: usize,
    actions: Vec<InspectedAction>,
}

/// Discover, launch in isolation + OS sandbox, crawl, and build a `FrontMap` for `project_root`.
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
        scope: FrontRunScope::Map,
        changed_files: Vec::new(),
        phase: FrontPhase::Starting,
        started_at,
        ms: 0,
        states: 0,
        views: 0,
        checked: 0,
        changed: 0,
        problems: 0,
        reason: None,
        log: None,
        skipped: Vec::new(),
    };
    emit(&mut on_event, FrontEvent::Run { run: run.clone() });

    let config = Arc::new(FrontConfig::load(
        Path::new(&project.root),
        opts.config_path.as_deref(),
    )?);

    let (mut server, copy_ms, server_start_ms) =
        match RunningServer::start(&project, opts.server_timeout).await {
            Ok(v) => v,
            Err(e) => {
                run.phase = FrontPhase::Failed;
                run.reason = Some(reason_from_startup_error(&e));
                run.log = Some(e.clone());
                run.ms = total_start.elapsed().as_millis() as u64;
                emit(&mut on_event, FrontEvent::Run { run });
                return Err(e);
            }
        };

    let (chrome, browser_start_ms) = match HeadlessChrome::launch(server.port).await {
        Ok(v) => v,
        Err(e) => {
            run.phase = FrontPhase::Failed;
            run.reason = Some(FrontReason::Browser);
            run.log = Some(e.clone());
            run.ms = total_start.elapsed().as_millis() as u64;
            emit(&mut on_event, FrontEvent::Run { run });
            return Err(e);
        }
    };
    let cdp = CdpBrowser::connect(&chrome.browser_ws_url).await?;
    let data_mode = Arc::new(RwLock::new(FrontDataMode::Normal));

    let page = cdp
        .new_page(server.port, config.clone(), data_mode.clone())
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
    let mut views_map: BTreeMap<String, FrontView> = BTreeMap::new();
    let mut problems_store: BTreeMap<String, FrontProblem> = BTreeMap::new();
    let mut skipped: Vec<FrontSkipped> = Vec::new();
    let mut skipped_keys: BTreeSet<String> = BTreeSet::new();
    let mut seen_fp: HashMap<String, usize> = HashMap::new();
    let mut queue: VecDeque<QueueNode> = VecDeque::new();
    let mut snapshot_ms_total = 0u64;
    let mut screenshot_ms_total = 0u64;
    let mut probe_ms_total = 0u64;
    let mut fatal_reason: Option<(FrontReason, Option<String>)> = None;

    let front_abs = if project.dir.is_empty() {
        Path::new(&project.root).to_path_buf()
    } else {
        Path::new(&project.root).join(&project.dir)
    };
    let initial_routes = discover_static_routes(&front_abs);

    // Phase 1: Seed depth-0 states from statically discovered routes (clean browser state each time).
    for route in initial_routes {
        if opts.cancel.is_cancelled() {
            fatal_reason = Some((FrontReason::Person, None));
            record_skip(&mut skipped, &mut skipped_keys, route, SkipWhy::Time);
            continue;
        }
        if !server.alive() {
            fatal_reason = Some((FrontReason::Lost, Some(server.log_tail())));
            break;
        }
        if Instant::now() >= crawl_deadline || states.len() >= opts.max_states {
            if fatal_reason.is_none() {
                fatal_reason = Some((FrontReason::Limit, None));
            }
            record_skip(&mut skipped, &mut skipped_keys, route, SkipWhy::Time);
            continue;
        }

        page.clear_browser_state(&server.base_url).await;
        let target_url = join_route_url(&server.base_url, &route);
        reset_coverage(&page).await;
        let _ = page.take_stats().await;
        if navigate_and_settle(&page, &target_url, initial_timeout)
            .await
            .is_err()
        {
            record_skip(&mut skipped, &mut skipped_keys, route, SkipWhy::Unreachable);
            continue;
        }
        let _ = crate::check::apply_variant_post_nav(&page, &default_variant, &config).await;

        let Ok(insp) = inspect_page(&page, initial_timeout).await else {
            record_skip(&mut skipped, &mut skipped_keys, route, SkipWhy::Unreachable);
            continue;
        };
        if let Some(compile_err) = insp.compile_error {
            fatal_reason = Some((FrontReason::Code, Some(compile_err)));
            break;
        }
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
        let steps = vec![FrontStep {
            act: FrontStepAct::Open,
            target: route.clone(),
            value: None,
        }];
        let state_id = stable_state_id(&steps);
        let state_idx = states.len();
        let state = FrontState {
            id: state_id.clone(),
            screen: insp.screen.clone(),
            // Empty name means the screen as it opens (no Polish Desk text!).
            name: String::new(),
            parent: None,
            steps,
            files,
        };
        seen_fp.insert(fp.clone(), state_idx);
        meta.insert(
            state_id.clone(),
            StateMeta {
                fingerprint: fp,
                url: insp.url.clone(),
                selectors: vec![String::new()],
                known_actions: insp.actions.iter().map(|a| a.slot.clone()).collect(),
            },
        );
        states.push(state.clone());

        let view = capture_baseline_and_probe(
            &page,
            server.port,
            Path::new(&project.root),
            &server.copy_root,
            &project.dir,
            &state,
            &default_variant,
            &config,
            &probe_js,
            opts.run_probe_during_map,
            opts.save_screenshots_dir.as_deref(),
            &mut baselines,
            &mut problems_store,
            &mut snapshot_ms_total,
            &mut screenshot_ms_total,
            &mut probe_ms_total,
        )
        .await;
        views_map.insert(view.id.clone(), view);

        queue.push_back(QueueNode {
            state_idx,
            depth: 0,
            actions: insp.actions,
        });

        run.states = states.len();
        run.views = views_map.len();
        run.checked = views_map.len();
        run.problems = problems_store
            .values()
            .filter(|p| {
                !matches!(
                    p.status,
                    crate::types::FrontProblemStatus::Fixed
                        | crate::types::FrontProblemStatus::Kept
                )
            })
            .count();
        emit(
            &mut on_event,
            FrontEvent::States {
                run: run_id.clone(),
                states: vec![state],
            },
        );
    }

    // Phase 2: BFS tree exploration of interactive controls.
    let mut current_fp: Option<String> = None;

    while let Some(node) = queue.pop_front() {
        if fatal_reason.is_some() {
            break;
        }
        if opts.cancel.is_cancelled() {
            fatal_reason = Some((FrontReason::Person, None));
            record_skip(
                &mut skipped,
                &mut skipped_keys,
                states[node.state_idx].screen.clone(),
                SkipWhy::Time,
            );
            break;
        }
        if !server.alive() {
            fatal_reason = Some((FrontReason::Lost, Some(server.log_tail())));
            break;
        }
        if Instant::now() >= crawl_deadline {
            fatal_reason = Some((FrontReason::Limit, None));
            record_skip(
                &mut skipped,
                &mut skipped_keys,
                states[node.state_idx].screen.clone(),
                SkipWhy::Time,
            );
            continue;
        }
        if node.depth >= opts.max_depth {
            if !node.actions.is_empty() {
                record_skip(
                    &mut skipped,
                    &mut skipped_keys,
                    states[node.state_idx].screen.clone(),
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
            if opts.cancel.is_cancelled() {
                fatal_reason = Some((FrontReason::Person, None));
                record_skip(&mut skipped, &mut skipped_keys, action.label, SkipWhy::Time);
                break;
            }
            if !server.alive() {
                fatal_reason = Some((FrontReason::Lost, Some(server.log_tail())));
                break;
            }
            if Instant::now() >= crawl_deadline || states.len() >= opts.max_states {
                fatal_reason = Some((FrontReason::Limit, None));
                record_skip(&mut skipped, &mut skipped_keys, action.label, SkipWhy::Time);
                continue;
            }

            // Ensure clean parent state before clicking.
            if current_fp.as_deref() != Some(parent_meta.fingerprint.as_str()) {
                if replay_steps(
                    &page,
                    &server.base_url,
                    &parent_steps,
                    &parent_meta.selectors,
                    opts.step_timeout,
                    &default_variant,
                    &config,
                )
                .await
                .is_err()
                {
                    record_skip(
                        &mut skipped,
                        &mut skipped_keys,
                        states[node.state_idx].screen.clone(),
                        SkipWhy::Unreachable,
                    );
                    current_fp = None;
                    break;
                }
                current_fp = Some(parent_meta.fingerprint.clone());
            }

            // Snapshot browser storage before clicking so cheap-return only fires when storage didn't mutate.
            let storage_before = read_storage_digest(&page).await;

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
            if let Some(compile_err) = insp.compile_error {
                fatal_reason = Some((FrontReason::Code, Some(compile_err)));
                break;
            }
            let new_fp = state_fingerprint(&insp.route_key, &insp.skeleton);
            current_fp = Some(new_fp.clone());

            if insp.server_error {
                record_skip(&mut skipped, &mut skipped_keys, action.label, SkipWhy::Server);
                continue;
            }
            if insp.login_detected {
                record_skip(&mut skipped, &mut skipped_keys, action.label.clone(), SkipWhy::Login);
            }

            if !seen_fp.contains_key(&new_fp) {
                let mut child_files: BTreeSet<String> = coverage
                    .collect_state_files(&page, &insp.vite_css)
                    .await
                    .into_iter()
                    .collect();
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

                let state_id = stable_state_id(&steps);
                let state_idx = states.len();
                let state = FrontState {
                    id: state_id.clone(),
                    screen: insp.screen.clone(),
                    // Exact text of clicked element (no "po: ..." prefix!).
                    name: action.label.clone(),
                    parent: Some(parent_id.clone()),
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
                        known_actions: insp.actions.iter().map(|a| a.slot.clone()).collect(),
                    },
                );
                states.push(state.clone());

                let view = capture_baseline_and_probe(
                    &page,
                    server.port,
                    Path::new(&project.root),
                    &server.copy_root,
                    &project.dir,
                    &state,
                    &default_variant,
                    &config,
                    &probe_js,
                    opts.run_probe_during_map,
                    opts.save_screenshots_dir.as_deref(),
                    &mut baselines,
                    &mut problems_store,
                    &mut snapshot_ms_total,
                    &mut screenshot_ms_total,
                    &mut probe_ms_total,
                )
                .await;
                views_map.insert(view.id.clone(), view);

                if node.depth + 1 < opts.max_depth {
                    queue.push_back(QueueNode {
                        state_idx,
                        depth: node.depth + 1,
                        actions: insp.actions,
                    });
                }

                run.states = states.len();
                run.views = views_map.len();
                run.checked = views_map.len();
                emit(
                    &mut on_event,
                    FrontEvent::States {
                        run: run_id.clone(),
                        states: vec![state],
                    },
                );
            }

            // Cheap return to parent ONLY when BOTH layout fingerprint AND storage digest match!
            let storage_after = read_storage_digest(&page).await;
            if current_fp.as_deref() == Some(parent_meta.fingerprint.as_str()) {
                if storage_after != storage_before {
                    current_fp = None;
                }
            } else {
                let returned = try_cheap_return(
                    &page,
                    &parent_meta,
                    &insp.url,
                    action.is_link,
                    &storage_before,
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
        screenshot_ms: screenshot_ms_total,
        probe_ms: probe_ms_total,
        total_ms,
    };

    let views: Vec<FrontView> = views_map.values().cloned().collect();
    let problems: Vec<FrontProblem> = problems_store.values().cloned().collect();

    run.phase = match fatal_reason {
        Some((FrontReason::Person, _)) => FrontPhase::Stopped,
        Some((FrontReason::Code | FrontReason::Lost | FrontReason::Browser | FrontReason::Timeout, _)) => {
            FrontPhase::Failed
        }
        Some((FrontReason::Limit, _)) | None => FrontPhase::Done,
        _ => FrontPhase::Failed,
    };
    if let Some((reason, log)) = fatal_reason {
        run.reason = Some(reason);
        run.log = log;
    }
    run.ms = total_ms;
    run.states = states.len();
    run.views = views.len();
    run.checked = views.len();
    run.problems = problems
        .iter()
        .filter(|p| {
            !matches!(
                p.status,
                crate::types::FrontProblemStatus::Fixed | crate::types::FrontProblemStatus::Kept
            )
        })
        .count();
    run.skipped = skipped.clone();

    let map = FrontMap {
        version: 2,
        project,
        last_run: Some(run.clone()),
        states: states.clone(),
        views: views_map,
        problems: problems_store,
        meta,
        baselines,
        skipped,
        shared_files: shared_files.into_iter().collect(),
        mapped_at: now_unix_ms(),
        timing_ms,
    };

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

pub fn select_front(
    fronts: &[FrontProject],
    front_dir: Option<&str>,
) -> Result<FrontProject, String> {
    if fronts.is_empty() {
        return Err("No web frontend detected in this directory.".into());
    }
    if let Some(wanted) = front_dir {
        let wanted = wanted.trim_matches('/');
        fronts
            .iter()
            .find(|f| f.dir == wanted)
            .cloned()
            .ok_or_else(|| format!("Frontend subdirectory `{wanted}` not found."))
    } else {
        Ok(fronts[0].clone())
    }
}

pub fn reason_from_startup_error(err: &str) -> FrontReason {
    match classify_startup_error(err) {
        "packages" => FrontReason::Packages,
        "command" => FrontReason::Command,
        "code" => FrontReason::Code,
        "timeout" => FrontReason::Timeout,
        _ => FrontReason::Lost,
    }
}

#[allow(clippy::too_many_arguments)]
async fn capture_baseline_and_probe(
    page: &CdpPage,
    server_port: u16,
    project_root: &Path,
    copy_root: &Path,
    front_dir: &str,
    state: &FrontState,
    variant: &VariantSpec,
    config: &FrontConfig,
    probe_js: &str,
    run_probe_flag: bool,
    shots_dir: Option<&Path>,
    baselines: &mut BTreeMap<String, ViewBaseline>,
    problems_store: &mut BTreeMap<String, FrontProblem>,
    snapshot_ms_total: &mut u64,
    screenshot_ms_total: &mut u64,
    probe_ms_total: &mut u64,
) -> FrontView {
    let _ = crate::check::apply_variant_post_nav(page, variant, config).await;
    let view_id = format!("{}:{}", state.id, variant.key());
    let (vw, vh, _) = variant.size.viewport();

    let mut shot: Option<FrontShot> = None;
    let mut screenshot_hash: Option<String> = None;
    if let Some(dir) = shots_dir
        && let Ok((png_bytes, png_hash, sms)) = capture_screenshot(page).await
    {
        *screenshot_ms_total += sms;
        let safe = view_id.replace(':', "_");
        let name = format!("{safe}-{}.png", &png_hash[..12]);
        let _ = std::fs::create_dir_all(dir);
        let _ = std::fs::write(dir.join(&name), &png_bytes);
        shot = Some(FrontShot {
            name,
            width: vw,
            height: vh,
        });
        screenshot_hash = Some(png_hash);
    }

    if let Ok((snap_hash, snap_ms)) = capture_dom_snapshot_hash(page, server_port).await {
        *snapshot_ms_total += snap_ms;
        baselines.insert(
            view_id.clone(),
            ViewBaseline {
                snapshot_hash: snap_hash,
                screenshot_hash,
                shot: shot.clone(),
            },
        );
    }

    if run_probe_flag {
        let net = page.take_stats().await;
        let js_errs = take_page_js_errors(page).await;
        if let Ok((report, pms)) = run_probe(page, probe_js, variant.size == FrontSize::Phone).await {
            *probe_ms_total += pms;
            let findings = collect_view_findings(
                &view_id,
                &report,
                &net,
                &js_errs,
                &state.steps,
                project_root,
                copy_root,
                front_dir,
            );
            let checked: BTreeSet<String> = [view_id.clone()].into_iter().collect();
            let observed: BTreeMap<String, Vec<FrontProblem>> =
                [(view_id.clone(), findings)].into_iter().collect();
            reconcile_problems(problems_store, &checked, &observed);
        }
    }

    let status = if view_has_open_problem(problems_store, &view_id) {
        FrontViewStatus::Problem
    } else {
        FrontViewStatus::Ok
    };

    FrontView {
        id: view_id,
        state: state.id.clone(),
        size: variant.size,
        theme: variant.theme.clone(),
        language: variant.language.clone(),
        data: variant.data,
        status,
        changed: false,
        shot,
        before: None,
    }
}

pub async fn read_storage_digest(page: &CdpPage) -> String {
    page.eval_json(
        "globalThis.__frontEngine ? globalThis.__frontEngine.storageDigest() : ''",
        Duration::from_secs(2),
    )
    .await
    .ok()
    .and_then(|v| v.as_str().map(str::to_string))
    .unwrap_or_default()
}

async fn try_cheap_return(
    page: &CdpPage,
    parent_meta: &StateMeta,
    current_url: &str,
    was_link: bool,
    storage_before: &str,
    step_timeout: Duration,
) -> bool {
    if current_url != parent_meta.url || was_link {
        let _ = page
            .eval_json("window.history.back()", Duration::from_secs(2))
            .await;
    } else {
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
    let storage_after = read_storage_digest(page).await;
    if storage_after != storage_before {
        return false;
    }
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
    let current_href = page
        .eval_json("location.href", Duration::from_secs(2))
        .await
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_default();

    let is_hash_only = same_doc_different_hash(&current_href, url);
    if !is_hash_only {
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
        let mount_deadline = deadline.min(Instant::now() + Duration::from_secs(20));
        while Instant::now() < mount_deadline {
            let mounted = page
                .eval_json(
                    "Boolean(document.body && ((document.body.innerText || '').trim().length > 0 || document.querySelector('a,button,input,img,svg,canvas,h1,h2,main,vite-error-overlay')))",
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
    let expr = format!(
        "(async () => globalThis.__frontEngine ? await globalThis.__frontEngine.settle({ms}) : null)()"
    );
    let _ = page
        .eval_json(&expr, Duration::from_millis(ms + 2500))
        .await?;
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

/// Replay a state's shortest step sequence from a CLEAN browser state (cookies & storage cleared
/// before step 0, declarative variant storage applied from `FrontConfig`).
pub async fn replay_steps(
    page: &CdpPage,
    base_url: &str,
    steps: &[FrontStep],
    selectors: &[String],
    step_timeout: Duration,
    variant: &VariantSpec,
    config: &FrontConfig,
) -> Result<(), String> {
    page.clear_browser_state(base_url).await;
    for (idx, step) in steps.iter().enumerate() {
        match step.act {
            FrontStepAct::Open => {
                let url = join_route_url(base_url, &step.target);
                navigate_and_settle(page, &url, step_timeout).await?;
                let _ = crate::check::apply_variant_post_nav(page, variant, config).await;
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

pub async fn take_page_js_errors(page: &CdpPage) -> Vec<JsRuntimeError> {
    #[derive(Deserialize)]
    struct RawErr {
        message: String,
        #[serde(default)]
        source: Option<String>,
        #[serde(default)]
        line: Option<u32>,
    }
    page.eval_json(
        "globalThis.__frontEngine ? globalThis.__frontEngine.takeErrors() : []",
        Duration::from_secs(2),
    )
    .await
    .ok()
    .and_then(|v| serde_json::from_value::<Vec<RawErr>>(v).ok())
    .map(|list| {
        list.into_iter()
            .map(|e| JsRuntimeError {
                message: e.message,
                source: e.source,
                line: e.line,
            })
            .collect()
    })
    .unwrap_or_default()
}

pub(crate) async fn inspect_page(
    page: &CdpPage,
    timeout: Duration,
) -> Result<InspectedState, String> {
    let val = page.eval_json(INSPECT_STATE_JS, timeout).await?;
    serde_json::from_value(val).map_err(|e| format!("Failed to parse page inspection: {e}"))
}

pub(crate) async fn reset_coverage(page: &CdpPage) {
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

pub(crate) fn route_key_from_url(raw: &str) -> String {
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
