//! Fast incremental checker with warm server & isolated-context page pool:
//! - Item 7: Preserves existing problems on unchanged views; reconciles `new` -> `fixed` -> `back` & `kept`.
//! - Item 8: Diffs real project directory against `copy_root` (no `git status` blindness); restarts
//!   the server automatically when `package.json` or lockfiles change.
//! - Item 9: Re-discovers new static routes and new action slots on affected states; removes
//!   unreachable states and emits `FrontEvent::Gone`.
//! - Item 10: Never turns worker panics, dead servers, missing pages, or incomplete checks into
//!   `done`; detects Vite/Next compile error overlays as `FrontReason::Code` + log.
//! - Item 13: Dedicated `BrowserContext` per page tab + `clear_browser_state` before every path.
//! - Item 15/18: Full `front.ts` contract (`FrontShot` versioned names + `before`, `FrontSnapshot`,
//!   `FrontConfig` loaded from external path with zero project-specific logic).

use crate::cdp::{CdpBrowser, CdpPage};
use crate::chrome::HeadlessChrome;
use crate::config::FrontConfig;
use crate::coverage::{CoverageCollector, is_shared_affecting_file};
use crate::discover::discover_static_routes;
use crate::launch::RunningServer;
use crate::map::{
    apply_viewport, execute_action, inspect_page, join_route_url, navigate_and_settle,
    replay_steps, reset_coverage, settle_page, take_page_js_errors,
};
use crate::probe::{
    ProbeConfig, collect_view_findings, reconcile_problems, run_probe, view_has_open_problem,
};
use crate::resources::{CancelToken, adaptive_page_concurrency};
use crate::scripts::{DETECT_COMPILE_ERROR_JS, DETERMINISM_INIT_JS};
use crate::snapshot::{capture_dom_snapshot_hash, capture_screenshot, state_fingerprint};
use crate::sync::sync_and_diff_copy;
use crate::types::{
    CheckTiming, FrontDataMode, FrontEvent, FrontMap, FrontPhase, FrontProblem, FrontProject,
    FrontReason, FrontRun, FrontRunScope, FrontShot, FrontSize, FrontState, FrontStep,
    FrontStepAct, FrontView, FrontViewStatus, StateMeta, VariantSpec, ViewBaseline, now_unix_ms,
    stable_state_id,
};
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, RwLock};

#[derive(Debug, Clone)]
pub struct CheckOptions {
    /// Optional explicit changed files (overrides automatic copy-vs-project diff when non-empty).
    pub changed_files: Vec<String>,
    pub all_states: bool,
    pub variants: Vec<VariantSpec>,
    pub config_path: Option<PathBuf>,
    pub step_timeout: Duration,
    pub server_timeout: Duration,
    pub concurrency: Option<usize>,
    pub probe: ProbeConfig,
    pub force_screenshots: bool,
    pub probe_unchanged: bool,
    pub update_baseline: bool,
    pub save_screenshots_dir: Option<PathBuf>,
    pub cancel: CancelToken,
}

