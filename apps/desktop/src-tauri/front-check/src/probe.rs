//! Injection hook for the page problem-finder JS bundle (`packages/front-check/dist/front-check.js`),
//! real source attribution via React/Vue/Svelte element metadata (never guessing `state.files[0]`),
//! and problem lifecycle reconciliation across runs (`new` -> `fixed` -> `back`, preserving `kept`
//! and preserving problems on unchanged views).

use crate::cdp::{CdpPage, JsRuntimeError, PageNetStats};
use crate::outside::{from_error, from_request};
use crate::types::{
    FrontKind, FrontProblem, FrontProblemPlace, FrontProblemStatus, FrontRect, FrontSeverity,
    FrontStep, FrontText,
};
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Default)]
pub struct ProbeConfig {
    /// Optional path to external `dist/front-check.js` bundle.
    pub bundle_path: Option<PathBuf>,
    /// Optional raw JS source overriding `bundle_path` and built-in stub.
    pub bundle_source: Option<String>,
}

impl ProbeConfig {
    pub fn resolve_js(&self, workspace_root: Option<&Path>) -> String {
        if let Some(ref src) = self.bundle_source {
            return src.clone();
        }
        if let Some(ref path) = self.bundle_path
            && let Ok(text) = std::fs::read_to_string(path)
        {
            return text;
        }
        if let Some(root) = workspace_root {
            let candidate = root.join("packages/front-check/dist/front-check.js");
            if let Ok(text) = std::fs::read_to_string(candidate) {
                return text;
            }
        }
        STUB_PROBE_JS.to_string()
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

/// Inject the problem-finder JS (if not yet present on the page), call
/// `globalThis.__frontCheck.check({ touch })`, and enrich elements with real React/Vue/Svelte
/// debug source metadata (leaving `source: null` when unavailable — never guessing).
pub async fn run_probe(
    page: &CdpPage,
    probe_js: &str,
    touch: bool,
) -> Result<(ProbeReport, u64), String> {
    let started = Instant::now();
    let wrapped = format!(
        "(() => {{\n\
  if (!globalThis.__frontCheck) {{ {probe_js}\n }}\n\
  const rep = globalThis.__frontCheck.check({{ touch: {touch} }});\n\
  if (rep && Array.isArray(rep.problems) && globalThis.__frontEngine) {{\n\
    for (const p of rep.problems) {{\n\
      if (!p.source && p.element && p.element.selector) {{\n\
        p.source = globalThis.__frontEngine.sourceOf(p.element.selector);\n\
      }}\n\
    }}\n\
  }}\n\
  return rep;\n\
}})()"
    );
    let val = page.eval_json(&wrapped, Duration::from_secs(5)).await?;
    let report: ProbeReport = serde_json::from_value(val)
        .map_err(|e| format!("Invalid Report from __frontCheck.check(): {e}"))?;
    let ms = started.elapsed().as_millis() as u64;
    Ok((report, ms))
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

/// Collect problems observed in a SINGLE view (DOM probe + `outside::from_error` + `outside::from_request`).
/// File/line are set ONLY when real component metadata is known (never guessed from `state.files`).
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
    let mut by_id = BTreeMap::<String, FrontProblem>::new();
    let step_opt = (steps.len() > 1).then(|| steps.to_vec());

    for p in &report.problems {
        let Some(kind) = FrontKind::from_str_opt(&p.kind) else {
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

    by_id.into_values().collect()
}

/// Reconcile newly observed problems for `checked_views` against the project's persisted
/// `problems` store:
/// - Problems in UNCHECKED views are untouched (never falsely cleared!).
/// - For each checked view `v`:
///   - Any existing problem NOT observed in `v` loses `v` from its `places`.
///   - If a problem loses its last active place:
///     - `Kept` stays `Kept` (preserving its places).
///     - Any open status (`New`, `Fixing`, `Checking`, `Back`) becomes `Fixed`, keeping the
///       places it had before disappearing (matching `front.ts` contract!).
///   - Any problem observed in `v`:
///     - If previously `Fixed` -> transitions to `Back` (replacing old fixed places with active places).
///     - If previously `Kept` -> stays `Kept` (updating `places`).
///     - Otherwise merges `v` into `places`.
/// Returns the IDs of all problems whose record was created or updated.
pub fn reconcile_problems(
    store: &mut BTreeMap<String, FrontProblem>,
    checked_views: &BTreeSet<String>,
    observed_per_view: &BTreeMap<String, Vec<FrontProblem>>,
) -> Vec<String> {
    let mut touched = BTreeSet::<String>::new();

    // Index all observed findings by problem id -> list of places from this run.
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

    // 1. Update existing problems for checked views that no longer exhibit them.
    for (id, existing) in store.iter_mut() {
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
            // Lost all active places!
            if existing.status != FrontProblemStatus::Kept
                && existing.status != FrontProblemStatus::Fixed
            {
                // Keep the places it had (per front.ts: "A fixed one keeps the places it had").
                existing.status = FrontProblemStatus::Fixed;
                touched.insert(id.clone());
            }
        } else if remaining.len() != existing.places.len() {
            existing.places = remaining;
            touched.insert(id.clone());
        }
    }

    // 2. Insert or merge newly observed problems.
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

/// Built-in lightweight stub matching `packages/front-check`'s `globalThis.__frontCheck.check(options)` API.
pub const STUB_PROBE_JS: &str = r#"globalThis.__frontCheck = {
  check(options = {}) {
    const t0 = performance.now();
    const skip = new Set(options.skip || []);
    const problems = [];
    const doc = document.documentElement;
    const body = document.body;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pw = Math.max(doc.scrollWidth, body ? body.scrollWidth : 0);
    const ph = Math.max(doc.scrollHeight, body ? body.scrollHeight : 0);

    const rectOf = (el) => {
      const r = el.getBoundingClientRect();
      return {
        x: Math.round(r.left + window.scrollX),
        y: Math.round(r.top + window.scrollY),
        width: Math.round(r.width),
        height: Math.round(r.height),
      };
    };

    const selOf = (el) => {
      if (!el) return "";
      if (el.id) return `#${el.id}`;
      const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join(".") : "";
      return cls ? `${el.tagName.toLowerCase()}.${cls}` : el.tagName.toLowerCase();
    };

    const srcOf = (el) => (el && globalThis.__frontEngine ? globalThis.__frontEngine.sourceFromElement(el) : null);

    if (!skip.has("page-wide") && pw > vw + 2) {
      let culprit = null;
      for (const el of document.querySelectorAll("body *")) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.right > vw + 4) { culprit = el; break; }
      }
      problems.push({
        kind: "page-wide",
        severity: "high",
        key: `page-wide|${culprit ? selOf(culprit) : "document"}`,
        rects: culprit ? [rectOf(culprit)] : [{ x: 0, y: 0, width: pw, height: vh }],
        element: culprit ? { selector: selOf(culprit), text: (culprit.innerText || "").trim().slice(0, 40) } : null,
        source: srcOf(culprit),
        numbers: { pageWidth: pw, viewportWidth: vw },
        say: {
          pl: `Strona jest szersza niż okno (${pw} px zamiast ${vw} px).`,
          en: `The page is wider than the window (${pw} px instead of ${vw} px).`,
        },
      });
    }

    if (!skip.has("broken-image")) {
      for (const img of document.images) {
        const st = getComputedStyle(img);
        if (st.display === "none" || st.visibility === "hidden") continue;
        if (img.complete && img.naturalWidth === 0) {
          const src = img.getAttribute("src") || "";
          problems.push({
            kind: "broken-image",
            severity: "high",
            key: `broken-image|${src}`,
            rects: [rectOf(img)],
            element: { selector: selOf(img), text: img.alt || src },
            source: srcOf(img),
            numbers: { file: src },
            say: {
              pl: `Obraz się nie wczytał (${src}).`,
              en: `Image did not load (${src}).`,
            },
          });
        }
      }
    }

    if (!skip.has("text-cut")) {
      let cutCount = 0;
      for (const el of document.querySelectorAll("h1,h2,h3,p,button,a,span,div")) {
        if (cutCount >= 5) break;
        if (el.children.length > 0) continue;
        if (el.classList && el.classList.contains("sr-only")) continue;
        if (el.closest("details:not([open])") && !el.closest("summary")) continue;
        const txt = (el.textContent || "").trim();
        if (txt.length < 6) continue;
        const st = getComputedStyle(el);
        if (st.display === "none" || st.visibility === "hidden" || el.clientWidth <= 2 || el.clientHeight <= 2) continue;
        if ((st.overflowX === "hidden" || st.overflow === "hidden") && st.textOverflow !== "ellipsis") {
          if (el.scrollWidth > el.clientWidth + 6 && el.clientWidth > 0) {
            cutCount++;
            problems.push({
              kind: "text-cut",
              severity: "medium",
              key: `text-cut|${selOf(el)}|${txt.slice(0, 20)}`,
              rects: [rectOf(el)],
              element: { selector: selOf(el), text: txt.slice(0, 40) },
              source: srcOf(el),
              numbers: { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth },
              say: {
                pl: `Tekst jest ucięty w elemencie ${selOf(el)}.`,
                en: `Text is clipped inside ${selOf(el)}.`,
              },
            });
          }
        }
      }
    }

    if (!skip.has("blank")) {
      const text = (body?.innerText || "").trim();
      const media = document.querySelector("img, svg, canvas, video, iframe");
      if (!text && !media) {
        problems.push({
          kind: "blank",
          severity: "high",
          key: "blank|page",
          rects: [{ x: 0, y: 0, width: vw, height: vh }],
          element: null,
          source: null,
          numbers: {},
          say: { pl: "Ekran jest pusty.", en: "The screen is empty." },
        });
      }
    }

    return {
      problems,
      review: [],
      ms: Math.round(performance.now() - t0),
      view: { width: vw, height: vh, pageWidth: pw, pageHeight: ph },
    };
  },
};"#;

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
    fn unchanged_view_preserves_problems_and_lifecycle_transitions_fixed_back_kept() {
        let mut store = BTreeMap::new();
        store.insert("p1".into(), mk_problem("p1", "v1", FrontProblemStatus::New));
        store.insert("p2".into(), mk_problem("p2", "v2", FrontProblemStatus::New));
        store.insert("p3".into(), mk_problem("p3", "v1", FrontProblemStatus::Kept));

        // Check ONLY v1 with 0 findings:
        // - p1 (only in v1) becomes Fixed (keeping its place v1)
        // - p2 (in unchecked v2) stays New & open!
        // - p3 (Kept in v1) stays Kept!
        let checked: BTreeSet<String> = ["v1".to_string()].into_iter().collect();
        let observed: BTreeMap<String, Vec<FrontProblem>> =
            [("v1".to_string(), Vec::new())].into_iter().collect();
        reconcile_problems(&mut store, &checked, &observed);

        assert_eq!(store["p1"].status, FrontProblemStatus::Fixed);
        assert_eq!(store["p1"].places.len(), 1, "fixed problem keeps its places");
        assert_eq!(store["p2"].status, FrontProblemStatus::New);
        assert!(view_has_open_problem(&store, "v2"));
        assert!(!view_has_open_problem(&store, "v1")); // wait: p3 is Kept, still open!
    }

    #[test]
    fn fixed_problem_reappearing_becomes_back_and_kept_stays_kept() {
        let mut store = BTreeMap::new();
        store.insert("p1".into(), mk_problem("p1", "v1", FrontProblemStatus::New));
        store.insert("p_kept".into(), mk_problem("p_kept", "v1", FrontProblemStatus::Kept));

        let checked: BTreeSet<String> = ["v1".to_string()].into_iter().collect();
        // Run 1: p1 disappears -> Fixed; p_kept stays Kept.
        let empty_obs: BTreeMap<String, Vec<FrontProblem>> =
            [("v1".to_string(), Vec::new())].into_iter().collect();
        reconcile_problems(&mut store, &checked, &empty_obs);
        assert_eq!(store["p1"].status, FrontProblemStatus::Fixed);
        assert_eq!(store["p_kept"].status, FrontProblemStatus::Kept);

        // Run 2: p1 comes back -> Back! p_kept comes back -> stays Kept!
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
}
