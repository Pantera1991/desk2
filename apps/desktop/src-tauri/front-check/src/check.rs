//! Fast incremental checker with warm dev server & warm browser page pool.
//!
//! Workflow:
//! 1. Impact analysis: if a shared style/config file changed, select all states;
//!    otherwise select only states whose `files` list includes a changed file.
//! 2. Sync changed files into the warm isolated copy (no server restart).
//! 3. Replay shortest steps across warm page tabs (adaptive concurrency).
//! 4. Compare deterministic `DOMSnapshot` hash first; capture PNG screenshot and
//!    run the injected JS problem-finder only when layout/styles changed (or no baseline).

use crate::cdp::{CdpBrowser, CdpPage, MockConfig};
use crate::chrome::HeadlessChrome;
use crate::coverage::is_shared_affecting_file;
use crate::launch::RunningServer;
use crate::map::{
    apply_viewport, navigate_and_settle, replay_steps, settle_page, take_page_js_errors,
};
use crate::probe::{ProbeConfig, merge_view_problems, run_probe};
use crate::resources::{CancelToken, adaptive_page_concurrency};
use crate::scripts::DETERMINISM_INIT_JS;
use crate::snapshot::{capture_dom_snapshot_hash, capture_screenshot};
use crate::types::{
    CheckTiming, FrontDataMode, FrontEvent, FrontMap, FrontPhase, FrontProblem, FrontProject,
    FrontRun, FrontSize, FrontState, FrontView, FrontViewStatus, VariantSpec, ViewBaseline,
    now_unix_ms,
};
use serde_json::json;
use std::collections::{BTreeMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, RwLock};