impl Default for CheckOptions {
    fn default() -> Self {
        Self {
            changed_files: Vec::new(),
            all_states: false,
            variants: Vec::new(),
            config_path: None,
            step_timeout: Duration::from_secs(8),
            server_timeout: Duration::from_secs(75),
            concurrency: None,
            probe: ProbeConfig::default(),
            force_screenshots: false,
            probe_unchanged: false,
            update_baseline: false,
            save_screenshots_dir: None,
            cancel: CancelToken::new(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct CheckOutcome {
    pub run: FrontRun,
    pub views: Vec<FrontView>,
    pub problems: Vec<FrontProblem>,
    pub timing: CheckTiming,
}

/// Persistent warm session holding the isolated sandboxed server, locked-down headless Chrome,
/// persistent CDP connection, and a pool of isolated-`BrowserContext` page tabs.
pub struct WarmSession {
    pub project: FrontProject,
    pub config: Arc<FrontConfig>,
    pub server: RunningServer,
    pub chrome: HeadlessChrome,
    pub cdp: CdpBrowser,
    pub pages: Vec<CdpPage>,
    pub copy_ms: u64,
    pub server_start_ms: u64,
    pub browser_start_ms: u64,
}

impl WarmSession {
    pub async fn start(
        project: FrontProject,
        config_path: Option<&Path>,
        server_timeout: Duration,
        requested_pages: Option<usize>,
    ) -> Result<Self, String> {
        let config = Arc::new(FrontConfig::load(Path::new(&project.root), config_path)?);
        let (server, copy_ms, server_start_ms) =
            RunningServer::start(&project, server_timeout).await?;
        let (chrome, browser_start_ms) = HeadlessChrome::launch(server.port).await?;
        let cdp = CdpBrowser::connect(&chrome.browser_ws_url).await?;
        let page_count = adaptive_page_concurrency(requested_pages);

        let mut pages = Vec::with_capacity(page_count);
        for _ in 0..page_count {
            let data_mode = Arc::new(RwLock::new(FrontDataMode::Normal));
            let page = cdp
                .new_page(server.port, config.clone(), data_mode)
                .await?;
            page.add_init_script(DETERMINISM_INIT_JS).await?;
            let (vw, vh, mobile) = FrontSize::Desktop.viewport();
            apply_viewport(&page, vw, vh, mobile).await?;
            pages.push(page);
        }

        Ok(Self {
            project,
            config,
            server,
            chrome,
            cdp,
            pages,
            copy_ms,
            server_start_ms,
            browser_start_ms,
        })
    }

    /// Restart the dev server and browser cleanly (used when `package.json` or a lockfile changes).
    pub async fn restart(
        &mut self,
        server_timeout: Duration,
        requested_pages: Option<usize>,
    ) -> Result<(), String> {
        let old_pages = std::mem::take(&mut self.pages);
        for p in old_pages {
            p.close().await;
        }
        self.cdp.close().await;
        self.chrome.stop();
        self.server.stop();

        let (server, copy_ms, server_start_ms) =
            RunningServer::start(&self.project, server_timeout).await?;
        let (chrome, browser_start_ms) = HeadlessChrome::launch(server.port).await?;
        let cdp = CdpBrowser::connect(&chrome.browser_ws_url).await?;
        let page_count = adaptive_page_concurrency(requested_pages);
        let mut pages = Vec::with_capacity(page_count);
        for _ in 0..page_count {
            let data_mode = Arc::new(RwLock::new(FrontDataMode::Normal));
            let page = cdp
                .new_page(server.port, self.config.clone(), data_mode)
                .await?;
            page.add_init_script(DETERMINISM_INIT_JS).await?;
            let (vw, vh, mobile) = FrontSize::Desktop.viewport();
            apply_viewport(&page, vw, vh, mobile).await?;
            pages.push(page);
        }

        self.server = server;
        self.chrome = chrome;
        self.cdp = cdp;
        self.pages = pages;
        self.copy_ms = copy_ms;
        self.server_start_ms = server_start_ms;
        self.browser_start_ms = browser_start_ms;
        Ok(())
    }

    /// Run a fast incremental check on the already-warm server and page pool.
    pub async fn check(
        &mut self,
        map: &mut FrontMap,
        opts: &CheckOptions,
        mut on_event: Option<&mut dyn FnMut(FrontEvent)>,
    ) -> Result<CheckOutcome, String> {
        let total_start = Instant::now();
        let run_id = format!("check-{}", now_unix_ms());
        let started_at = now_unix_ms();

        // Reload external/project config if explicitly specified.
        if opts.config_path.is_some()
            && let Ok(cfg) = FrontConfig::load(
                Path::new(&map.project.root),
                opts.config_path.as_deref(),
            )
        {
            self.config = Arc::new(cfg);
        }

        // Item 8: Compare real project directory against `copy_root` (works after commits & branch switches!).
        let impact_start = Instant::now();
        let sync_diff = sync_and_diff_copy(
            Path::new(&map.project.root),
            &self.server.copy_root,
            &map.project.dir,
        )?;
        if sync_diff.needs_restart {
            self.restart(opts.server_timeout, opts.concurrency).await?;
        }

        let changed_files = if !opts.changed_files.is_empty() {
            // Also ensure explicitly passed files are synced.
            let root = Path::new(&map.project.root);
            for rel in &opts.changed_files {
                let _ = self.server.sync_changed_file(root, rel);
            }
            opts.changed_files.clone()
        } else {
            sync_diff.changed_files.clone()
        };

        if !changed_files.is_empty() && self.project.start != "builtin:static" {
            tokio::time::sleep(Duration::from_millis(180)).await;
        }

        let scope = if opts.all_states || changed_files.is_empty() {
            FrontRunScope::All
        } else {
            FrontRunScope::Changed
        };

        let mut run = FrontRun {
            id: run_id.clone(),
            scope,
            changed_files: if scope == FrontRunScope::Changed {
                changed_files.clone()
            } else {
                Vec::new()
            },
            phase: FrontPhase::Checking,
            started_at,
            ms: 0,
            states: map.states.len(),
            views: 0,
            checked: 0,
            changed: 0,
            problems: map.open_problem_count(),
            reason: None,
            log: None,
            skipped: map.skipped.clone(),
        };

        // Fail loudly if server died or no pages are available (Item 10).
        if !self.server.alive() || self.pages.is_empty() {
            run.phase = FrontPhase::Failed;
            run.reason = Some(FrontReason::Lost);
            run.log = Some(self.server.log_tail());
            run.ms = total_start.elapsed().as_millis() as u64;
            map.last_run = Some(run.clone());
            emit(&mut on_event, FrontEvent::Run { run: run.clone() });
            return Ok(CheckOutcome {
                run,
                views: map.views.values().cloned().collect(),
                problems: map.problems.values().cloned().collect(),
                timing: CheckTiming {
                    impact_ms: impact_start.elapsed().as_millis() as u64,
                    total_ms: total_start.elapsed().as_millis() as u64,
                    states_total: map.states.len(),
                    ..CheckTiming::default()
                },
            });
        }

        // Item 9: Discover any NEW static routes added since the last map/check!
        let mut newly_added_states = Vec::<FrontState>::new();
        let default_variant = opts
            .variants
            .first()
            .cloned()
            .unwrap_or_else(|| VariantSpec {
                size: FrontSize::Desktop,
                theme: map
                    .project
                    .themes
                    .first()
                    .cloned()
                    .unwrap_or_else(|| "light".into()),
                language: map
                    .project
                    .languages
                    .first()
                    .cloned()
                    .unwrap_or_else(|| "en".into()),
                data: FrontDataMode::Normal,
            });
        let step_timeout = if self.project.label.contains("Next") {
            opts.step_timeout.max(Duration::from_secs(25))
        } else {
            opts.step_timeout
        };
        let front_abs = if map.project.dir.is_empty() {
            Path::new(&map.project.root).to_path_buf()
        } else {
            Path::new(&map.project.root).join(&map.project.dir)
        };
        let current_routes = discover_static_routes(&front_abs);
        let known_open_routes: BTreeSet<String> = map
            .states
            .iter()
            .filter_map(|s| {
                (s.steps.len() == 1 && s.steps[0].act == FrontStepAct::Open)
                    .then(|| s.steps[0].target.clone())
            })
            .collect();
        let new_routes: Vec<String> = current_routes
            .iter()
            .filter(|r| !known_open_routes.contains(*r))
            .cloned()
            .collect();

        if !new_routes.is_empty() && !self.pages.is_empty() {
            let mut cov = CoverageCollector::new(
                Path::new(&map.project.root),
                &self.server.copy_root,
                &map.project.dir,
                self.server.port,
            );
            cov.enable(&self.pages[0]).await;
            for route in new_routes {
                self.pages[0].clear_browser_state(&self.server.base_url).await;
                let url = join_route_url(&self.server.base_url, &route);
                reset_coverage(&self.pages[0]).await;
                if navigate_and_settle(&self.pages[0], &url, step_timeout)
                    .await
                    .is_ok()
                {
                    let _ = apply_variant_post_nav(&self.pages[0], &default_variant, &self.config)
                        .await;
                    if let Ok(insp) = inspect_page(&self.pages[0], step_timeout).await {
                        if let Some(compile_err) = insp.compile_error {
                            run.phase = FrontPhase::Failed;
                            run.reason = Some(FrontReason::Code);
                            run.log = Some(compile_err);
                            run.ms = total_start.elapsed().as_millis() as u64;
                            map.last_run = Some(run.clone());
                            emit(&mut on_event, FrontEvent::Run { run: run.clone() });
                            return Ok(CheckOutcome {
                                run,
                                views: map.views.values().cloned().collect(),
                                problems: map.problems.values().cloned().collect(),
                                timing: CheckTiming {
                                    impact_ms: impact_start.elapsed().as_millis() as u64,
                                    total_ms: total_start.elapsed().as_millis() as u64,
                                    states_total: map.states.len(),
                                    ..CheckTiming::default()
                                },
                            });
                        }
                        if !insp.server_error {
                            let steps = vec![FrontStep {
                                act: FrontStepAct::Open,
                                target: route.clone(),
                                value: None,
                            }];
                            let sid = stable_state_id(&steps);
                            if !map.states.iter().any(|s| s.id == sid) {
                                let files =
                                    cov.collect_state_files(&self.pages[0], &insp.vite_css).await;
                                let fp = state_fingerprint(&insp.route_key, &insp.skeleton);
                                let st = FrontState {
                                    id: sid.clone(),
                                    screen: insp.screen.clone(),
                                    name: String::new(),
                                    parent: None,
                                    steps,
                                    files,
                                };
                                map.meta.insert(
                                    sid.clone(),
                                    StateMeta {
                                        fingerprint: fp,
                                        url: insp.url,
                                        selectors: vec![String::new()],
                                        known_actions: insp
                                            .actions
                                            .iter()
                                            .map(|a| a.slot.clone())
                                            .collect(),
                                    },
                                );
                                map.states.push(st.clone());
                                newly_added_states.push(st);
                            }
                        }
                    }
                }
            }
        }

        // Select affected states (+ any newly added routes + any states whose static route disappeared!).
        let mut selected_set: BTreeSet<usize> = if scope == FrontRunScope::All {
            (0..map.states.len()).collect()
        } else {
            select_affected_states(map, &changed_files)
                .into_iter()
                .collect()
        };
        if !current_routes.is_empty() {
            let current_route_set: BTreeSet<&str> =
                current_routes.iter().map(String::as_str).collect();
            for (idx, st) in map.states.iter().enumerate() {
                if let Some(first) = st.steps.first()
                    && first.act == FrontStepAct::Open
                    && !current_route_set.contains(first.target.as_str())
                {
                    selected_set.insert(idx);
                }
            }
        }
        for st in &newly_added_states {
            if let Some(pos) = map.states.iter().position(|s| s.id == st.id) {
                selected_set.insert(pos);
            }
        }
        let selected_indices: Vec<usize> = selected_set.into_iter().collect();
        let impact_ms = impact_start.elapsed().as_millis() as u64;

        // Item 9: Discover NEW interactive actions on affected states (e.g. a newly added button!).
        if !selected_indices.is_empty() && !self.pages.is_empty() && !changed_files.is_empty() {
            let mut cov = CoverageCollector::new(
                Path::new(&map.project.root),
                &self.server.copy_root,
                &map.project.dir,
                self.server.port,
            );
            cov.enable(&self.pages[0]).await;
            let known_fps: BTreeSet<String> =
                map.meta.values().map(|m| m.fingerprint.clone()).collect();
            let mut seen_fps = known_fps;

            for &idx in &selected_indices {
                let st = map.states[idx].clone();
                let Some(st_meta) = map.meta.get(&st.id).cloned() else {
                    continue;
                };
                if replay_steps(
                    &self.pages[0],
                    &self.server.base_url,
                    &st.steps,
                    &st_meta.selectors,
                    step_timeout,
                    &default_variant,
                    &self.config,
                )
                .await
                .is_err()
                {
                    continue;
                }
                let Ok(insp) = inspect_page(&self.pages[0], step_timeout).await else {
                    continue;
                };
                if let Some(compile_err) = insp.compile_error {
                    run.phase = FrontPhase::Failed;
                    run.reason = Some(FrontReason::Code);
                    run.log = Some(compile_err);
                    run.ms = total_start.elapsed().as_millis() as u64;
                    map.last_run = Some(run.clone());
                    emit(&mut on_event, FrontEvent::Run { run: run.clone() });
                    return Ok(CheckOutcome {
                        run,
                        views: map.views.values().cloned().collect(),
                        problems: map.problems.values().cloned().collect(),
                        timing: CheckTiming {
                            impact_ms,
                            total_ms: total_start.elapsed().as_millis() as u64,
                            states_total: map.states.len(),
                            ..CheckTiming::default()
                        },
                    });
                }
                let old_slots: BTreeSet<&str> =
                    st_meta.known_actions.iter().map(String::as_str).collect();
                let new_actions: Vec<_> = insp
                    .actions
                    .iter()
                    .filter(|a| !old_slots.contains(a.slot.as_str()))
                    .cloned()
                    .collect();
                if let Some(m) = map.meta.get_mut(&st.id) {
                    m.known_actions = insp.actions.iter().map(|a| a.slot.clone()).collect();
                }

                for act in new_actions {
                    if replay_steps(
                        &self.pages[0],
                        &self.server.base_url,
                        &st.steps,
                        &st_meta.selectors,
                        step_timeout,
                        &default_variant,
                        &self.config,
                    )
                    .await
                    .is_err()
                    {
                        continue;
                    }
                    reset_coverage(&self.pages[0]).await;
                    if execute_action(
                        &self.pages[0],
                        &act.act,
                        &act.selector,
                        &act.label,
                        act.value.as_deref(),
                        step_timeout,
                    )
                    .await
                    .is_err()
                    {
                        continue;
                    }
                    let _ = settle_page(&self.pages[0], 350).await;
                    if let Ok(child_insp) = inspect_page(&self.pages[0], step_timeout).await
                        && !child_insp.server_error
                        && child_insp.compile_error.is_none()
                    {
                        let fp = state_fingerprint(&child_insp.route_key, &child_insp.skeleton);
                        if seen_fps.insert(fp.clone()) {
                            let mut child_steps = st.steps.clone();
                            child_steps.push(FrontStep {
                                act: match act.act.as_str() {
                                    "type" => FrontStepAct::Type,
                                    "key" => FrontStepAct::Key,
                                    _ => FrontStepAct::Click,
                                },
                                target: act.label.clone(),
                                value: act.value.clone(),
                            });
                            let cid = stable_state_id(&child_steps);
                            if !map.states.iter().any(|s| s.id == cid) {
                                let files = cov
                                    .collect_state_files(&self.pages[0], &child_insp.vite_css)
                                    .await;
                                let mut child_sels = st_meta.selectors.clone();
                                child_sels.push(act.selector.clone());
                                let child_st = FrontState {
                                    id: cid.clone(),
                                    screen: child_insp.screen,
                                    name: act.label.clone(),
                                    parent: Some(st.id.clone()),
                                    steps: child_steps,
                                    files,
                                };
                                map.meta.insert(
                                    cid.clone(),
                                    StateMeta {
                                        fingerprint: fp,
                                        url: child_insp.url,
                                        selectors: child_sels,
                                        known_actions: child_insp
                                            .actions
                                            .iter()
                                            .map(|a| a.slot.clone())
                                            .collect(),
                                    },
                                );
                                map.states.push(child_st.clone());
                                newly_added_states.push(child_st);
                            }
                        }
                    }
                }
            }
        }

        if !newly_added_states.is_empty() {
            emit(
                &mut on_event,
                FrontEvent::States {
                    run: run_id.clone(),
                    states: newly_added_states.clone(),
                },
            );
        }

        // Include newly discovered child states in selected indices.
        let mut final_selected: BTreeSet<usize> = selected_indices.into_iter().collect();
        for st in &newly_added_states {
            if let Some(pos) = map.states.iter().position(|s| s.id == st.id) {
                final_selected.insert(pos);
            }
        }
        let selected_indices: Vec<usize> = final_selected.into_iter().collect();

        let variants = if opts.variants.is_empty() {
            vec![default_variant]
        } else {
            opts.variants.clone()
        };

        let expected_views = selected_indices.len() * variants.len();
        run.states = map.states.len();
        run.views = expected_views;
        emit(&mut on_event, FrontEvent::Run { run: run.clone() });

        if selected_indices.is_empty() {
            let total_ms = total_start.elapsed().as_millis() as u64;
            run.phase = FrontPhase::Done;
            run.ms = total_ms;
            map.last_run = Some(run.clone());
            emit(&mut on_event, FrontEvent::Run { run: run.clone() });
            return Ok(CheckOutcome {
                run,
                views: map.views.values().cloned().collect(),
                problems: map.problems.values().cloned().collect(),
                timing: CheckTiming {
                    impact_ms,
                    total_ms,
                    states_total: map.states.len(),
                    states_selected: 0,
                    ..CheckTiming::default()
                },
            });
        }

        let probe_js = Arc::new(opts.probe.resolve_js(Some(Path::new(&map.project.root))));
        let jobs: VecDeque<CheckJob> = selected_indices
            .iter()
            .map(|&idx| {
                let st = map.states[idx].clone();
                let selectors = map
                    .meta
                    .get(&st.id)
                    .map(|m| m.selectors.clone())
                    .unwrap_or_default();
                CheckJob {
                    state: st,
                    selectors,
                }
            })
            .collect();

        let queue = Arc::new(Mutex::new(jobs));
        let baselines_snapshot = Arc::new(map.baselines.clone());
        let existing_views = Arc::new(map.views.clone());
        let existing_problems = Arc::new(map.problems.clone());
        let results = Arc::new(Mutex::new(WorkerAggregate::default()));

        let base_url = self.server.base_url.clone();
        let server_port = self.server.port;
        let project_root_arc = Arc::new(PathBuf::from(&map.project.root));
        let copy_root_arc = Arc::new(self.server.copy_root.clone());
        let front_dir_arc = Arc::new(map.project.dir.clone());
        let config_arc = self.config.clone();
        let variants_arc = Arc::new(variants);
        let cancel = opts.cancel.clone();
        let force_shots = opts.force_screenshots;
        let probe_unchanged = opts.probe_unchanged;
        let shots_dir = opts.save_screenshots_dir.clone();

        let taken_pages = std::mem::take(&mut self.pages);
        let mut handles = Vec::with_capacity(taken_pages.len());

        for page in taken_pages {
            let queue = queue.clone();
            let baselines = baselines_snapshot.clone();
            let existing_views = existing_views.clone();
            let existing_problems = existing_problems.clone();
            let results = results.clone();
            let base_url = base_url.clone();
            let project_root = project_root_arc.clone();
            let copy_root = copy_root_arc.clone();
            let front_dir = front_dir_arc.clone();
            let config = config_arc.clone();
            let variants = variants_arc.clone();
            let probe_js = probe_js.clone();
            let cancel = cancel.clone();
            let shots_dir = shots_dir.clone();

            handles.push(tokio::spawn(async move {
                let mut active_variant: Option<VariantSpec> = None;
                loop {
                    if cancel.is_cancelled() {
                        break;
                    }
                    {
                        if results.lock().await.compile_error.is_some() {
                            break;
                        }
                    }
                    let job = { queue.lock().await.pop_front() };
                    let Some(job) = job else { break };

                    for variant in variants.iter() {
                        if cancel.is_cancelled() {
                            break;
                        }
                        if results.lock().await.compile_error.is_some() {
                            break;
                        }

                        let view_id = format!("{}:{}", job.state.id, variant.key());
                        let (vw, vh, _) = variant.size.viewport();

                        if active_variant.as_ref() != Some(variant) {
                            let _ = apply_variant_pre_nav(&page, variant).await;
                            active_variant = Some(variant.clone());
                        }
                        let _ = page.take_stats().await;

                        let t_replay = Instant::now();
                        let replay_res = replay_steps(
                            &page,
                            &base_url,
                            &job.state.steps,
                            &job.selectors,
                            step_timeout,
                            variant,
                            &config,
                        )
                        .await;
                        let replay_ms = t_replay.elapsed().as_millis() as u64;

                        // Check for Vite / Next.js compile-error overlay immediately (Item 10)!
                        if let Ok(val) = page
                            .eval_json(DETECT_COMPILE_ERROR_JS, Duration::from_secs(2))
                            .await
                            && let Some(err_txt) = val.as_str()
                            && !err_txt.trim().is_empty()
                        {
                            let mut agg = results.lock().await;
                            agg.compile_error = Some(err_txt.to_string());
                            break;
                        }

                        // Check if route is gone (HTTP 404 or step target missing -> Item 9).
                        let page_404 = is_not_found_page(&page).await;
                        if replay_res.is_err() || page_404 {
                            let mut agg = results.lock().await;
                            agg.replay_ms += replay_ms;
                            if variant.data == FrontDataMode::Normal {
                                agg.gone_states.insert(job.state.id.clone());
                            }
                            agg.views.push(FrontView {
                                id: view_id,
                                state: job.state.id.clone(),
                                size: variant.size,
                                theme: variant.theme.clone(),
                                language: variant.language.clone(),
                                data: variant.data,
                                status: FrontViewStatus::Failed,
                                changed: false,
                                shot: None,
                                before: None,
                            });
                            continue;
                        }

                        // Stage 1: Fast canonical DOMSnapshot hash comparison.
                        let (snap_hash, snap_ms) =
                            match capture_dom_snapshot_hash(&page, server_port).await {
                                Ok(v) => v,
                                Err(_) => {
                                    let mut agg = results.lock().await;
                                    agg.replay_ms += replay_ms;
                                    agg.views.push(FrontView {
                                        id: view_id,
                                        state: job.state.id.clone(),
                                        size: variant.size,
                                        theme: variant.theme.clone(),
                                        language: variant.language.clone(),
                                        data: variant.data,
                                        status: FrontViewStatus::Failed,
                                        changed: false,
                                        shot: None,
                                        before: None,
                                    });
                                    continue;
                                }
                            };

                        let prev = baselines.get(&view_id);
                        let prev_view = existing_views.get(&view_id);
                        let snapshot_changed = prev
                            .map(|b| b.snapshot_hash != snap_hash)
                            .unwrap_or(true);

                        let mut screenshot_hash = prev.and_then(|b| b.screenshot_hash.clone());
                        let mut current_shot = prev
                            .and_then(|b| b.shot.clone())
                            .or_else(|| prev_view.and_then(|v| v.shot.clone()));
                        let mut before_shot: Option<FrontShot> = None;
                        let mut screenshot_ms = 0u64;
                        let mut took_shot = false;
                        let mut changed = prev.is_some() && snapshot_changed;

                        // Stage 2: Screenshot & probe ONLY if snapshot changed, missing baseline, or forced.
                        if snapshot_changed || force_shots {
                            if let Ok((png_bytes, png_hash, sms)) = capture_screenshot(&page).await
                            {
                                screenshot_ms = sms;
                                took_shot = true;
                                if let Some(prev_b) = prev {
                                    if let Some(ref prev_png) = prev_b.screenshot_hash {
                                        changed = prev_png != &png_hash || snapshot_changed;
                                    } else {
                                        changed = snapshot_changed;
                                    }
                                    if changed {
                                        before_shot = prev_b.shot.clone();
                                    }
                                }
                                let safe = view_id.replace(':', "_");
                                let shot_name = format!("{safe}-{}.png", &png_hash[..12]);
                                if let Some(ref dir) = shots_dir {
                                    let _ = std::fs::create_dir_all(dir);
                                    let _ = std::fs::write(dir.join(&shot_name), &png_bytes);
                                }
                                current_shot = Some(FrontShot {
                                    name: shot_name,
                                    width: vw,
                                    height: vh,
                                });
                                screenshot_hash = Some(png_hash);
                            }
                        }

                        let mut probe_ms = 0u64;
                        let did_probe =
                            snapshot_changed || force_shots || probe_unchanged || prev.is_none();
                        let status = if did_probe {
                            let net = page.take_stats().await;
                            let js_errs = take_page_js_errors(&page).await;
                            match run_probe(&page, &probe_js, variant.size == FrontSize::Phone)
                                .await
                            {
                                Ok((report, pms)) => {
                                    probe_ms = pms;
                                    let findings = collect_view_findings(
                                        &view_id,
                                        &report,
                                        &net,
                                        &js_errs,
                                        &job.state.steps,
                                        &project_root,
                                        &copy_root,
                                        &front_dir,
                                    );
                                    let has_prob = !findings.is_empty();
                                    let mut agg = results.lock().await;
                                    agg.probed_views.insert(view_id.clone());
                                    agg.observed_per_view.insert(view_id.clone(), findings);
                                    if has_prob {
                                        FrontViewStatus::Problem
                                    } else {
                                        FrontViewStatus::Ok
                                    }
                                }
                                Err(_) => FrontViewStatus::Failed,
                            }
                        } else {
                            // Item 7: Unchanged view MUST keep its previous problem status!
                            if view_has_open_problem(&existing_problems, &view_id) {
                                FrontViewStatus::Problem
                            } else {
                                prev_view
                                    .map(|v| v.status)
                                    .unwrap_or(FrontViewStatus::Ok)
                            }
                        };

                        let mut agg = results.lock().await;
                        agg.replay_ms += replay_ms;
                        agg.snapshot_ms += snap_ms;
                        agg.screenshot_ms += screenshot_ms;
                        agg.probe_ms += probe_ms;
                        if took_shot {
                            agg.screenshots_taken += 1;
                        }
                        agg.new_baselines.insert(
                            view_id.clone(),
                            ViewBaseline {
                                snapshot_hash: snap_hash,
                                screenshot_hash,
                                shot: current_shot.clone(),
                            },
                        );
                        agg.views.push(FrontView {
                            id: view_id,
                            state: job.state.id.clone(),
                            size: variant.size,
                            theme: variant.theme.clone(),
                            language: variant.language.clone(),
                            data: variant.data,
                            status,
                            changed,
                            shot: current_shot,
                            before: before_shot,
                        });
                    }
                }
                page
            }));
        }

        // Item 10: Explicitly detect worker panics or dropped tasks — NEVER unwrap_or_default!
        let mut worker_failed: Option<String> = None;
        for h in handles {
            match h.await {
                Ok(page) => self.pages.push(page),
                Err(e) => {
                    worker_failed = Some(format!("worker task panicked or aborted: {e}"));
                }
            }
        }

        let mut agg = match Arc::try_unwrap(results) {
            Ok(m) => m.into_inner(),
            Err(arc) => {
                worker_failed.get_or_insert_with(|| {
                    "worker aggregate still referenced after join".to_string()
                });
                arc.lock().await.clone()
            }
        };
        agg.views.sort_by(|a, b| a.id.cmp(&b.id));
        let views_checked = agg.views.len();

        // Item 9: Handle gone states (states whose route returned 404 or steps disappeared).
        let mut gone_states: Vec<String> = agg.gone_states.iter().cloned().collect();
        if !gone_states.is_empty() && agg.compile_error.is_none() && self.server.alive() {
            gone_states.sort();
            let gone_set: BTreeSet<String> = gone_states.iter().cloned().collect();
            map.states.retain(|s| !gone_set.contains(&s.id));
            for sid in &gone_states {
                map.meta.remove(sid);
            }
            let gone_views: Vec<String> = map
                .views
                .values()
                .filter(|v| gone_set.contains(&v.state))
                .map(|v| v.id.clone())
                .collect();
            for vid in &gone_views {
                map.views.remove(vid);
                map.baselines.remove(vid);
            }
            let gone_view_set: BTreeSet<String> = gone_views.iter().cloned().collect();
            let mut gone_problems = Vec::<String>::new();
            for (pid, prob) in map.problems.iter_mut() {
                prob.places.retain(|pl| !gone_view_set.contains(&pl.view));
                if prob.places.is_empty() {
                    gone_problems.push(pid.clone());
                }
            }
            for pid in &gone_problems {
                map.problems.remove(pid);
            }
            agg.views.retain(|v| !gone_set.contains(&v.state));
            emit(
                &mut on_event,
                FrontEvent::Gone {
                    run: run_id.clone(),
                    states: gone_states,
                    views: gone_views,
                    problems: gone_problems,
                },
            );
        }

        // Item 7: Reconcile probed views against persisted `map.problems` store.
        let touched_problem_ids =
            reconcile_problems(&mut map.problems, &agg.probed_views, &agg.observed_per_view);

        // Update persisted `map.views` (keeping unchecked views untouched!).
        for v in &mut agg.views {
            if v.status != FrontViewStatus::Failed {
                v.status = if view_has_open_problem(&map.problems, &v.id) {
                    FrontViewStatus::Problem
                } else {
                    FrontViewStatus::Ok
                };
            }
            map.views.insert(v.id.clone(), v.clone());
        }

        if opts.update_baseline {
            for (k, v) in agg.new_baselines {
                map.baselines.insert(k, v);
            }
        }

        let views_changed = agg.views.iter().filter(|v| v.changed).count();
        let total_ms = total_start.elapsed().as_millis() as u64;

        // Item 10: Determine honest final phase & reason — NEVER report `done` on failure!
        let (phase, reason, log) = if let Some(compile_err) = agg.compile_error {
            (FrontPhase::Failed, Some(FrontReason::Code), Some(compile_err))
        } else if opts.cancel.is_cancelled() {
            (FrontPhase::Stopped, Some(FrontReason::Person), None)
        } else if let Some(werr) = worker_failed {
            (FrontPhase::Failed, Some(FrontReason::Lost), Some(werr))
        } else if !self.server.alive() {
            (
                FrontPhase::Failed,
                Some(FrontReason::Lost),
                Some(self.server.log_tail()),
            )
        } else if views_checked < expected_views {
            (
                FrontPhase::Failed,
                Some(FrontReason::Lost),
                Some(format!(
                    "Incomplete run: checked {} of {} expected views",
                    views_checked, expected_views
                )),
            )
        } else {
            (FrontPhase::Done, None, None)
        };

        run.phase = phase;
        run.reason = reason;
        run.log = log;
        run.ms = total_ms;
        run.states = map.states.len();
        run.checked = views_checked;
        run.changed = views_changed;
        run.problems = map.open_problem_count();
        map.last_run = Some(run.clone());

        if !agg.views.is_empty() {
            emit(
                &mut on_event,
                FrontEvent::Views {
                    run: run_id.clone(),
                    views: agg.views.clone(),
                },
            );
        }
        let updated_problems: Vec<FrontProblem> = touched_problem_ids
            .iter()
            .filter_map(|id| map.problems.get(id).cloned())
            .collect();
        if !updated_problems.is_empty() {
            emit(
                &mut on_event,
                FrontEvent::Problems {
                    run: run_id.clone(),
                    problems: updated_problems,
                },
            );
        }
        emit(&mut on_event, FrontEvent::Run { run: run.clone() });

        let timing = CheckTiming {
            impact_ms,
            replay_ms: agg.replay_ms,
            snapshot_ms: agg.snapshot_ms,
            screenshot_ms: agg.screenshot_ms,
            probe_ms: agg.probe_ms,
            total_ms,
            states_total: map.states.len(),
            states_selected: selected_indices.len(),
            views_checked,
            views_changed,
            screenshots_taken: agg.screenshots_taken,
        };

        Ok(CheckOutcome {
            run,
            views: agg.views,
            problems: map.problems.values().cloned().collect(),
            timing,
        })
    }

    pub async fn close(self) {
        for page in self.pages {
            page.close().await;
        }
        self.cdp.close().await;
        drop(self.chrome);
        drop(self.server);
    }
}

struct CheckJob {
    state: FrontState,
    selectors: Vec<String>,
}

#[derive(Default, Clone)]
struct WorkerAggregate {
    views: Vec<FrontView>,
    probed_views: BTreeSet<String>,
    observed_per_view: BTreeMap<String, Vec<FrontProblem>>,
    new_baselines: BTreeMap<String, ViewBaseline>,
    gone_states: BTreeSet<String>,
    compile_error: Option<String>,
    replay_ms: u64,
    snapshot_ms: u64,
    screenshot_ms: u64,
    probe_ms: u64,
    screenshots_taken: usize,
}

async fn is_not_found_page(page: &CdpPage) -> bool {
    page.eval_json(
        "(() => { const t = (document.body?.innerText || '').trim(); return t === 'Not Found' || /^404\\b/i.test(t) || /This page could not be found/i.test(t); })()",
        Duration::from_secs(1),
    )
    .await
    .ok()
    .and_then(|v| v.as_bool())
    .unwrap_or(false)
}

/// Impact analysis: decide which states need re-checking given `changed_files`.
pub fn select_affected_states(map: &FrontMap, changed_files: &[String]) -> Vec<usize> {
    let normalized: Vec<String> = changed_files
        .iter()
        .map(|f| f.trim().trim_start_matches("./").replace('\\', "/"))
        .filter(|f| !f.is_empty())
        .collect();

    if normalized.is_empty() {
        return (0..map.states.len()).collect();
    }

    let affects_all = normalized.iter().any(|f| {
        is_shared_affecting_file(f, &map.project.dir)
            || map.shared_files.iter().any(|s| s == f)
    });
    if affects_all {
        return (0..map.states.len()).collect();
    }

    map.states
        .iter()
        .enumerate()
        .filter(|(_, state)| {
            state.files.iter().any(|sf| {
                let sf_norm = sf.trim_start_matches("./");
                normalized.iter().any(|cf| {
                    sf_norm == cf
                        || sf_norm.ends_with(&format!("/{cf}"))
                        || cf.ends_with(&format!("/{sf_norm}"))
                })
            })
        })
        .map(|(idx, _)| idx)
        .collect()
}

/// Apply viewport, color-scheme, locale, and Fetch data mode BEFORE navigating to a state.
pub async fn apply_variant_pre_nav(page: &CdpPage, variant: &VariantSpec) -> Result<(), String> {
    let (w, h, mobile) = variant.size.viewport();
    apply_viewport(page, w, h, mobile).await?;
    page.set_data_mode(variant.data).await;

    let scheme = if variant.theme.eq_ignore_ascii_case("dark") {
        "dark"
    } else {
        "light"
    };
    let _ = page
        .call(
            "Emulation.setEmulatedMedia",
            json!({
                "features": [
                    { "name": "prefers-color-scheme", "value": scheme },
                    { "name": "prefers-reduced-motion", "value": "reduce" }
                ]
            }),
            Duration::from_secs(2),
        )
        .await;

    let locale = match variant.language.as_str() {
        "pl" => "pl-PL",
        "de" => "de-DE",
        "fr" => "fr-FR",
        "es" => "es-ES",
        _ => "en-US",
    };
    let _ = page
        .call(
            "Emulation.setLocaleOverride",
            json!({ "locale": locale }),
            Duration::from_secs(2),
        )
        .await;
    let _ = page
        .call(
            "Network.setExtraHTTPHeaders",
            json!({ "headers": { "Accept-Language": format!("{locale},{};q=0.9", variant.language) } }),
            Duration::from_secs(2),
        )
        .await;

    Ok(())
}

/// Apply standard DOM theme/language attributes, declarative `FrontConfig` localStorage hooks
/// (NO hardcoded project-specific keys!), and `long` text stress AFTER the page renders.
pub async fn apply_variant_post_nav(
    page: &CdpPage,
    variant: &VariantSpec,
    config: &FrontConfig,
) -> Result<(), String> {
    let is_dark = variant.theme.eq_ignore_ascii_case("dark");
    let lang = serde_json::to_string(&variant.language).unwrap_or_else(|_| "\"en\"".into());
    let theme = serde_json::to_string(&variant.theme).unwrap_or_else(|_| "\"light\"".into());
    let is_long = variant.data == FrontDataMode::Long;
    let storage_map = config.resolve_storage(&variant.theme, &variant.language);
    let storage_json = serde_json::to_string(&storage_map).unwrap_or_else(|_| "{}".into());

    let script = format!(
        r#"(() => {{
  const root = document.documentElement;
  root.setAttribute("lang", {lang});
  root.setAttribute("data-theme", {theme});
  root.classList.toggle("dark", {is_dark});
  root.classList.toggle("light", !{is_dark});
  const kv = {storage_json};
  try {{
    for (const [k, v] of Object.entries(kv)) {{
      localStorage.setItem(k, String(v));
    }}
  }} catch {{}}
  if ({is_long} && globalThis.__frontEngine) {{
    globalThis.__frontEngine.applyLongTextStress();
  }}
}})()"#
    );
    let _ = page.eval_json(&script, Duration::from_secs(2)).await;
    let _ = settle_page(page, 180).await;
    Ok(())
}

/// Convenience one-shot incremental check that starts a warm session, runs `check`, and tears down.
pub async fn check_project(
    map: &mut FrontMap,
    opts: CheckOptions,
    on_event: Option<&mut dyn FnMut(FrontEvent)>,
) -> Result<CheckOutcome, String> {
    let mut session = WarmSession::start(
        map.project.clone(),
        opts.config_path.as_deref(),
        opts.server_timeout,
        opts.concurrency,
    )
    .await?;
    let outcome = session.check(map, &opts, on_event).await;
    session.close().await;
    outcome
}

fn emit(cb: &mut Option<&mut dyn FnMut(FrontEvent)>, event: FrontEvent) {
    if let Some(f) = cb.as_deref_mut() {
        f(event);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::MapTiming;

    fn sample_map() -> FrontMap {
        FrontMap {
            version: 2,
            project: FrontProject {
                root: "/repo".into(),
                dir: "apps/web".into(),
                label: "React + Vite".into(),
                start: "pnpm dev".into(),
                screens: 3,
                sizes: vec![FrontSize::Desktop, FrontSize::Phone],
                themes: vec!["light".into(), "dark".into()],
                languages: vec!["en".into()],
                data_modes: FrontDataMode::all(),
                allowed: true,
            },
            last_run: None,
            states: vec![
                FrontState {
                    id: "st_home".into(),
                    parent: None,
                    screen: "Home".into(),
                    name: "".into(),
                    steps: vec![],
                    files: vec!["apps/web/src/Home.tsx".into(), "apps/web/src/index.css".into()],
                },
                FrontState {
                    id: "st_cart".into(),
                    parent: None,
                    screen: "Cart".into(),
                    name: "".into(),
                    steps: vec![],
                    files: vec!["apps/web/src/Cart.tsx".into(), "apps/web/src/index.css".into()],
                },
            ],
            views: BTreeMap::new(),
            problems: BTreeMap::new(),
            meta: BTreeMap::new(),
            baselines: BTreeMap::new(),
            skipped: Vec::new(),
            shared_files: vec!["apps/web/src/index.css".into()],
            mapped_at: 0,
            timing_ms: MapTiming::default(),
        }
    }

    #[test]
    fn selects_only_states_using_changed_component_file() {
        let map = sample_map();
        let hit = select_affected_states(&map, &["apps/web/src/Cart.tsx".into()]);
        assert_eq!(hit, vec![1]);
    }

    #[test]
    fn selects_all_states_when_shared_style_or_config_changes() {
        let map = sample_map();
        let hit_css = select_affected_states(&map, &["apps/web/src/index.css".into()]);
        assert_eq!(hit_css, vec![0, 1]);
        let hit_cfg = select_affected_states(&map, &["apps/web/vite.config.ts".into()]);
        assert_eq!(hit_cfg, vec![0, 1]);
    }
}
