//! Fast incremental checker with warm server & isolated-context page pool (Part A + Part B):
//! - Item 7 (A): Preserves existing problems on unchanged views; reconciles `new` -> `fixed` -> `back` & `kept`.
//! - Item 8 (A): Diffs real project directory against `copy_root`; auto-restarts on `package.json`/lockfile edits.
//! - Item 9 (A): Re-discovers new static routes & new action slots; emits `FrontEvent::Gone` on removed routes.
//! - Item 10 (A): Fails honestly on worker panics, dead server, incomplete runs, and compile error overlays.
//! - Item 8 (B): Confirms non-baseline themes & languages on the first few states; prunes unsupported variants.
//! - Item 9 (B): Seeds observed normal-mode JSON API shapes on every tab before running empty/error/long modes.
//! - Item 10 (B): Streams completed views and problems live in ~200ms batches via `EventBatcher`.
//! - Item 12 (B): Forces screenshot & pixel-hash comparison when a state's changed file is an image/font/JSON asset.
//! - Item 14 (B): Full-page WebP + small thumbnail WebP with automatic retention cleanup (newest + previous).
//! - Item 15 (B): Embedded real `packages/front-check` visual defect probe.

use crate::cdp::{CdpBrowser, CdpPage};
use crate::chrome::HeadlessChrome;
use crate::config::FrontConfig;
use crate::coverage::{CoverageCollector, is_binary_or_data_asset, is_shared_affecting_file};
use crate::discover::discover_static_routes;
use crate::events::{DEFAULT_BATCH_INTERVAL, EventBatcher};
use crate::launch::RunningServer;
use crate::map::{
    InspectedAction, apply_viewport, execute_action, inspect_page, join_route_url,
    navigate_and_settle, push_unique_unanswered, read_visible_text_digest, replay_steps,
    reset_coverage, settle_page, take_page_js_errors,
};
use crate::probe::{
    ProbeConfig, collect_view_probe, reconcile_problems, run_probe, view_has_open_problem,
};
use crate::resources::{CancelToken, adaptive_page_concurrency};
use crate::scripts::{DETECT_COMPILE_ERROR_JS, DETERMINISM_INIT_JS};
use crate::snapshot::{
    capture_dom_snapshot_hash, capture_full_page_shot, state_fingerprint, write_shot_and_prune,
};
use crate::sync::sync_and_diff_copy;
use crate::types::{
    CheckTiming, FrontDataMode, FrontEvent, FrontMap, FrontPhase, FrontProblem, FrontProject,
    FrontReason, FrontRun, FrontRunScope, FrontShot, FrontSize, FrontState, FrontStep,
    FrontStepAct, FrontView, FrontViewStatus, StateMeta, UnansweredRequest, VariantSpec,
    ViewBaseline, now_unix_ms, stable_state_id,
};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, RwLock, mpsc};