#[derive(Debug, Clone)]
pub struct CheckOptions {
    /// Changed files relative to project root. Empty + `all_states = false` auto-detects from git.
    pub changed_files: Vec<String>,
    pub all_states: bool,
    pub variants: Vec<VariantSpec>,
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

/// Persistent warm session holding the isolated server, headless Chrome, persistent CDP
/// connection, and a pool of pre-warmed browser page tabs for sub-second incremental checks.
pub struct WarmSession {
    pub project: FrontProject,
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
        server_timeout: Duration,
        requested_pages: Option<usize>,
    ) -> Result<Self, String> {
        let (server, copy_ms, server_start_ms) =
            RunningServer::start(&project, server_timeout).await?;
        let (chrome, browser_start_ms) = HeadlessChrome::launch(server.port).await?;
        let cdp = CdpBrowser::connect(&chrome.browser_ws_url).await?;
        let mocks = Arc::new(MockConfig::load_for_project(Path::new(&project.root)));
        let page_count = adaptive_page_concurrency(requested_pages);

        let mut pages = Vec::with_capacity(page_count);
        for _ in 0..page_count {
            let data_mode = Arc::new(RwLock::new(FrontDataMode::Normal));
            let page = cdp
                .new_page(server.port, mocks.clone(), data_mode)
                .await?;
            page.add_init_script(DETERMINISM_INIT_JS).await?;
            let (vw, vh, mobile) = FrontSize::Desktop.viewport();
            apply_viewport(&page, vw, vh, mobile).await?;
            pages.push(page);
        }

        Ok(Self {
            project,
            server,
            chrome,
            cdp,
            pages,
            copy_ms,
            server_start_ms,
            browser_start_ms,
        })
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

        let impact_start = Instant::now();
        let changed_files = if opts.all_states {
            Vec::new()
        } else if !opts.changed_files.is_empty() {
            opts.changed_files.clone()
        } else {
            detect_git_changed_files(Path::new(&map.project.root))
        };

        // Sync modified files into our warm isolated copy without restarting the server.
        if !changed_files.is_empty() {
            let root = Path::new(&map.project.root);
            for rel in &changed_files {
                let _ = self.server.sync_changed_file(root, rel);
            }
            // Brief settle for Vite/Next dev file watcher if external dev server.
            if self.project.start != "builtin:static" {
                tokio::time::sleep(Duration::from_millis(180)).await;
            }
        }

        let selected_indices = if opts.all_states || changed_files.is_empty() {
            (0..map.states.len()).collect::<Vec<_>>()
        } else {
            select_affected_states(map, &changed_files)
        };
        let impact_ms = impact_start.elapsed().as_millis() as u64;

        let variants = if opts.variants.is_empty() {
            vec![VariantSpec {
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
            }]
        } else {
            opts.variants.clone()
        };

        let total_views = selected_indices.len() * variants.len();
        let mut run = FrontRun {
            id: run_id.clone(),
            phase: FrontPhase::Checking,
            started_at,
            ms: 0,
            states: map.states.len(),
            views: total_views,
            checked: 0,
            changed: 0,
            problems: 0,
            reason: None,
            skipped: map.skipped.clone(),
        };
        if let Some(cb) = on_event.as_deref_mut() {
            cb(FrontEvent::Run { run: run.clone() });
        }

        if selected_indices.is_empty() {
            let total_ms = total_start.elapsed().as_millis() as u64;
            run.phase = FrontPhase::Done;
            run.ms = total_ms;
            if let Some(cb) = on_event.as_deref_mut() {
                cb(FrontEvent::Run { run: run.clone() });
            }
            return Ok(CheckOutcome {
                run,
                views: Vec::new(),
                problems: Vec::new(),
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
        let results = Arc::new(Mutex::new(WorkerAggregate::default()));

        let base_url = self.server.base_url.clone();
        let server_port = self.server.port;
        let variants_arc = Arc::new(variants);
        let cancel = opts.cancel.clone();
        let step_timeout = if self.project.label.contains("SSR") {
            opts.step_timeout.max(Duration::from_secs(25))
        } else {
            opts.step_timeout
        };
        let force_shots = opts.force_screenshots;
        let probe_unchanged = opts.probe_unchanged;
        let shots_dir = opts.save_screenshots_dir.clone();

        // Take pages temporarily so workers can run concurrently across warm tabs, then return them!
        let taken_pages = std::mem::take(&mut self.pages);
        let mut handles = Vec::with_capacity(taken_pages.len());

        for page in taken_pages {
            let queue = queue.clone();
            let baselines = baselines_snapshot.clone();
            let results = results.clone();
            let base_url = base_url.clone();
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
                    let job = { queue.lock().await.pop_front() };
                    let Some(job) = job else { break };

                    for variant in variants.iter() {
                        if cancel.is_cancelled() {
                            break;
                        }
                        let view_id = format!("{}:{}", job.state.id, variant.key());

                        let need_variant_apply = active_variant.as_ref() != Some(variant);
                        let t_replay = Instant::now();
                        if need_variant_apply {
                            let _ = apply_variant_pre_nav(&page, variant).await;
                            active_variant = Some(variant.clone());
                        }
                        let _ = page.take_stats().await;

                        let replay_res = replay_steps(
                            &page,
                            &base_url,
                            &job.state.steps,
                            &job.selectors,
                            step_timeout,
                        )
                        .await;
                        if replay_res.is_ok() {
                            let _ = apply_variant_post_nav(&page, variant).await;
                        }
                        let replay_ms = t_replay.elapsed().as_millis() as u64;

                        if replay_res.is_err() {
                            let mut agg = results.lock().await;
                            agg.replay_ms += replay_ms;
                            agg.views.push(FrontView {
                                id: view_id,
                                state: job.state.id.clone(),
                                size: variant.size,
                                theme: variant.theme.clone(),
                                language: variant.language.clone(),
                                data: Some(variant.data),
                                status: FrontViewStatus::Failed,
                                changed: false,
                            });
                            continue;
                        }

                        // Stage 1: Fast DOMSnapshot hash comparison.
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
                                        data: Some(variant.data),
                                        status: FrontViewStatus::Failed,
                                        changed: false,
                                    });
                                    continue;
                                }
                            };

                        let prev = baselines.get(&view_id);
                        let snapshot_changed = prev
                            .map(|b| b.snapshot_hash != snap_hash)
                            .unwrap_or(true);

                        let mut screenshot_hash = prev.and_then(|b| b.screenshot_hash.clone());
                        let mut screenshot_ms = 0u64;
                        let mut took_shot = false;
                        let mut changed = prev.is_some() && snapshot_changed;

                        // Stage 2: Screenshot & problem probe ONLY if snapshot changed, missing baseline, or forced.
                        if snapshot_changed || force_shots {
                            if let Ok((png_bytes, png_hash, sms)) = capture_screenshot(&page).await {
                                screenshot_ms = sms;
                                took_shot = true;
                                if let Some(prev_b) = prev {
                                    if let Some(ref prev_png) = prev_b.screenshot_hash {
                                        changed = prev_png != &png_hash || snapshot_changed;
                                    } else {
                                        changed = snapshot_changed;
                                    }
                                }
                                if let Some(ref dir) = shots_dir {
                                    let _ = std::fs::create_dir_all(dir);
                                    let safe = view_id.replace(':', "_");
                                    let _ = std::fs::write(dir.join(format!("{safe}.png")), &png_bytes);
                                }
                                screenshot_hash = Some(png_hash);
                            }
                        }

                        let mut status = FrontViewStatus::Ok;
                        let mut probe_ms = 0u64;
                        let mut found_problems: Option<(crate::probe::ProbeReport, crate::cdp::PageNetStats, Vec<String>)> = None;

                        if snapshot_changed || force_shots || probe_unchanged || prev.is_none() {
                            let net = page.take_stats().await;
                            let js_errs = take_page_js_errors(&page).await;
                            if let Ok((report, pms)) =
                                run_probe(&page, &probe_js, variant.size == FrontSize::Phone).await
                            {
                                probe_ms = pms;
                                if !report.problems.is_empty()
                                    || !js_errs.is_empty()
                                    || !net.js_errors.is_empty()
                                    || !net.failed_requests.is_empty()
                                {
                                    status = FrontViewStatus::Problem;
                                }
                                found_problems = Some((report, net, js_errs));
                            }
                        }

                        let mut agg = results.lock().await;
                        agg.replay_ms += replay_ms;
                        agg.snapshot_ms += snap_ms;
                        agg.screenshot_ms += screenshot_ms;
                        agg.probe_ms += probe_ms;
                        if took_shot {
                            agg.screenshots_taken += 1;
                        }
                        if let Some((report, net, js_errs)) = found_problems {
                            merge_view_problems(
                                &mut agg.problems,
                                &view_id,
                                &report,
                                &net,
                                &js_errs,
                                &job.state.steps,
                                &job.state.files,
                            );
                        }
                        agg.new_baselines.insert(
                            view_id.clone(),
                            ViewBaseline {
                                snapshot_hash: snap_hash,
                                screenshot_hash,
                            },
                        );
                        agg.views.push(FrontView {
                            id: view_id,
                            state: job.state.id.clone(),
                            size: variant.size,
                            theme: variant.theme.clone(),
                            language: variant.language.clone(),
                            data: Some(variant.data),
                            status,
                            changed,
                        });
                    }
                }
                page
            }));
        }

        // Reclaim warm pages so the next check reuses them immediately!
        for h in handles {
            if let Ok(page) = h.await {
                self.pages.push(page);
            }
        }

        let mut agg = Arc::try_unwrap(results)
            .map(|m| m.into_inner())
            .unwrap_or_default();
        agg.views.sort_by(|a, b| a.id.cmp(&b.id));

        if opts.update_baseline {
            for (k, v) in agg.new_baselines {
                map.baselines.insert(k, v);
            }
        }

        let views_changed = agg.views.iter().filter(|v| v.changed).count();
        let problems: Vec<FrontProblem> = agg.problems.into_values().collect();
        let total_ms = total_start.elapsed().as_millis() as u64;

        run.phase = if opts.cancel.is_cancelled() {
            FrontPhase::Stopped
        } else {
            FrontPhase::Done
        };
        run.ms = total_ms;
        run.checked = agg.views.len();
        run.changed = views_changed;
        run.problems = problems.len();

        if let Some(cb) = on_event.as_deref_mut() {
            cb(FrontEvent::Views {
                run: run_id.clone(),
                views: agg.views.clone(),
            });
            if !problems.is_empty() {
                cb(FrontEvent::Problems {
                    run: run_id.clone(),
                    problems: problems.clone(),
                });
            }
            cb(FrontEvent::Run { run: run.clone() });
        }

        let timing = CheckTiming {
            impact_ms,
            replay_ms: agg.replay_ms,
            snapshot_ms: agg.snapshot_ms,
            screenshot_ms: agg.screenshot_ms,
            probe_ms: agg.probe_ms,
            total_ms,
            states_total: map.states.len(),
            states_selected: selected_indices.len(),
            views_checked: agg.views.len(),
            views_changed,
            screenshots_taken: agg.screenshots_taken,
        };

        Ok(CheckOutcome {
            run,
            views: agg.views,
            problems,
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

#[derive(Default)]
struct WorkerAggregate {
    views: Vec<FrontView>,
    problems: BTreeMap<String, FrontProblem>,
    new_baselines: BTreeMap<String, ViewBaseline>,
    replay_ms: u64,
    snapshot_ms: u64,
    screenshot_ms: u64,
    probe_ms: u64,
    screenshots_taken: usize,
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

/// Detect uncommitted modified/untracked files via git (excluding `.front-check/`).
pub fn detect_git_changed_files(root: &Path) -> Vec<String> {
    let Ok(out) = std::process::Command::new("git")
        .arg("-C")
        .arg(root)
        .args(["--no-optional-locks", "status", "--porcelain"])
        .output()
    else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|line| {
            let path = line.get(3..)?.trim();
            let path = path.split(" -> ").last()?.trim_matches('"');
            if path.is_empty() || path.starts_with(".front-check/") {
                None
            } else {
                Some(path.to_string())
            }
        })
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

/// Apply DOM-level theme/language attributes and `long` text stress AFTER the page renders.
pub async fn apply_variant_post_nav(page: &CdpPage, variant: &VariantSpec) -> Result<(), String> {
    let is_dark = variant.theme.eq_ignore_ascii_case("dark");
    let lang = serde_json::to_string(&variant.language).unwrap_or_else(|_| "\"en\"".into());
    let theme = serde_json::to_string(&variant.theme).unwrap_or_else(|_| "\"light\"".into());
    let desk_theme = if is_dark { "obsidian" } else { "light" };
    let is_long = variant.data == FrontDataMode::Long;

    let script = format!(
        r#"(() => {{
  const root = document.documentElement;
  root.setAttribute("lang", {lang});
  root.setAttribute("data-theme", {theme});
  root.classList.toggle("dark", {is_dark});
  root.classList.toggle("light", !{is_dark});
  try {{
    // Desk browser-preview compatibility when present.
    const raw = localStorage.getItem("desk2.prefs");
    const prefs = raw ? JSON.parse(raw) : {{}};
    if (prefs.lang !== {lang} || prefs.windowTheme !== "{desk_theme}") {{
      prefs.lang = {lang};
      prefs.windowTheme = "{desk_theme}";
      localStorage.setItem("desk2.prefs", JSON.stringify(prefs));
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
        opts.server_timeout,
        opts.concurrency,
    )
    .await?;
    let outcome = session.check(map, &opts, on_event).await;
    session.close().await;
    outcome
}

/// Ensure a page is navigated cleanly (exposed for variants & fuzzer modules).
pub async fn open_route(page: &CdpPage, base_url: &str, route: &str, timeout: Duration) -> Result<(), String> {
    let url = crate::map::join_route_url(base_url, route);
    navigate_and_settle(page, &url, timeout).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::MapTiming;

    fn sample_map() -> FrontMap {
        FrontMap {
            version: 1,
            project: FrontProject {
                root: "/repo".into(),
                dir: "apps/web".into(),
                label: "React i Vite".into(),
                start: "pnpm dev".into(),
                screens: 3,
                sizes: vec![FrontSize::Desktop, FrontSize::Phone],
                themes: vec!["light".into(), "dark".into()],
                languages: vec!["en".into()],
                data_modes: FrontDataMode::all(),
                allowed: true,
            },
            states: vec![
                FrontState {
                    id: "s001".into(),
                    parent: None,
                    screen: "Home".into(),
                    name: "domyślny".into(),
                    steps: vec![],
                    files: vec!["apps/web/src/Home.tsx".into(), "apps/web/src/index.css".into()],
                },
                FrontState {
                    id: "s002".into(),
                    parent: None,
                    screen: "Cart".into(),
                    name: "domyślny".into(),
                    steps: vec![],
                    files: vec!["apps/web/src/Cart.tsx".into(), "apps/web/src/index.css".into()],
                },
            ],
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
