//! Embedded real `packages/front-check` visual-defect probe (zero stub, never searched in user
//! project), separate `review` suspicion handling, `settling > 0` retry with attempt limit,
//! `from_dead_click` parity with `packages/front-check/src/outside.ts`, and explicit logging of
//! unknown problem kinds so nothing is silently dropped.

use crate::cdp::{CdpPage, JsRuntimeError, PageNetStats};
use crate::outside::{from_dead_click, from_error, from_request};
use crate::types::{
    FrontKind, FrontProblem, FrontProblemPlace, FrontProblemStatus, FrontRect, FrontSeverity,
    FrontStep, FrontText,
};
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// Real `packages/front-check` single-file IIFE bundle compiled by `build.mjs` and embedded
/// directly into the engine binary.
pub const EMBEDDED_PROBE_JS: &str = include_str!("../assets/front-check.js");

/// Maximum number of re-check attempts when `Report.settling > 0` (hard attempt limit + 3s time cap).
pub const MAX_SETTLING_ATTEMPTS: usize = 6;
const SETTLING_RETRY_DELAY: Duration = Duration::from_millis(180);
const MAX_SETTLING_WAIT: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Default)]
pub struct ProbeConfig {
    /// Optional override path to a custom `front-check.js` bundle (for testing/CLI override).
    pub bundle_path: Option<PathBuf>,
    /// Optional raw JS source override.
    pub bundle_source: Option<String>,
}

impl ProbeConfig {
    /// Always returns the embedded real `packages/front-check` bundle unless an explicit
    /// override was passed — NEVER looks inside the target project's directory.
    pub fn resolve_js(&self, _unused_project_root: Option<&Path>) -> String {
        if let Some(ref src) = self.bundle_source {
            return src.clone();
        }
        if let Some(ref path) = self.bundle_path
            && let Ok(text) = std::fs::read_to_string(path)
        {
            return text;
        }
        EMBEDDED_PROBE_JS.to_string()
    }
}