#[derive(Debug, Clone)]
pub struct CheckOptions {
    /// Optional explicit changed files (overrides automatic copy-vs-project diff when non-empty).
    pub changed_files: Vec<String>,
    pub all_states: bool,
    pub variants: Vec<VariantSpec>,
    /// Confirm non-baseline themes and languages on the first 3 states and prune no-op variants (Item 8).
    pub confirm_variants: bool,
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
            confirm_variants: true,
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
    /// Suspicions (`Report.review`) counted and returned separately from `problems`.
    pub review: Vec<FrontProblem>,
    pub review_count: usize,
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
        on_event: Option<&mut dyn FnMut(FrontEvent)>,
    ) -> Result<CheckOutcome, String> {
        let total_start = Instant::now();
        let run_id = format!("check-{}", now_unix_ms());
        let started_at = now_unix_ms();
        let mut batcher = EventBatcher::new(run_id.clone(), DEFAULT_BATCH_INTERVAL, on_event);

        // Reload external/project config if explicitly specified.
        if opts.config_path.is_some()
            && let Ok(cfg) = FrontConfig::load(
                Path::new(&map.project.root),
                opts.config_path.as_deref(),
            )
        {
            self.config = Arc::new(cfg);
        }

        // Seed observed normal-mode JSON API shapes on every page tab (Item 9).
        if !map.observed_api_shapes.is_empty() {
            for p in &self.pages {
                p.seed_known_shapes(&map.observed_api_shapes).await;
            }
        }

        // Item 8 (A): Compare real project directory against `copy_root`.
        let impact_start = Instant::now();
        let sync_diff = sync_and_diff_copy(
            Path::new(&map.project.root),
            &self.server.copy_root,
            &map.project.dir,
        )?;
        if sync_diff.needs_restart {
            self.restart(opts.server_timeout, opts.concurrency).await?;
            for p in &self.pages {
                p.seed_known_shapes(&map.observed_api_shapes).await;
            }
        }

        let changed_files = if !opts.changed_files.is_empty() {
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

        // Fail loudly if server died or no pages are available.
        if !self.server.alive() || self.pages.is_empty() {
            run.phase = FrontPhase::Failed;
            run.reason = Some(FrontReason::Lost);
            run.log = Some(self.server.log_tail());
            run.ms = total_start.elapsed().as_millis() as u64;
            map.last_run = Some(run.clone());
            batcher.emit_run(run.clone());
            return Ok(CheckOutcome {
                run,
                views: map.views.values().cloned().collect(),
                problems: map.problems.values().cloned().collect(),
                review: map.review.values().cloned().collect(),
                review_count: map.open_review_count(),
                timing: CheckTiming {
                    impact_ms: impact_start.elapsed().as_millis() as u64,
                    total_ms: total_start.elapsed().as_millis() as u64,
                    states_total: map.states.len(),
                    ..CheckTiming::default()
                },
            });
        }

        // Discover any NEW static routes added since the last map/check.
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
                self.pages[0].clear_loaded_assets().await;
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
                            batcher.emit_run(run.clone());
                            return Ok(CheckOutcome {
                                run,
                                views: map.views.values().cloned().collect(),
                                problems: map.problems.values().cloned().collect(),
                                review: map.review.values().cloned().collect(),
                                review_count: map.open_review_count(),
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

        for st in &newly_added_states {
            batcher.push_state(st.clone());
        }
        batcher.flush();

        let mut variants = if opts.variants.is_empty() {
            vec![default_variant.clone()]
        } else {
            opts.variants.clone()
        };

        // Item 8 (B): Confirm non-baseline themes & languages on the first up to 3 states;
        // if switching theme/language leaves all probed states identical, prune it from variants & project!
        if opts.confirm_variants && variants.len() > 1 && !selected_indices.is_empty() && !self.pages.is_empty() {
            variants = confirm_effective_variants(
                &self.pages[0],
                &self.server.base_url,
                map,
                &selected_indices,
                variants,
                &self.config,
                step_timeout,
            )
            .await;
        }

        let mut expected_views = selected_indices.len() * variants.len();
        run.states = map.states.len();
        run.views = expected_views;
        batcher.emit_run(run.clone());

        if selected_indices.is_empty() {
            let total_ms = total_start.elapsed().as_millis() as u64;
            run.phase = FrontPhase::Done;
            run.ms = total_ms;
            map.last_run = Some(run.clone());
            batcher.emit_run(run.clone());
            return Ok(CheckOutcome {
                run,
                views: map.views.values().cloned().collect(),
                problems: map.problems.values().cloned().collect(),
                review: map.review.values().cloned().collect(),
                review_count: map.open_review_count(),
                timing: CheckTiming {
                    impact_ms,
                    total_ms,
                    states_total: map.states.len(),
                    states_selected: 0,
                    ..CheckTiming::default()
                },
            });
        }

        // Item 12 (B): Identify binary/data assets among changed files (image/font/JSON replaced under same URL).
        let changed_assets: Vec<String> = changed_files
            .iter()
            .filter(|f| is_binary_or_data_asset(f))
            .map(|f| f.trim().trim_start_matches("./").replace('\\', "/"))
            .collect();

        let probe_js = Arc::new(opts.probe.resolve_js(None));
        let jobs: VecDeque<CheckJob> = selected_indices
            .iter()
            .map(|&idx| {
                let st = map.states[idx].clone();
                let (selectors, known_actions) = map
                    .meta
                    .get(&st.id)
                    .map(|m| (m.selectors.clone(), m.known_actions.clone()))
                    .unwrap_or_default();
                let asset_changed = !changed_assets.is_empty()
                    && st.files.iter().any(|sf| {
                        let sf_norm = sf.trim_start_matches("./");
                        changed_assets.iter().any(|ca| {
                            sf_norm == ca
                                || sf_norm.ends_with(&format!("/{ca}"))
                                || ca.ends_with(&format!("/{sf_norm}"))
                        })
                    });
                CheckJob {
                    state: st,
                    selectors,
                    known_actions,
                    asset_changed,
                }
            })
            .collect();

        let queue = Arc::new(Mutex::new(jobs));
        let baselines_snapshot = Arc::new(map.baselines.clone());
        let existing_views = Arc::new(map.views.clone());
        let existing_problems = Arc::new(map.problems.clone());
        let compile_err_flag = Arc::new(Mutex::new(Option::<String>::None));
        let has_changed_files = !changed_files.is_empty();
        let default_variant_arc = Arc::new(default_variant.clone());

        let (tx, mut rx) = mpsc::unbounded_channel::<CheckWorkerEvent>();

        let base_url = self.server.base_url.clone();
        let server_port = self.server.port;
        let project_root_arc = Arc::new(PathBuf::from(&map.project.root));
        let copy_root_arc = Arc::new(self.server.copy_root.clone());
        let front_dir_arc = Arc::new(map.project.dir.clone());
        let config_arc = self.config.clone();
        let variants_arc = Arc::new(variants.clone());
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
            let compile_err_flag = compile_err_flag.clone();
            let tx = tx.clone();
            let base_url = base_url.clone();
            let project_root = project_root_arc.clone();
            let copy_root = copy_root_arc.clone();
            let front_dir = front_dir_arc.clone();
            let config = config_arc.clone();
            let variants = variants_arc.clone();
            let default_variant_c = default_variant_arc.clone();
            let probe_js = probe_js.clone();
            let cancel = cancel.clone();
            let shots_dir = shots_dir.clone();

            handles.push(tokio::spawn(async move {
                let mut active_variant: Option<VariantSpec> = None;
                loop {
                    if cancel.is_cancelled() || compile_err_flag.lock().await.is_some() {
                        break;
                    }
                    let job = { queue.lock().await.pop_front() };
                    let Some(job) = job else { break };

                    for variant in variants.iter() {
                        if cancel.is_cancelled() || compile_err_flag.lock().await.is_some() {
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

                        // Check for Vite / Next.js compile-error overlay immediately!
                        if let Ok(val) = page
                            .eval_json(DETECT_COMPILE_ERROR_JS, Duration::from_secs(2))
                            .await
                            && let Some(err_txt) = val.as_str()
                            && !err_txt.trim().is_empty()
                        {
                            *compile_err_flag.lock().await = Some(err_txt.to_string());
                            let _ = tx.send(CheckWorkerEvent::CompileError(err_txt.to_string()));
                            break;
                        }

                        // Check if route is gone (HTTP 404 or step target missing).
                        let page_404 = is_not_found_page(&page).await;
                        if replay_res.is_err() || page_404 {
                            let _ = tx.send(CheckWorkerEvent::ViewDone {
                                view: FrontView {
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
                                },
                                baseline: None,
                                probed: false,
                                findings: Vec::new(),
                                review_findings: Vec::new(),
                                gone_state: (variant.data == FrontDataMode::Normal)
                                    .then(|| job.state.id.clone()),
                                observed_shapes: HashMap::new(),
                                unanswered: Vec::new(),
                                updated_known_actions: None,
                                new_actions: Vec::new(),
                                replay_ms,
                                snapshot_ms: 0,
                                screenshot_ms: 0,
                                probe_ms: 0,
                                took_shot: false,
                            });
                            continue;
                        }

                        // Stage 1: Fast rich DOMSnapshot hash comparison (Item 13).
                        let (snap_hash, snap_ms) =
                            match capture_dom_snapshot_hash(&page, server_port).await {
                                Ok(v) => v,
                                Err(_) => {
                                    let _ = tx.send(CheckWorkerEvent::ViewDone {
                                        view: FrontView {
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
                                        },
                                        baseline: None,
                                        probed: false,
                                        findings: Vec::new(),
                                        review_findings: Vec::new(),
                                        gone_state: None,
                                        observed_shapes: HashMap::new(),
                                        unanswered: Vec::new(),
                                        updated_known_actions: None,
                                        new_actions: Vec::new(),
                                        replay_ms,
                                        snapshot_ms: 0,
                                        screenshot_ms: 0,
                                        probe_ms: 0,
                                        took_shot: false,
                                    });
                                    continue;
                                }
                            };

                        let prev = baselines.get(&view_id);
                        let prev_view = existing_views.get(&view_id);
                        let snapshot_changed = prev
                            .map(|b| b.snapshot_hash != snap_hash)
                            .unwrap_or(true);

                        // Discover NEW interactive action slots ONLY when `DOMSnapshot` actually
                        // changed (using the already-rendered page, 0 extra replays!).
                        let mut updated_known_actions: Option<Vec<String>> = None;
                        let mut new_actions: Vec<InspectedAction> = Vec::new();
                        if has_changed_files
                            && prev.is_some()
                            && snapshot_changed
                            && variant == default_variant_c.as_ref()
                            && let Ok(insp) = inspect_page(&page, step_timeout).await
                            && insp.compile_error.is_none()
                        {
                            let old_slots: BTreeSet<&str> =
                                job.known_actions.iter().map(String::as_str).collect();
                            new_actions = insp
                                .actions
                                .iter()
                                .filter(|a| !old_slots.contains(a.slot.as_str()))
                                .cloned()
                                .collect();
                            updated_known_actions =
                                Some(insp.actions.iter().map(|a| a.slot.clone()).collect());
                        }

                        let mut screenshot_hash = prev.and_then(|b| b.screenshot_hash.clone());
                        let mut current_shot = prev
                            .and_then(|b| b.shot.clone())
                            .or_else(|| prev_view.and_then(|v| v.shot.clone()));
                        let mut before_shot: Option<FrontShot> = None;
                        let mut screenshot_ms = 0u64;
                        let mut took_shot = false;
                        let mut changed = prev.is_some() && snapshot_changed;

                        // Stage 2: Full-page WebP screenshot & probe if snapshot changed,
                        // binary/data asset used by this state changed (Item 12), or forced!
                        let need_shot = snapshot_changed || job.asset_changed || force_shots;
                        if need_shot
                            && let Ok(captured) = capture_full_page_shot(&page, vw, vh).await
                        {
                            screenshot_ms = captured.ms;
                            took_shot = true;
                            let prev_shot_name = prev
                                .and_then(|b| b.shot.as_ref())
                                .map(|s| s.name.clone());
                            if let Some(prev_b) = prev {
                                if let Some(ref prev_hash) = prev_b.screenshot_hash {
                                    changed = prev_hash != &captured.hash || snapshot_changed;
                                } else {
                                    changed = snapshot_changed || job.asset_changed;
                                }
                                if changed {
                                    before_shot = prev_b.shot.clone();
                                }
                            }
                            let keep_prev = if changed {
                                prev_shot_name.as_deref()
                            } else {
                                None
                            };
                            current_shot = Some(if let Some(ref dir) = shots_dir {
                                write_shot_and_prune(dir, &view_id, &captured, keep_prev)
                            } else {
                                let safe = view_id.replace(':', "_");
                                FrontShot {
                                    name: format!("{safe}-{}.webp", &captured.hash[..12]),
                                    width: captured.width,
                                    height: captured.height,
                                }
                            });
                            screenshot_hash = Some(captured.hash);
                        }

                        let observed_shapes = if variant.data == FrontDataMode::Normal {
                            page.harvest_observed_shapes().await
                        } else {
                            HashMap::new()
                        };
                        let net = page.take_stats().await;
                        let unanswered = net.unanswered_requests.clone();

                        let mut probe_ms = 0u64;
                        let did_probe = snapshot_changed
                            || job.asset_changed
                            || force_shots
                            || probe_unchanged
                            || prev.is_none();
                        let mut findings = Vec::new();
                        let mut review_findings = Vec::new();
                        let mut probed = false;
                        let status = if did_probe {
                            let js_errs = take_page_js_errors(&page).await;
                            match run_probe(&page, &probe_js, variant.size == FrontSize::Phone)
                                .await
                            {
                                Ok((report, pms)) => {
                                    probe_ms = pms;
                                    probed = true;
                                    let collected = collect_view_probe(
                                        &view_id,
                                        &report,
                                        &net,
                                        &js_errs,
                                        &job.state.steps,
                                        &project_root,
                                        &copy_root,
                                        &front_dir,
                                    );
                                    findings = collected.problems;
                                    review_findings = collected.review;
                                    if findings.is_empty() {
                                        FrontViewStatus::Ok
                                    } else {
                                        FrontViewStatus::Problem
                                    }
                                }
                                Err(_) => FrontViewStatus::Failed,
                            }
                        } else if view_has_open_problem(&existing_problems, &view_id) {
                            FrontViewStatus::Problem
                        } else {
                            prev_view
                                .map(|v| v.status)
                                .unwrap_or(FrontViewStatus::Ok)
                        };

                        let _ = tx.send(CheckWorkerEvent::ViewDone {
                            view: FrontView {
                                id: view_id.clone(),
                                state: job.state.id.clone(),
                                size: variant.size,
                                theme: variant.theme.clone(),
                                language: variant.language.clone(),
                                data: variant.data,
                                status,
                                changed,
                                shot: current_shot.clone(),
                                before: before_shot,
                            },
                            baseline: Some((
                                view_id,
                                ViewBaseline {
                                    snapshot_hash: snap_hash,
                                    screenshot_hash,
                                    shot: current_shot,
                                },
                            )),
                            probed,
                            findings,
                            review_findings,
                            gone_state: None,
                            observed_shapes,
                            unanswered,
                            updated_known_actions,
                            new_actions,
                            replay_ms,
                            snapshot_ms: snap_ms,
                            screenshot_ms,
                            probe_ms,
                            took_shot,
                        });
                    }
                }
                page
            }));
        }
        drop(tx);

        // Item 10 (B): Receive worker completions live and stream Views/Problems in ~200ms batches!
        let mut all_views = Vec::<FrontView>::new();
        let mut new_baselines = BTreeMap::<String, ViewBaseline>::new();
        let mut gone_states_set = BTreeSet::<String>::new();
        let mut pending_new_actions: Vec<(String, Vec<InspectedAction>)> = Vec::new();
        let mut compile_error: Option<String> = None;
        let mut replay_ms_total = 0u64;
        let mut snapshot_ms_total = 0u64;
        let mut screenshot_ms_total = 0u64;
        let mut probe_ms_total = 0u64;
        let mut screenshots_taken = 0usize;

        while let Some(ev) = rx.recv().await {
            match ev {
                CheckWorkerEvent::CompileError(err) => {
                    compile_error = Some(err);
                }
                CheckWorkerEvent::ViewDone {
                    mut view,
                    baseline,
                    probed,
                    findings,
                    review_findings,
                    gone_state,
                    observed_shapes,
                    unanswered,
                    updated_known_actions,
                    new_actions,
                    replay_ms,
                    snapshot_ms,
                    screenshot_ms,
                    probe_ms,
                    took_shot,
                } => {
                    replay_ms_total += replay_ms;
                    snapshot_ms_total += snapshot_ms;
                    screenshot_ms_total += screenshot_ms;
                    probe_ms_total += probe_ms;
                    if took_shot {
                        screenshots_taken += 1;
                    }
                    if let Some(slots) = updated_known_actions
                        && let Some(m) = map.meta.get_mut(&view.state)
                    {
                        m.known_actions = slots;
                    }
                    if !new_actions.is_empty() {
                        pending_new_actions.push((view.state.clone(), new_actions));
                    }
                    for (k, v) in observed_shapes {
                        map.observed_api_shapes.insert(k, v);
                    }
                    push_unique_unanswered(&mut map.unanswered_requests, unanswered);
                    if let Some((k, b)) = baseline {
                        new_baselines.insert(k, b);
                    }
                    if let Some(gs) = gone_state {
                        gone_states_set.insert(gs);
                        all_views.push(view);
                        continue;
                    }

                    if probed {
                        let checked_set: BTreeSet<String> =
                            [view.id.clone()].into_iter().collect();
                        let obs_map: BTreeMap<String, Vec<FrontProblem>> =
                            [(view.id.clone(), findings)].into_iter().collect();
                        let touched =
                            reconcile_problems(&mut map.problems, &checked_set, &obs_map);
                        let rev_map: BTreeMap<String, Vec<FrontProblem>> =
                            [(view.id.clone(), review_findings)].into_iter().collect();
                        reconcile_problems(&mut map.review, &checked_set, &rev_map);
                        if view.status != FrontViewStatus::Failed {
                            view.status = if view_has_open_problem(&map.problems, &view.id) {
                                FrontViewStatus::Problem
                            } else {
                                FrontViewStatus::Ok
                            };
                        }
                        batcher.push_problems(
                            touched
                                .iter()
                                .filter_map(|id| map.problems.get(id).cloned()),
                        );
                    } else if view.status != FrontViewStatus::Failed {
                        view.status = if view_has_open_problem(&map.problems, &view.id) {
                            FrontViewStatus::Problem
                        } else {
                            FrontViewStatus::Ok
                        };
                    }

                    map.views.insert(view.id.clone(), view.clone());
                    batcher.push_view(view.clone());
                    all_views.push(view);
                }
            }
        }

        // Explicitly detect worker panics or dropped tasks — NEVER unwrap_or_default!
        let mut worker_failed: Option<String> = None;
        for h in handles {
            match h.await {
                Ok(page) => self.pages.push(page),
                Err(e) => {
                    worker_failed = Some(format!("worker task panicked or aborted: {e}"));
                }
            }
        }

        // Explore NEW interactive actions ONLY for states whose `DOMSnapshot` actually changed!
        if !pending_new_actions.is_empty()
            && compile_error.is_none()
            && worker_failed.is_none()
            && self.server.alive()
            && !self.pages.is_empty()
        {
            let mut cov = CoverageCollector::new(
                Path::new(&map.project.root),
                &self.server.copy_root,
                &map.project.dir,
                self.server.port,
            );
            cov.enable(&self.pages[0]).await;
            let mut seen_fps: BTreeSet<String> =
                map.meta.values().map(|m| m.fingerprint.clone()).collect();
            let mut new_children: Vec<FrontState> = Vec::new();

            for (parent_id, actions) in pending_new_actions {
                let Some(parent_st) = map.states.iter().find(|s| s.id == parent_id).cloned() else {
                    continue;
                };
                let Some(parent_meta) = map.meta.get(&parent_id).cloned() else {
                    continue;
                };
                let _ = apply_variant_pre_nav(&self.pages[0], &default_variant).await;

                for act in actions {
                    if opts.cancel.is_cancelled() {
                        break;
                    }
                    if replay_steps(
                        &self.pages[0],
                        &self.server.base_url,
                        &parent_st.steps,
                        &parent_meta.selectors,
                        step_timeout,
                        &default_variant,
                        &self.config,
                    )
                    .await
                    .is_err()
                    {
                        continue;
                    }
                    self.pages[0].clear_loaded_assets().await;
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
                            let mut child_steps = parent_st.steps.clone();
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
                                let mut child_sels = parent_meta.selectors.clone();
                                child_sels.push(act.selector.clone());
                                let child_st = FrontState {
                                    id: cid.clone(),
                                    screen: child_insp.screen,
                                    name: act.label.clone(),
                                    parent: Some(parent_st.id.clone()),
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
                                batcher.push_state(child_st.clone());
                                new_children.push(child_st);
                            }
                        }
                    }
                }
            }

            // Capture baseline/view/probe for each newly discovered child state so it appears immediately.
            for child_st in new_children {
                let sels = map
                    .meta
                    .get(&child_st.id)
                    .map(|m| m.selectors.clone())
                    .unwrap_or_default();
                for variant in &variants {
                    expected_views += 1;
                    let view_id = format!("{}:{}", child_st.id, variant.key());
                    let (vw, vh, _) = variant.size.viewport();
                    let _ = apply_variant_pre_nav(&self.pages[0], variant).await;
                    let _ = self.pages[0].take_stats().await;
                    let t_rep = Instant::now();
                    let ok = replay_steps(
                        &self.pages[0],
                        &self.server.base_url,
                        &child_st.steps,
                        &sels,
                        step_timeout,
                        variant,
                        &self.config,
                    )
                    .await
                    .is_ok();
                    replay_ms_total += t_rep.elapsed().as_millis() as u64;
                    if !ok {
                        all_views.push(FrontView {
                            id: view_id,
                            state: child_st.id.clone(),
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
                    let (snap_hash, sms) =
                        capture_dom_snapshot_hash(&self.pages[0], server_port)
                            .await
                            .unwrap_or_default();
                    snapshot_ms_total += sms;
                    let mut current_shot: Option<FrontShot> = None;
                    let mut screenshot_hash: Option<String> = None;
                    if let Ok(captured) = capture_full_page_shot(&self.pages[0], vw, vh).await {
                        screenshot_ms_total += captured.ms;
                        screenshots_taken += 1;
                        screenshot_hash = Some(captured.hash.clone());
                        current_shot = Some(if let Some(ref dir) = shots_dir {
                            write_shot_and_prune(dir, &view_id, &captured, None)
                        } else {
                            let safe = view_id.replace(':', "_");
                            FrontShot {
                                name: format!("{safe}-{}.webp", &captured.hash[..12]),
                                width: captured.width,
                                height: captured.height,
                            }
                        });
                    }
                    let net = self.pages[0].take_stats().await;
                    let js_errs = take_page_js_errors(&self.pages[0]).await;
                    if let Ok((report, pms)) =
                        run_probe(&self.pages[0], &probe_js, variant.size == FrontSize::Phone).await
                    {
                        probe_ms_total += pms;
                        let collected = collect_view_probe(
                            &view_id,
                            &report,
                            &net,
                            &js_errs,
                            &child_st.steps,
                            &project_root_arc,
                            &copy_root_arc,
                            &front_dir_arc,
                        );
                        let checked_set: BTreeSet<String> =
                            [view_id.clone()].into_iter().collect();
                        let obs_map: BTreeMap<String, Vec<FrontProblem>> =
                            [(view_id.clone(), collected.problems)].into_iter().collect();
                        let touched =
                            reconcile_problems(&mut map.problems, &checked_set, &obs_map);
                        let rev_map: BTreeMap<String, Vec<FrontProblem>> =
                            [(view_id.clone(), collected.review)].into_iter().collect();
                        reconcile_problems(&mut map.review, &checked_set, &rev_map);
                        batcher.push_problems(
                            touched
                                .iter()
                                .filter_map(|id| map.problems.get(id).cloned()),
                        );
                    }
                    new_baselines.insert(
                        view_id.clone(),
                        ViewBaseline {
                            snapshot_hash: snap_hash,
                            screenshot_hash,
                            shot: current_shot.clone(),
                        },
                    );
                    let status = if view_has_open_problem(&map.problems, &view_id) {
                        FrontViewStatus::Problem
                    } else {
                        FrontViewStatus::Ok
                    };
                    let view = FrontView {
                        id: view_id.clone(),
                        state: child_st.id.clone(),
                        size: variant.size,
                        theme: variant.theme.clone(),
                        language: variant.language.clone(),
                        data: variant.data,
                        status,
                        changed: false,
                        shot: current_shot,
                        before: None,
                    };
                    map.views.insert(view_id, view.clone());
                    batcher.push_view(view.clone());
                    all_views.push(view);
                }
            }
            batcher.flush();
        }

        all_views.sort_by(|a, b| a.id.cmp(&b.id));
        let views_checked = all_views.len();

        // Handle gone states (states whose route returned 404 or steps disappeared).
        let mut gone_states: Vec<String> = gone_states_set.into_iter().collect();
        if !gone_states.is_empty() && compile_error.is_none() && self.server.alive() {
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
            all_views.retain(|v| !gone_set.contains(&v.state));
            batcher.emit_gone(gone_states, gone_views, gone_problems);
        }

        if opts.update_baseline {
            for (k, v) in new_baselines {
                map.baselines.insert(k, v);
            }
        }

        let views_changed = all_views.iter().filter(|v| v.changed).count();
        let total_ms = total_start.elapsed().as_millis() as u64;

        let (phase, reason, log) = if let Some(ce) = compile_error {
            (FrontPhase::Failed, Some(FrontReason::Code), Some(ce))
        } else if opts.cancel.is_cancelled() {
            (FrontPhase::Stopped, Some(opts.cancel.reason()), None)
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
        run.views = expected_views;
        run.checked = views_checked;
        run.changed = views_changed;
        run.problems = map.open_problem_count();
        map.last_run = Some(run.clone());

        batcher.flush();
        batcher.emit_run(run.clone());

        let timing = CheckTiming {
            impact_ms,
            replay_ms: replay_ms_total,
            snapshot_ms: snapshot_ms_total,
            screenshot_ms: screenshot_ms_total,
            probe_ms: probe_ms_total,
            total_ms,
            states_total: map.states.len(),
            states_selected: selected_indices.len(),
            views_checked,
            views_changed,
            screenshots_taken,
        };

        Ok(CheckOutcome {
            run,
            views: all_views,
            problems: map.problems.values().cloned().collect(),
            review: map.review.values().cloned().collect(),
            review_count: map.open_review_count(),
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
    known_actions: Vec<String>,
    asset_changed: bool,
}

enum CheckWorkerEvent {
    CompileError(String),
    ViewDone {
        view: FrontView,
        baseline: Option<(String, ViewBaseline)>,
        probed: bool,
        findings: Vec<FrontProblem>,
        review_findings: Vec<FrontProblem>,
        gone_state: Option<String>,
        observed_shapes: HashMap<String, Value>,
        unanswered: Vec<UnansweredRequest>,
        updated_known_actions: Option<Vec<String>>,
        new_actions: Vec<InspectedAction>,
        replay_ms: u64,
        snapshot_ms: u64,
        screenshot_ms: u64,
        probe_ms: u64,
        took_shot: bool,
    },
}

/// Item 8 (B): Confirm non-baseline themes and languages by probing up to the first 3 states.
/// If switching theme leaves `DOMSnapshot` identical across all probed states, or switching
/// language leaves visible text identical across all probed states, prune that theme/language
/// from `variants` and `map.project` so we never double-count unsupported variants.
#[allow(clippy::too_many_arguments)]
async fn confirm_effective_variants(
    page: &CdpPage,
    base_url: &str,
    map: &mut FrontMap,
    selected_indices: &[usize],
    variants: Vec<VariantSpec>,
    config: &FrontConfig,
    step_timeout: Duration,
) -> Vec<VariantSpec> {
    let base_theme = variants[0].theme.clone();
    let base_lang = variants[0].language.clone();

    let extra_themes: BTreeSet<String> = variants
        .iter()
        .map(|v| v.theme.clone())
        .filter(|t| t != &base_theme)
        .collect();
    let extra_langs: BTreeSet<String> = variants
        .iter()
        .map(|v| v.language.clone())
        .filter(|l| l != &base_lang)
        .collect();

    if extra_themes.is_empty() && extra_langs.is_empty() {
        return variants;
    }

    let sample_indices: Vec<usize> = selected_indices.iter().copied().take(3).collect();
    let base_variant = VariantSpec {
        size: FrontSize::Desktop,
        theme: base_theme.clone(),
        language: base_lang.clone(),
        data: FrontDataMode::Normal,
    };

    // Capture baseline theme visual digests & visible text digests for up to 3 sample states.
    let _ = apply_variant_pre_nav(page, &base_variant).await;
    let mut base_themes = Vec::with_capacity(sample_indices.len());
    let mut base_texts = Vec::with_capacity(sample_indices.len());
    for &idx in &sample_indices {
        let st = &map.states[idx];
        let sels = map
            .meta
            .get(&st.id)
            .map(|m| m.selectors.as_slice())
            .unwrap_or(&[]);
        if replay_steps(page, base_url, &st.steps, sels, step_timeout, &base_variant, config)
            .await
            .is_ok()
        {
            let vis = read_theme_visual_digest(page).await;
            let txt = read_visible_text_digest(page).await;
            base_themes.push((idx, vis));
            base_texts.push((idx, txt));
        }
    }
    if base_themes.is_empty() {
        return variants;
    }

    let mut unsupported_themes = BTreeSet::new();
    for theme in extra_themes {
        let test_v = VariantSpec {
            size: FrontSize::Desktop,
            theme: theme.clone(),
            language: base_lang.clone(),
            data: FrontDataMode::Normal,
        };
        let _ = apply_variant_pre_nav(page, &test_v).await;
        let mut any_diff = false;
        for (idx, base_vis) in &base_themes {
            let st = &map.states[*idx];
            let sels = map
                .meta
                .get(&st.id)
                .map(|m| m.selectors.as_slice())
                .unwrap_or(&[]);
            if replay_steps(page, base_url, &st.steps, sels, step_timeout, &test_v, config)
                .await
                .is_ok()
            {
                let vis = read_theme_visual_digest(page).await;
                if &vis != base_vis {
                    any_diff = true;
                    break;
                }
            }
        }
        if !any_diff {
            unsupported_themes.insert(theme);
        }
    }

    let mut unsupported_langs = BTreeSet::new();
    for lang in extra_langs {
        let test_v = VariantSpec {
            size: FrontSize::Desktop,
            theme: base_theme.clone(),
            language: lang.clone(),
            data: FrontDataMode::Normal,
        };
        let _ = apply_variant_pre_nav(page, &test_v).await;
        let mut any_diff = false;
        for (idx, base_txt) in &base_texts {
            let st = &map.states[*idx];
            let sels = map
                .meta
                .get(&st.id)
                .map(|m| m.selectors.as_slice())
                .unwrap_or(&[]);
            if replay_steps(page, base_url, &st.steps, sels, step_timeout, &test_v, config)
                .await
                .is_ok()
            {
                let txt = read_visible_text_digest(page).await;
                if &txt != base_txt {
                    any_diff = true;
                    break;
                }
            }
        }
        if !any_diff {
            unsupported_langs.insert(lang);
        }
    }

    if !unsupported_themes.is_empty() {
        map.project
            .themes
            .retain(|t| !unsupported_themes.contains(t));
    }
    if !unsupported_langs.is_empty() {
        map.project
            .languages
            .retain(|l| !unsupported_langs.contains(l));
    }

    // Rewrite unsupported themes/languages on remaining variants back to baseline, then deduplicate!
    let mut seen = BTreeSet::new();
    let mut filtered = Vec::new();
    for mut v in variants {
        if unsupported_themes.contains(&v.theme) {
            v.theme = base_theme.clone();
        }
        if unsupported_langs.contains(&v.language) {
            v.language = base_lang.clone();
        }
        let key = v.key();
        if seen.insert(key) {
            filtered.push(v);
        }
    }
    filtered
}

async fn read_theme_visual_digest(page: &CdpPage) -> String {
    page.eval_json(
        "globalThis.__frontEngine ? globalThis.__frontEngine.themeVisualDigest() : ''",
        Duration::from_secs(2),
    )
    .await
    .ok()
    .and_then(|v| v.as_str().map(str::to_string))
    .unwrap_or_default()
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
            serde_json::json!({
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
            serde_json::json!({ "locale": locale }),
            Duration::from_secs(2),
        )
        .await;
    let _ = page
        .call(
            "Network.setExtraHTTPHeaders",
            serde_json::json!({ "headers": { "Accept-Language": format!("{locale},{};q=0.9", variant.language) } }),
            Duration::from_secs(2),
        )
        .await;

    Ok(())
}

/// Apply standard DOM theme/language attributes, declarative `FrontConfig` localStorage hooks,
/// and `long` text stress AFTER the page renders.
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
                    files: vec![
                        "apps/web/src/Home.tsx".into(),
                        "apps/web/src/index.css".into(),
                    ],
                },
                FrontState {
                    id: "st_cart".into(),
                    parent: None,
                    screen: "Cart".into(),
                    name: "".into(),
                    steps: vec![],
                    files: vec![
                        "apps/web/src/Cart.tsx".into(),
                        "apps/web/src/index.css".into(),
                    ],
                },
            ],
            views: BTreeMap::new(),
            problems: BTreeMap::new(),
            review: BTreeMap::new(),
            meta: BTreeMap::new(),
            baselines: BTreeMap::new(),
            skipped: Vec::new(),
            shared_files: vec!["apps/web/src/index.css".into()],
            suspected_dead_clicks: Vec::new(),
            unanswered_requests: Vec::new(),
            observed_api_shapes: BTreeMap::new(),
            pending_frontier: Vec::new(),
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
