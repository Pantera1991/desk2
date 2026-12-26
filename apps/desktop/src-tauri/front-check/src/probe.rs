//! Injection hook for the page problem-finder JS bundle (built by `packages/front-check`
//! in the sibling `front-problemy` session, exposing `globalThis.__frontCheck.check(options)`
//! and returning `Report` matching `packages/front-check/src/types.ts`).
//!
//! Uses a short self-contained stub until the real bundle path is supplied.

use crate::cdp::{CdpPage, PageNetStats};
use crate::types::{
    FrontProblem, FrontProblemPlace, FrontProblemStatus, FrontRect, FrontSeverity, FrontStep,
};
use serde::Deserialize;
use std::collections::BTreeMap;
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
    /// Load external bundle JS if configured (or if found at `packages/front-check/dist/front-check.js`),
    /// otherwise return the built-in stub JS.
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
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeReport {
    #[serde(default)]
    pub problems: Vec<ProbeProblem>,
    #[serde(default)]
    pub review: Vec<ProbeProblem>,
    #[serde(default)]
    pub ms: f64,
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
    pub say: ProbeSay,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeElement {
    pub selector: String,
    pub text: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct ProbeSay {
    #[serde(default)]
    pub pl: String,
    #[serde(default)]
    pub en: String,
}

/// Inject the problem-finder JS (if not yet present on the page) and call
/// `globalThis.__frontCheck.check({ touch })` to obtain a `ProbeReport`.
pub async fn run_probe(
    page: &CdpPage,
    probe_js: &str,
    touch: bool,
) -> Result<(ProbeReport, u64), String> {
    let started = Instant::now();
    let wrapped = format!(
        "(() => {{ if (!globalThis.__frontCheck) {{ {probe_js}\n }} return globalThis.__frontCheck.check({{ touch: {touch} }}); }})()"
    );
    let val = page.eval_json(&wrapped, Duration::from_secs(5)).await?;
    let report: ProbeReport = serde_json::from_value(val)
        .map_err(|e| format!("Invalid Report from __frontCheck.check(): {e}"))?;
    let ms = started.elapsed().as_millis() as u64;
    Ok((report, ms))
}

/// Merge findings from one view (DOM probe + JS runtime errors + failed network requests)
/// into the deduplicated problem map (same `key` across views => one `FrontProblem`).
pub fn merge_view_problems(
    out: &mut BTreeMap<String, FrontProblem>,
    view_id: &str,
    report: &ProbeReport,
    net: &PageNetStats,
    page_js_errors: &[String],
    steps: &[FrontStep],
    state_files: &[String],
) {
    let primary_file = state_files.first().cloned();

    for p in &report.problems {
        let id = format!("{}:{}", p.kind, p.key);
        let title = if !p.say.pl.is_empty() {
            p.say.pl.clone()
        } else if !p.say.en.is_empty() {
            p.say.en.clone()
        } else {
            p.kind.clone()
        };
        let why = p
            .element
            .as_ref()
            .map(|e| {
                if e.text.is_empty() {
                    e.selector.clone()
                } else {
                    format!("{} ({})", e.text, e.selector)
                }
            })
            .unwrap_or_else(|| p.kind.clone());

        upsert_problem(
            out,
            id,
            p.kind.clone(),
            p.severity,
            title,
            why,
            view_id,
            p.rects.clone(),
            primary_file.clone(),
            steps,
        );
    }

    for err in page_js_errors.iter().chain(net.js_errors.iter()) {
        let short = err.lines().next().unwrap_or(err).trim();
        if short.is_empty() {
            continue;
        }
        let id = format!("js-error:{short}");
        upsert_problem(
            out,
            id,
            "js-error".into(),
            FrontSeverity::High,
            format!("Błąd JavaScript: {short}"),
            short.to_string(),
            view_id,
            Vec::new(),
            primary_file.clone(),
            steps,
        );
    }

    for req in &net.failed_requests {
        let id = format!("request-failed:{req}");
        upsert_problem(
            out,
            id,
            "request-failed".into(),
            FrontSeverity::Medium,
            format!("Nieudane żądanie sieciowe: {req}"),
            req.clone(),
            view_id,
            Vec::new(),
            primary_file.clone(),
            steps,
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn upsert_problem(
    out: &mut BTreeMap<String, FrontProblem>,
    id: String,
    kind: String,
    severity: FrontSeverity,
    title: String,
    why: String,
    view_id: &str,
    rects: Vec<FrontRect>,
    file: Option<String>,
    steps: &[FrontStep],
) {
    let entry = out.entry(id.clone()).or_insert_with(|| FrontProblem {
        id,
        kind,
        severity,
        title,
        why,
        places: Vec::new(),
        file,
        line: None,
        steps: (!steps.is_empty()).then(|| steps.to_vec()),
        status: FrontProblemStatus::New,
    });
    if !entry.places.iter().any(|pl| pl.view == view_id) {
        entry.places.push(FrontProblemPlace {
            view: view_id.to_string(),
            rects,
        });
    }
}

/// Built-in lightweight stub matching `packages/front-check`'s `globalThis.__frontCheck.check(options)` API.
/// Replaced automatically when `packages/front-check/dist/front-check.js` is provided.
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

    // 1. Horizontal overflow (page-wide)
    if (!skip.has("page-wide") && pw > vw + 2) {
      let culprit = null;
      for (const el of document.querySelectorAll("body *")) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.right > vw + 4) { culprit = el; break; }
      }
      problems.push({
        kind: "page-wide",
        severity: "high",
        key: culprit ? selOf(culprit) : "document",
        rects: culprit ? [rectOf(culprit)] : [{ x: 0, y: 0, width: pw, height: vh }],
        element: culprit ? { selector: selOf(culprit), text: (culprit.innerText || "").trim().slice(0, 40) } : null,
        numbers: { pageWidth: pw, viewportWidth: vw },
        say: {
          pl: `Strona wystaje poziomo poza ekran (${pw} px zamiast ${vw} px)`,
          en: `Page overflows horizontally (${pw} px vs ${vw} px viewport)`,
        },
      });
    }

    // 2. Broken images
    if (!skip.has("broken-image")) {
      for (const img of document.images) {
        const st = getComputedStyle(img);
        if (st.display === "none" || st.visibility === "hidden") continue;
        if (img.complete && img.naturalWidth === 0) {
          const src = img.getAttribute("src") || "(brak src)";
          problems.push({
            kind: "broken-image",
            severity: "high",
            key: src,
            rects: [rectOf(img)],
            element: { selector: selOf(img), text: img.alt || src },
            numbers: {},
            say: {
              pl: `Uszkodzony obrazek: ${src}`,
              en: `Broken image: ${src}`,
            },
          });
        }
      }
    }

    // 3. Text clipped inside overflow:hidden containers (without text-overflow: ellipsis)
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
              key: `${selOf(el)}:${txt.slice(0, 20)}`,
              rects: [rectOf(el)],
              element: { selector: selOf(el), text: txt.slice(0, 40) },
              numbers: { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth },
              say: {
                pl: `Ucięty tekst w elemencie ${selOf(el)}`,
                en: `Text clipped in ${selOf(el)}`,
              },
            });
          }
        }
      }
    }

    // 4. Blank screen
    if (!skip.has("blank")) {
      const text = (body?.innerText || "").trim();
      const media = document.querySelector("img, svg, canvas, video, iframe");
      if (!text && !media) {
        problems.push({
          kind: "blank",
          severity: "high",
          key: "blank-page",
          rects: [{ x: 0, y: 0, width: vw, height: vh }],
          element: null,
          numbers: {},
          say: { pl: "Pusty ekran bez treści", en: "Blank screen with no visible content" },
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