/// Mirror of `packages/front-check/src/types.ts::Report`.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeReport {
    #[serde(default)]
    pub problems: Vec<ProbeProblem>,
    #[serde(default)]
    pub review: Vec<ProbeProblem>,
    #[serde(default)]
    pub settling: u32,
    #[serde(default)]
    pub ms: f64,
    #[serde(default)]
    pub view: ProbeViewDims,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeViewDims {
    #[serde(default)]
    pub width: u32,
    #[serde(default)]
    pub height: u32,
    #[serde(default)]
    pub page_width: u32,
    #[serde(default)]
    pub page_height: u32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeProblem {
    pub kind: String,
    pub severity: FrontSeverity,
    pub key: String,
    #[serde(default)]
    pub rects: Vec<FrontRect>,
    #[serde(default)]
    pub element: Option<ProbeElement>,
    #[serde(default)]
    pub say: FrontText,
    /// Optional resolved component source (populated by engine helper when React/Vue/Svelte metadata exists).
    #[serde(default)]
    pub source: Option<ElementSource>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeElement {
    pub selector: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ElementSource {
    pub file: String,
    #[serde(default)]
    pub line: Option<u32>,
}

/// Result of converting a `ProbeReport` + runtime/network events for one view,
/// keeping confirmed `problems` strictly separate from `review` suspicions and recording any
/// unknown `kind` names so nothing vanishes silently.
#[derive(Debug, Clone, Default)]
pub struct CollectedViewProbe {
    pub problems: Vec<FrontProblem>,
    pub review: Vec<FrontProblem>,
    pub unknown_kinds: Vec<String>,
}

/// Inject the real `packages/front-check` bundle (if not yet present), temporarily hide
/// framework dev-tool badges, call `globalThis.__frontCheck.check({ touch, waitedMs })`,
/// re-check up to `MAX_SETTLING_ATTEMPTS` times (and at most 3s) while `report.settling > 0`,
/// and enrich BOTH `problems` and `review` with real React/Vue/Svelte source metadata.
pub async fn run_probe(
    page: &CdpPage,
    probe_js: &str,
    touch: bool,
) -> Result<(ProbeReport, u64), String> {
    let started = Instant::now();
    let _ = page
        .eval_json(
            "globalThis.__frontEngine && globalThis.__frontEngine.setDevToolsHidden(true)",
            Duration::from_secs(1),
        )
        .await;

    let enrich_block = r#"
  if (rep && globalThis.__frontEngine) {
    for (const list of [rep.problems, rep.review]) {
      if (!Array.isArray(list)) continue;
      for (const p of list) {
        if (!p.source && p.element && p.element.selector) {
          p.source = globalThis.__frontEngine.sourceOf(p.element.selector);
        }
      }
    }
  }
"#;

    let inject_and_check = format!(
        "(() => {{\n\
  if (!globalThis.__frontCheck) {{ {probe_js}\n }}\n\
  const rep = globalThis.__frontCheck.check({{ touch: {touch}, waitedMs: 1200 }});\n\
  {enrich_block}\n\
  return rep;\n\
}})()"
    );

    let mut report: ProbeReport = {
        let val = page.eval_json(&inject_and_check, Duration::from_secs(6)).await?;
        serde_json::from_value(val)
            .map_err(|e| format!("Invalid Report from __frontCheck.check(): {e}"))?
    };

    // Retry when `settling > 0`, bounded by both explicit attempt limit and 3s max wait.
    let settle_deadline = Instant::now() + MAX_SETTLING_WAIT;
    let mut attempts = 0usize;
    while report.settling > 0 && attempts < MAX_SETTLING_ATTEMPTS && Instant::now() < settle_deadline {
        attempts += 1;
        tokio::time::sleep(SETTLING_RETRY_DELAY).await;
        let waited_ms = 1200 + (attempts as u64) * (SETTLING_RETRY_DELAY.as_millis() as u64);
        let recheck = format!(
            "(() => {{\n\
  const rep = globalThis.__frontCheck.check({{ touch: {touch}, waitedMs: {waited_ms} }});\n\
  {enrich_block}\n\
  return rep;\n\
}})()"
        );
        if let Ok(val) = page.eval_json(&recheck, Duration::from_secs(5)).await
            && let Ok(next_rep) = serde_json::from_value::<ProbeReport>(val)
        {
            report = next_rep;
        } else {
            break;
        }
    }

    let _ = page
        .eval_json(
            "globalThis.__frontEngine && globalThis.__frontEngine.setDevToolsHidden(false)",
            Duration::from_secs(1),
        )
        .await;

    let ms = started.elapsed().as_millis() as u64;
    Ok((report, ms))
}

/// Build a definite `dead-click` problem matching `packages/front-check/src/outside.ts::fromDeadClick`
/// (exact same key, severity, and Polish/English sentences).
#[allow(clippy::too_many_arguments)]
pub fn build_covered_dead_click_problem(
    view_id: &str,
    selector: &str,
    label: &str,
    slot: &str,
    covered_by: &str,
    rect: FrontRect,
    source: Option<&ElementSource>,
    steps: &[FrontStep],
    project_root: &Path,
    copy_root: &Path,
    front_dir: &str,
) -> FrontProblem {
    let mut problem = from_dead_click(
        selector,
        Some(slot),
        Some(label),
        Some(rect),
        Some(covered_by),
    );
    for place in &mut problem.places {
        place.view = view_id.to_string();
    }
    if let Some(s) = source {
        problem.file = normalize_source_file(&s.file, project_root, copy_root, front_dir);
        problem.line = s.line;
    }
    problem.steps = (steps.len() > 1).then(|| steps.to_vec());
    problem
}

/// Returns `true` ONLY when a failed request is a false-positive HTTP 403 returned by Vite's
/// `server.fs.strict` for a file inside the original project's symlinked `node_modules` (e.g.
/// `/@fs/<project_root>/node_modules/.pnpm/@fontsource+inter/...`).
///
/// Real project 403s (e.g. `/api/*`, `/src/*`, `/@fs/<project_root>/src/*`), ANY 404 (even inside
/// `node_modules`), and any path-traversal attempt (`..`) ALWAYS return `false` and remain reported.
pub fn is_vite_symlink_node_modules_403(
    raw_url: &str,
    status: Option<u16>,
    project_root: &Path,
) -> bool {
    if status != Some(403) {
        return false;
    }
    let Ok(parsed) = url::Url::parse(raw_url) else {
        return false;
    };
    if !matches!(parsed.host_str(), Some("127.0.0.1") | Some("localhost")) {
        return false;
    }
    let Some(fs_tail) = parsed.path().strip_prefix("/@fs/") else {
        return false;
    };
    let decoded = percent_decode_path(fs_tail);
    if decoded.is_empty()
        || decoded.split('/').any(|seg| seg == "..")
        || decoded.contains('\\')
    {
        return false;
    }
    let abs = format!("/{decoded}");

    let mut roots = vec![project_root.to_string_lossy().replace('\\', "/")];
    if let Ok(canon) = project_root.canonicalize() {
        let c = canon.to_string_lossy().replace('\\', "/");
        if !roots.contains(&c) {
            roots.push(c);
        }
    }

    roots.iter().any(|root| {
        let prefix = format!("{}/", root.trim_end_matches('/'));
        if let Some(rel) = abs.strip_prefix(&prefix) {
            rel.starts_with("node_modules/") || rel.contains("/node_modules/")
        } else {
            false
        }
    })
}

fn percent_decode_path(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2]))
        {
            out.push((hi << 4) | lo);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Normalize a framework debug source path (e.g. from React `_debugSource`, Vue `__file`,
/// Svelte `__svelte_meta`) relative to `project_root` / `copy_root`.
pub fn normalize_source_file(
    raw: &str,
    project_root: &Path,
    copy_root: &Path,
    front_dir: &str,
) -> Option<String> {
    let clean = raw
        .trim()
        .trim_start_matches("file://")
        .split('?')
        .next()
        .unwrap_or(raw)
        .replace('\\', "/");
    if clean.is_empty() || clean.contains("node_modules") {
        return None;
    }
    for base in [copy_root, project_root] {
        let base_s = base.to_string_lossy().replace('\\', "/");
        if let Some(rest) = clean.strip_prefix(&base_s) {
            let rel = rest.trim_start_matches('/');
            if !rel.is_empty() {
                return Some(rel.to_string());
            }
        }
    }
    if !clean.starts_with('/') {
        let trimmed = clean.trim_start_matches("./");
        if !trimmed.is_empty() {
            return Some(if front_dir.is_empty() || trimmed.starts_with(&format!("{front_dir}/")) {
                trimmed.to_string()
            } else {
                format!("{front_dir}/{trimmed}")
            });
        }
    }
    None
}

#[allow(clippy::too_many_arguments)]
fn convert_probe_list(
    view_id: &str,
    list: &[ProbeProblem],
    step_opt: &Option<Vec<FrontStep>>,
    project_root: &Path,
    copy_root: &Path,
    front_dir: &str,
    unknown_kinds: &mut Vec<String>,
) -> BTreeMap<String, FrontProblem> {
    let mut by_id = BTreeMap::<String, FrontProblem>::new();
    for p in list {
        let Some(kind) = FrontKind::from_str_opt(&p.kind) else {
            // Never drop an unknown kind silently — log it explicitly with its name!
            eprintln!(
                "[front-check] unknown problem kind {:?} (key={}, view={})",
                p.kind, p.key, view_id
            );
            unknown_kinds.push(p.kind.clone());
            continue;
        };
        let id = if p.key.contains('|') {
            p.key.clone()
        } else {
            format!("{}|{}", kind.as_str(), p.key)
        };
        let (file, line) = match p.source.as_ref() {
            Some(src) => (
                normalize_source_file(&src.file, project_root, copy_root, front_dir),
                src.line,
            ),
            None => (None, None),
        };
        let title = FrontText {
            pl: if !p.say.pl.is_empty() {
                p.say.pl.clone()
            } else {
                p.say.en.clone()
            },
            en: if !p.say.en.is_empty() {
                p.say.en.clone()
            } else {
                p.say.pl.clone()
            },
        };
        let entry = by_id.entry(id.clone()).or_insert_with(|| FrontProblem {
            id,
            kind,
            severity: p.severity,
            title,
            places: Vec::new(),
            file,
            line,
            steps: step_opt.clone(),
            status: FrontProblemStatus::New,
        });
        entry.places.push(FrontProblemPlace {
            view: view_id.to_string(),
            rects: p.rects.clone(),
        });
    }
    by_id
}

/// Collect BOTH confirmed `problems` and separate `review` suspicions for a SINGLE view,
/// logging any unknown `kind` names explicitly so nothing disappears silently.
#[allow(clippy::too_many_arguments)]
pub fn collect_view_probe(
    view_id: &str,
    report: &ProbeReport,
    net: &PageNetStats,
    page_js_errors: &[JsRuntimeError],
    steps: &[FrontStep],
    project_root: &Path,
    copy_root: &Path,
    front_dir: &str,
) -> CollectedViewProbe {
    let step_opt = (steps.len() > 1).then(|| steps.to_vec());
    let mut unknown_kinds = Vec::new();

    let mut by_id = convert_probe_list(
        view_id,
        &report.problems,
        &step_opt,
        project_root,
        copy_root,
        front_dir,
        &mut unknown_kinds,
    );
    let review_by_id = convert_probe_list(
        view_id,
        &report.review,
        &step_opt,
        project_root,
        copy_root,
        front_dir,
        &mut unknown_kinds,
    );

    for err in page_js_errors.iter().chain(net.js_errors.iter()) {
        if err.message.trim().is_empty() {
            continue;
        }
        let mut fp = from_error(&err.message, err.source.as_deref(), err.line);
        fp.steps = step_opt.clone();
        fp.places.push(FrontProblemPlace {
            view: view_id.to_string(),
            rects: Vec::new(),
        });
        by_id.entry(fp.id.clone()).or_insert(fp);
    }

    for req in &net.failed_requests {
        if is_vite_symlink_node_modules_403(&req.url, req.status, project_root) {
            continue;
        }
        if let Some(mut fp) = from_request(
            &req.url,
            Some(&req.method),
            req.status,
            req.error.as_deref(),
            req.resource_type.as_deref(),
        ) {
            fp.steps = step_opt.clone();
            fp.places.push(FrontProblemPlace {
                view: view_id.to_string(),
                rects: Vec::new(),
            });
            by_id.entry(fp.id.clone()).or_insert(fp);
        }
    }

    CollectedViewProbe {
        problems: by_id.into_values().collect(),
        review: review_by_id.into_values().collect(),
        unknown_kinds,
    }
}

/// Convenience wrapper returning only confirmed `problems` (keeping `review` separate).
#[allow(clippy::too_many_arguments)]
pub fn collect_view_findings(
    view_id: &str,
    report: &ProbeReport,
    net: &PageNetStats,
    page_js_errors: &[JsRuntimeError],
    steps: &[FrontStep],
    project_root: &Path,
    copy_root: &Path,
    front_dir: &str,
) -> Vec<FrontProblem> {
    collect_view_probe(
        view_id,
        report,
        net,
        page_js_errors,
        steps,
        project_root,
        copy_root,
        front_dir,
    )
    .problems
}

/// Reconcile newly observed problems for `checked_views` against a persisted store.
pub fn reconcile_problems(
    store: &mut BTreeMap<String, FrontProblem>,
    checked_views: &BTreeSet<String>,
    observed_per_view: &BTreeMap<String, Vec<FrontProblem>>,
) -> Vec<String> {
    let mut touched = BTreeSet::<String>::new();

    let mut incoming = BTreeMap::<String, FrontProblem>::new();
    for findings in observed_per_view.values() {
        for f in findings {
            let entry = incoming.entry(f.id.clone()).or_insert_with(|| FrontProblem {
                id: f.id.clone(),
                kind: f.kind,
                severity: f.severity,
                title: f.title.clone(),
                places: Vec::new(),
                file: f.file.clone(),
                line: f.line,
                steps: f.steps.clone(),
                status: FrontProblemStatus::New,
            });
            for pl in &f.places {
                if !entry.places.iter().any(|p| p.view == pl.view) {
                    entry.places.push(pl.clone());
                }
            }
            if entry.file.is_none() && f.file.is_some() {
                entry.file = f.file.clone();
                entry.line = f.line;
            }
        }
    }

    for (id, existing) in store.iter_mut() {
        if existing.kind == FrontKind::DeadClick && !incoming.contains_key(id) {
            continue;
        }
        let had_checked = existing
            .places
            .iter()
            .any(|pl| checked_views.contains(&pl.view));
        if !had_checked {
            continue;
        }
        let observed_views: BTreeSet<&str> = incoming
            .get(id)
            .map(|p| p.places.iter().map(|pl| pl.view.as_str()).collect())
            .unwrap_or_default();

        let remaining: Vec<FrontProblemPlace> = existing
            .places
            .iter()
            .filter(|pl| {
                !checked_views.contains(&pl.view) || observed_views.contains(pl.view.as_str())
            })
            .cloned()
            .collect();

        if remaining.is_empty() && observed_views.is_empty() {
            if existing.status != FrontProblemStatus::Kept
                && existing.status != FrontProblemStatus::Fixed
            {
                existing.status = FrontProblemStatus::Fixed;
                touched.insert(id.clone());
            }
        } else if remaining.len() != existing.places.len() {
            existing.places = remaining;
            touched.insert(id.clone());
        }
    }

    for (id, inc) in incoming {
        match store.get_mut(&id) {
            Some(existing) => {
                if existing.status == FrontProblemStatus::Fixed {
                    existing.status = FrontProblemStatus::Back;
                    existing.places = inc.places;
                } else {
                    for pl in inc.places {
                        if let Some(slot) = existing.places.iter_mut().find(|p| p.view == pl.view) {
                            *slot = pl;
                        } else {
                            existing.places.push(pl);
                        }
                    }
                }
                existing.title = inc.title;
                existing.severity = inc.severity;
                if existing.file.is_none() && inc.file.is_some() {
                    existing.file = inc.file;
                    existing.line = inc.line;
                }
                if existing.steps.is_none() && inc.steps.is_some() {
                    existing.steps = inc.steps;
                }
                touched.insert(id);
            }
            None => {
                store.insert(id.clone(), inc);
                touched.insert(id);
            }
        }
    }

    touched.into_iter().collect()
}

/// Returns `true` if `view_id` currently has at least one unaccepted open problem
/// (status other than `Fixed` and `Kept`) in `store`.
pub fn view_has_open_problem(store: &BTreeMap<String, FrontProblem>, view_id: &str) -> bool {
    store.values().any(|p| {
        !matches!(p.status, FrontProblemStatus::Fixed | FrontProblemStatus::Kept)
            && p.places.iter().any(|pl| pl.view == view_id)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_problem(id: &str, view: &str, status: FrontProblemStatus) -> FrontProblem {
        FrontProblem {
            id: id.into(),
            kind: FrontKind::BrokenImage,
            severity: FrontSeverity::High,
            title: FrontText {
                pl: "Obraz się nie wczytał".into(),
                en: "Image did not load".into(),
            },
            places: vec![FrontProblemPlace {
                view: view.into(),
                rects: vec![],
            }],
            file: None,
            line: None,
            steps: None,
            status,
        }
    }

    #[test]
    fn embedded_real_front_check_bundle_is_loaded_without_project_lookup() {
        assert!(
            EMBEDDED_PROBE_JS.len() > 20_000,
            "expected real minified packages/front-check bundle (>20KB), got {} bytes",
            EMBEDDED_PROBE_JS.len()
        );
        assert!(EMBEDDED_PROBE_JS.contains("__frontCheck"));
        assert!(EMBEDDED_PROBE_JS.contains("contrast"));
        assert!(EMBEDDED_PROBE_JS.contains("touch-target"));
        let resolved =
            ProbeConfig::default().resolve_js(Some(Path::new("/nonexistent/user/project")));
        assert_eq!(resolved.len(), EMBEDDED_PROBE_JS.len());
    }

    /// Fails immediately whenever `assets/front-check.js` drifts from `packages/front-check/src/*`.
    #[test]
    fn embedded_bundle_matches_built_packages_front_check_source() {
        let pkg_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../packages/front-check");
        assert!(
            pkg_dir.join("build.mjs").is_file(),
            "expected packages/front-check/build.mjs at {}",
            pkg_dir.display()
        );
        let output = std::process::Command::new("node")
            .current_dir(&pkg_dir)
            .args([
                "-e",
                "import('./build.mjs').then(m => m.bundle()).then(c => process.stdout.write(c))",
            ])
            .output()
            .expect("failed to execute node on packages/front-check/build.mjs");
        assert!(
            output.status.success(),
            "packages/front-check/build.mjs failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let built = String::from_utf8(output.stdout).expect("built JS must be valid UTF-8");
        assert_eq!(
            EMBEDDED_PROBE_JS, built,
            "assets/front-check.js is out of sync with packages/front-check source! Rebuild with `node packages/front-check/build.mjs`."
        );
    }

    #[test]
    fn review_is_collected_separately_from_problems_and_unknown_kind_is_logged() {
        let rep = ProbeReport {
            problems: vec![
                ProbeProblem {
                    kind: "broken-image".into(),
                    severity: FrontSeverity::High,
                    key: "broken-image|/a.png".into(),
                    rects: vec![],
                    element: None,
                    say: FrontText {
                        pl: "Obrazek się nie wczytał".into(),
                        en: "Picture did not load".into(),
                    },
                    source: None,
                },
                ProbeProblem {
                    kind: "future-unrecognized-kind".into(),
                    severity: FrontSeverity::Low,
                    key: "future-unrecognized-kind|x".into(),
                    rects: vec![],
                    element: None,
                    say: FrontText {
                        pl: "Nowy rodzaj".into(),
                        en: "New kind".into(),
                    },
                    source: None,
                },
            ],
            review: vec![ProbeProblem {
                kind: "contrast".into(),
                severity: FrontSeverity::Low,
                key: "contrast|unknown|div".into(),
                rects: vec![],
                element: None,
                say: FrontText {
                    pl: "Tekst może być słabo widoczny".into(),
                    en: "Text may be hard to read".into(),
                },
                source: None,
            }],
            ..ProbeReport::default()
        };

        let collected = collect_view_probe(
            "v1",
            &rep,
            &PageNetStats::default(),
            &[],
            &[],
            Path::new("/repo"),
            Path::new("/copy"),
            "",
        );
        assert_eq!(collected.problems.len(), 1);
        assert_eq!(collected.problems[0].kind, FrontKind::BrokenImage);
        assert_eq!(collected.review.len(), 1);
        assert_eq!(collected.review[0].kind, FrontKind::Contrast);
        assert_eq!(
            collected.unknown_kinds,
            vec!["future-unrecognized-kind".to_string()],
            "unknown kind must be recorded/logged explicitly, never dropped silently"
        );
    }

    #[test]
    fn unchanged_view_preserves_problems_and_lifecycle_transitions_fixed_back_kept() {
        let mut store = BTreeMap::new();
        store.insert("p1".into(), mk_problem("p1", "v1", FrontProblemStatus::New));
        store.insert("p2".into(), mk_problem("p2", "v2", FrontProblemStatus::New));
        store.insert("p3".into(), mk_problem("p3", "v1", FrontProblemStatus::Kept));

        let checked: BTreeSet<String> = ["v1".to_string()].into_iter().collect();
        let observed: BTreeMap<String, Vec<FrontProblem>> =
            [("v1".to_string(), Vec::new())].into_iter().collect();
        reconcile_problems(&mut store, &checked, &observed);

        assert_eq!(store["p1"].status, FrontProblemStatus::Fixed);
        assert_eq!(store["p1"].places.len(), 1, "fixed problem keeps its places");
        assert_eq!(store["p2"].status, FrontProblemStatus::New);
        assert!(view_has_open_problem(&store, "v2"));
        assert!(!view_has_open_problem(&store, "v1"));
    }

    #[test]
    fn fixed_problem_reappearing_becomes_back_and_kept_stays_kept() {
        let mut store = BTreeMap::new();
        store.insert("p1".into(), mk_problem("p1", "v1", FrontProblemStatus::New));
        store.insert("p_kept".into(), mk_problem("p_kept", "v1", FrontProblemStatus::Kept));

        let checked: BTreeSet<String> = ["v1".to_string()].into_iter().collect();
        let empty_obs: BTreeMap<String, Vec<FrontProblem>> =
            [("v1".to_string(), Vec::new())].into_iter().collect();
        reconcile_problems(&mut store, &checked, &empty_obs);
        assert_eq!(store["p1"].status, FrontProblemStatus::Fixed);
        assert_eq!(store["p_kept"].status, FrontProblemStatus::Kept);

        let back_obs: BTreeMap<String, Vec<FrontProblem>> = [(
            "v1".to_string(),
            vec![
                mk_problem("p1", "v1", FrontProblemStatus::New),
                mk_problem("p_kept", "v1", FrontProblemStatus::New),
            ],
        )]
        .into_iter()
        .collect();
        reconcile_problems(&mut store, &checked, &back_obs);
        assert_eq!(store["p1"].status, FrontProblemStatus::Back);
        assert_eq!(store["p_kept"].status, FrontProblemStatus::Kept);
    }

    #[test]
    fn problem_file_is_none_without_real_source_metadata_and_normalized_when_present() {
        let rep = ProbeReport {
            problems: vec![
                ProbeProblem {
                    kind: "broken-image".into(),
                    severity: FrontSeverity::High,
                    key: "broken-image|/a.png".into(),
                    rects: vec![],
                    element: Some(ProbeElement {
                        selector: "img".into(),
                        text: "a".into(),
                    }),
                    say: FrontText {
                        pl: "Obraz".into(),
                        en: "Image".into(),
                    },
                    source: None,
                },
                ProbeProblem {
                    kind: "text-cut".into(),
                    severity: FrontSeverity::Medium,
                    key: "text-cut|div".into(),
                    rects: vec![],
                    element: None,
                    say: FrontText {
                        pl: "Tekst".into(),
                        en: "Text".into(),
                    },
                    source: Some(ElementSource {
                        file: "/tmp/copy/repo/apps/web/src/Card.tsx".into(),
                        line: Some(42),
                    }),
                },
            ],
            ..ProbeReport::default()
        };
        let findings = collect_view_findings(
            "v1",
            &rep,
            &PageNetStats::default(),
            &[],
            &[],
            Path::new("/repo"),
            Path::new("/tmp/copy/repo"),
            "apps/web",
        );
        let img = findings.iter().find(|p| p.kind == FrontKind::BrokenImage).unwrap();
        assert_eq!(img.file, None, "must NEVER guess file when metadata is absent");
        assert_eq!(img.line, None);

        let cut = findings.iter().find(|p| p.kind == FrontKind::TextCut).unwrap();
        assert_eq!(cut.file.as_deref(), Some("apps/web/src/Card.tsx"));
        assert_eq!(cut.line, Some(42));
    }

    #[test]
    fn filters_only_vite_symlink_node_modules_403_and_keeps_real_403_and_404() {
        let project_root = Path::new("/Volumes/agents/work/demo");
        let pnpm_font_url = "http://127.0.0.1:5173/@fs/Volumes/agents/work/demo/node_modules/.pnpm/@fontsource+inter@5.3.2/node_modules/@fontsource/inter/files/inter-latin-500-normal.woff2";
        let nested_nm_url = "http://localhost:5173/@fs/Volumes/agents/work/demo/apps/desktop/node_modules/.pnpm/pkg/a.woff2";
        let project_src_fs_url = "http://127.0.0.1:5173/@fs/Volumes/agents/work/demo/src/secret.json";
        let traversal_url = "http://127.0.0.1:5173/@fs/Volumes/agents/work/demo/node_modules/../../.env";
        let api_403_url = "http://127.0.0.1:5173/api/admin/settings";
        let project_404_url = "http://127.0.0.1:5173/data/missing.json";

        // False-positive Vite server.fs.strict 403 on symlinked node_modules -> filtered!
        assert!(is_vite_symlink_node_modules_403(pnpm_font_url, Some(403), project_root));
        assert!(is_vite_symlink_node_modules_403(nested_nm_url, Some(403), project_root));

        // Real 404 even on node_modules, real 403 on project files/API, traversal -> NOT filtered!
        assert!(!is_vite_symlink_node_modules_403(pnpm_font_url, Some(404), project_root));
        assert!(!is_vite_symlink_node_modules_403(project_src_fs_url, Some(403), project_root));
        assert!(!is_vite_symlink_node_modules_403(traversal_url, Some(403), project_root));
        assert!(!is_vite_symlink_node_modules_403(api_403_url, Some(403), project_root));
        assert!(!is_vite_symlink_node_modules_403(project_404_url, Some(404), project_root));

        // End-to-end through collect_view_probe: only real 403 & real 404 become RequestFailed problems!
        let net = PageNetStats {
            failed_requests: vec![
                crate::cdp::FailedRequest {
                    url: pnpm_font_url.into(),
                    method: "GET".into(),
                    status: Some(403),
                    error: None,
                    resource_type: Some("Font".into()),
                },
                crate::cdp::FailedRequest {
                    url: api_403_url.into(),
                    method: "GET".into(),
                    status: Some(403),
                    error: None,
                    resource_type: Some("Fetch".into()),
                },
                crate::cdp::FailedRequest {
                    url: project_404_url.into(),
                    method: "GET".into(),
                    status: Some(404),
                    error: None,
                    resource_type: Some("Fetch".into()),
                },
            ],
            ..PageNetStats::default()
        };
        let collected = collect_view_probe(
            "v1",
            &ProbeReport::default(),
            &net,
            &[],
            &[],
            project_root,
            Path::new("/tmp/copy"),
            "",
        );
        assert_eq!(collected.problems.len(), 2);
        assert!(collected.problems.iter().any(|p| p.title.en.contains("/api/admin/settings") && p.title.en.contains("403")));
        assert!(collected.problems.iter().any(|p| p.title.en.contains("/data/missing.json") && p.title.en.contains("404")));
        assert!(!collected.problems.iter().any(|p| p.title.en.contains("@fontsource")));
    }
}
