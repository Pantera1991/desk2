//! File attribution for each state:
//! 1. Direct CDP coverage (`Profiler.takePreciseCoverage` + `CSS.takeCoverageDelta` + Vite dev CSS IDs)
//!    — gives exact executed source files in Vite dev mode with zero source-map parsing!
//! 2. Source-map resolution fallback (for bundled builds like Next.js or production bundles)
//!    — reads inline or local `.map` JSON `"sources"` (and caches parsed maps per URL).
//! Tracks timing for both strategies so benchmarks can compare their cost directly.

use crate::cdp::CdpPage;
use base64::Engine as _;
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap};
use std::path::Path;
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

#[derive(Debug, Default, Clone)]
pub struct CoverageBench {
    pub cdp_coverage_ms: u64,
    pub sourcemap_ms: u64,
    pub cdp_samples: usize,
    pub sourcemap_samples: usize,
}

pub struct CoverageCollector {
    project_root: String,
    copy_root: String,
    front_dir: String,
    port: u16,
    sourcemap_cache: HashMap<String, Vec<String>>,
    pub bench: CoverageBench,
}

impl CoverageCollector {
    pub fn new(project_root: &Path, copy_root: &Path, front_dir: &str, port: u16) -> Self {
        Self {
            project_root: project_root.to_string_lossy().replace('\\', "/"),
            copy_root: copy_root.to_string_lossy().replace('\\', "/"),
            front_dir: front_dir.trim_matches('/').to_string(),
            port,
            sourcemap_cache: HashMap::new(),
            bench: CoverageBench::default(),
        }
    }

    pub async fn enable(&self, page: &CdpPage) {
        let _ = page.call("Debugger.enable", json!({}), Duration::from_secs(3)).await;
        let _ = page.call("Profiler.enable", json!({}), Duration::from_secs(3)).await;
        let _ = page
            .call(
                "Profiler.startPreciseCoverage",
                json!({ "callCount": false, "detailed": false }),
                Duration::from_secs(3),
            )
            .await;
        let _ = page.call("CSS.enable", json!({}), Duration::from_secs(3)).await;
        let _ = page
            .call("CSS.startRuleUsageTracking", json!({}), Duration::from_secs(3))
            .await;
    }

    /// Collect all project files executed/styled during the current state transition.
    pub async fn collect_state_files(
        &mut self,
        page: &CdpPage,
        vite_css_ids: &[String],
    ) -> Vec<String> {
        let mut files = BTreeSet::new();
        let t_cdp = Instant::now();

        // 1. CDP JS Precise Coverage (only scripts with executed functions count!).
        let mut bundle_candidates: Vec<(String, Option<String>)> = Vec::new();
        if let Ok(cov) = page
            .call("Profiler.takePreciseCoverage", json!({}), Duration::from_secs(4))
            .await
            && let Some(arr) = cov.get("result").and_then(Value::as_array)
        {
            let scripts_guard = page.scripts.lock().await;
            for entry in arr {
                let executed = entry
                    .get("functions")
                    .and_then(Value::as_array)
                    .is_some_and(|fns| {
                        fns.iter().any(|f| {
                            f.get("ranges")
                                .and_then(Value::as_array)
                                .is_some_and(|rs| {
                                    rs.iter()
                                        .any(|r| r.get("count").and_then(Value::as_u64).unwrap_or(0) > 0)
                                })
                        })
                    });
                if !executed {
                    continue;
                }
                let url = entry.get("url").and_then(Value::as_str).unwrap_or("");
                let script_id = entry.get("scriptId").and_then(Value::as_str).unwrap_or("");
                let sm_url = scripts_guard
                    .get(script_id)
                    .and_then(|s| s.source_map_url.clone());
                if let Some(rel) = self.normalize_url_to_project_file(url) {
                    files.insert(rel);
                } else if is_bundled_chunk(url) {
                    // Use explicit sourceMapURL if reported by Debugger.scriptParsed,
                    // otherwise probe `<chunk_url>.map` on the local dev server.
                    let candidate_sm = sm_url.or_else(|| Some(format!("{url}.map")));
                    bundle_candidates.push((url.to_string(), candidate_sm));
                }
            }
        }

        // 2. CDP CSS Rule Usage Tracking.
        if let Ok(css_cov) = page
            .call("CSS.takeCoverageDelta", json!({}), Duration::from_secs(3))
            .await
            && let Some(arr) = css_cov.get("coverage").and_then(Value::as_array)
        {
            let styles_guard = page.stylesheets.lock().await;
            for item in arr {
                if !item.get("used").and_then(Value::as_bool).unwrap_or(false) {
                    continue;
                }
                if let Some(sid) = item.get("styleSheetId").and_then(Value::as_str)
                    && let Some(url) = styles_guard.get(sid)
                    && let Some(rel) = self.normalize_url_to_project_file(url)
                {
                    files.insert(rel);
                }
            }
        }

        // 3. Vite inline `<style data-vite-dev-id="/abs/path/to/file.css">`.
        for raw in vite_css_ids {
            if let Some(rel) = self.normalize_fs_path_to_project_file(raw) {
                files.insert(rel);
            }
        }

        self.bench.cdp_coverage_ms += t_cdp.elapsed().as_millis() as u64;
        self.bench.cdp_samples += 1;

        // 4. Source-map fallback for bundled JS chunks (e.g., Next.js `/_next/static/chunks/...`).
        if !bundle_candidates.is_empty() {
            let t_sm = Instant::now();
            for (script_url, sm_opt) in bundle_candidates {
                if let Some(sm_url) = sm_opt {
                    let mapped = self.resolve_sourcemap_sources(&script_url, &sm_url).await;
                    for rel in mapped {
                        files.insert(rel);
                    }
                }
            }
            self.bench.sourcemap_ms += t_sm.elapsed().as_millis() as u64;
            self.bench.sourcemap_samples += 1;
        }

        // 5. Loaded local assets (images, fonts, JSON, media, CSS) via CDP Network (Item 12).
        for asset_url in page.take_loaded_assets().await {
            if let Some(rel) = self.normalize_url_to_project_file(&asset_url) {
                files.insert(rel);
            }
        }

        // 6. Static SSR route attribution for file-system routers (e.g. Next.js Server Components
        //    whose code runs only on Node and never ships JS to the browser).
        if let Ok(href_val) = page.eval_json("location.pathname", Duration::from_secs(1)).await
            && let Some(pathname) = href_val.as_str()
        {
            for rel in self.static_ssr_route_files(pathname) {
                files.insert(rel);
            }
        }

        files.into_iter().collect()
    }

    fn static_ssr_route_files(&self, pathname: &str) -> Vec<String> {
        let mut out = Vec::new();
        let front_abs = if self.front_dir.is_empty() {
            Path::new(&self.project_root).to_path_buf()
        } else {
            Path::new(&self.project_root).join(&self.front_dir)
        };
        let trimmed = pathname.trim_matches('/');
        if trimmed.is_empty() {
            if front_abs.join("index.html").is_file() {
                out.push(self.prefix_front_dir("index.html"));
            }
        } else if trimmed.ends_with(".html") {
            if front_abs.join(trimmed).is_file() {
                out.push(self.prefix_front_dir(trimmed));
            }
        } else {
            let html_direct = format!("{trimmed}.html");
            let html_index = format!("{trimmed}/index.html");
            if front_abs.join(&html_direct).is_file() {
                out.push(self.prefix_front_dir(&html_direct));
            } else if front_abs.join(&html_index).is_file() {
                out.push(self.prefix_front_dir(&html_index));
            }
        }
        for app_prefix in ["app", "src/app"] {
            let route_dir = if trimmed.is_empty() {
                front_abs.join(app_prefix)
            } else {
                front_abs.join(app_prefix).join(trimmed)
            };
            for ext in ["tsx", "jsx", "ts", "js"] {
                let page_file = route_dir.join(format!("page.{ext}"));
                if page_file.is_file() {
                    let rel = if trimmed.is_empty() {
                        format!("{app_prefix}/page.{ext}")
                    } else {
                        format!("{app_prefix}/{trimmed}/page.{ext}")
                    };
                    out.push(self.prefix_front_dir(&rel));
                }
                let layout_file = front_abs.join(app_prefix).join(format!("layout.{ext}"));
                if layout_file.is_file() {
                    out.push(self.prefix_front_dir(&format!("{app_prefix}/layout.{ext}")));
                }
            }
            let globals = front_abs.join(app_prefix).join("globals.css");
            if globals.is_file() {
                out.push(self.prefix_front_dir(&format!("{app_prefix}/globals.css")));
            }
        }
        out
    }

    /// Map a dev-server URL like `http://127.0.0.1:5173/src/App.tsx?t=123` to project-relative path.
    pub fn normalize_url_to_project_file(&self, raw_url: &str) -> Option<String> {
        if raw_url.is_empty()
            || raw_url.starts_with("chrome-extension:")
            || raw_url.starts_with("data:")
        {
            return None;
        }
        let parsed = url::Url::parse(raw_url).ok()?;
        if !matches!(parsed.host_str(), Some("127.0.0.1") | Some("localhost")) {
            return None;
        }
        let path = parsed.path();
        if path.contains("node_modules")
            || path.starts_with("/@vite/")
            || path.starts_with("/@react-refresh")
            || path.starts_with("/@id/")
            || path.starts_with("/_next/")
        {
            return None;
        }
        if let Some(fs_path) = path.strip_prefix("/@fs/") {
            let abs = format!("/{fs_path}");
            return self.normalize_fs_path_to_project_file(&abs);
        }
        let trimmed = path.trim_start_matches('/');
        if trimmed.is_empty() {
            return Some(self.prefix_front_dir("index.html"));
        }
        // Only count real source and asset extensions (Item 12: images, fonts, JSON too!).
        let ext = Path::new(trimmed)
            .extension()
            .and_then(|e| e.to_str())?
            .to_ascii_lowercase();
        if !matches!(
            ext.as_str(),
            "ts" | "tsx"
                | "js"
                | "jsx"
                | "mjs"
                | "vue"
                | "svelte"
                | "css"
                | "scss"
                | "html"
                | "png"
                | "jpg"
                | "jpeg"
                | "webp"
                | "svg"
                | "gif"
                | "ico"
                | "avif"
                | "woff"
                | "woff2"
                | "ttf"
                | "otf"
                | "eot"
                | "json"
        ) {
            return None;
        }
        // Resolve Vite/Next `public/<rel>` assets to their real path on disk when present.
        let front_abs = if self.front_dir.is_empty() {
            Path::new(&self.project_root).to_path_buf()
        } else {
            Path::new(&self.project_root).join(&self.front_dir)
        };
        if !front_abs.join(trimmed).is_file() && front_abs.join("public").join(trimmed).is_file() {
            return Some(self.prefix_front_dir(&format!("public/{trimmed}")));
        }
        Some(self.prefix_front_dir(trimmed))
    }

    pub fn normalize_fs_path_to_project_file(&self, raw_path: &str) -> Option<String> {
        let clean = raw_path.split('?').next().unwrap_or(raw_path).replace('\\', "/");
        if clean.contains("node_modules") {
            return None;
        }
        for base in [&self.copy_root, &self.project_root] {
            if let Some(rest) = clean.strip_prefix(base.as_str()) {
                let rel = rest.trim_start_matches('/');
                if !rel.is_empty() {
                    return Some(rel.to_string());
                }
            }
        }
        None
    }

    fn prefix_front_dir(&self, rel: &str) -> String {
        if self.front_dir.is_empty() || rel.starts_with(&format!("{}/", self.front_dir)) {
            rel.to_string()
        } else {
            format!("{}/{rel}", self.front_dir)
        }
    }

    async fn resolve_sourcemap_sources(&mut self, script_url: &str, sm_url: &str) -> Vec<String> {
        let cache_key = format!("{script_url}|{sm_url}");
        if let Some(cached) = self.sourcemap_cache.get(&cache_key) {
            return cached.clone();
        }
        let json_opt = if let Some(b64) = sm_url
            .strip_prefix("data:application/json;charset=utf-8;base64,")
            .or_else(|| sm_url.strip_prefix("data:application/json;base64,"))
        {
            base64::engine::general_purpose::STANDARD
                .decode(b64)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        } else if let Ok(base) = url::Url::parse(script_url)
            && let Ok(resolved) = base.join(sm_url)
            && matches!(resolved.host_str(), Some("127.0.0.1") | Some("localhost"))
            && resolved.port_or_known_default() == Some(self.port)
        {
            fetch_local_json(self.port, resolved.path()).await
        } else {
            None
        };

        let mut out = Vec::new();
        if let Some(val) = json_opt
            && let Some(sources) = val.get("sources").and_then(Value::as_array)
        {
            for src in sources.iter().filter_map(Value::as_str) {
                if let Some(rel) = self.normalize_sourcemap_entry(src) {
                    out.push(rel);
                }
            }
        }
        out.sort();
        out.dedup();
        self.sourcemap_cache.insert(cache_key, out.clone());
        out
    }

    fn normalize_sourcemap_entry(&self, src: &str) -> Option<String> {
        let s = src
            .trim_start_matches("webpack://_N_E/")
            .trim_start_matches("webpack:///")
            .trim_start_matches("file://")
            .trim_start_matches("./");
        if s.is_empty()
            || s.contains("node_modules")
            || s.starts_with("webpack/")
            || s.starts_with("next/")
            || s.starts_with("<anonymous>")
            || s.starts_with("internal/")
        {
            return None;
        }
        if let Some(rel) = self.normalize_fs_path_to_project_file(s) {
            return Some(rel);
        }
        // Strip leading `../` relative segments from source map entries.
        let clean = s.trim_start_matches("../").trim_start_matches("./");
        let ext = Path::new(clean).extension().and_then(|e| e.to_str())?;
        if matches!(
            ext,
            "ts" | "tsx" | "js" | "jsx" | "vue" | "svelte" | "css" | "scss"
        ) {
            Some(self.prefix_front_dir(clean))
        } else {
            None
        }
    }
}

fn is_bundled_chunk(url: &str) -> bool {
    url.contains("/_next/static/chunks/") || url.contains("/assets/index-") || url.ends_with(".bundle.js")
}

async fn fetch_local_json(port: u16, path: &str) -> Option<Value> {
    let mut stream = tokio::time::timeout(
        Duration::from_millis(600),
        TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port)),
    )
    .await
    .ok()?
    .ok()?;
    let req = format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    stream.write_all(req.as_bytes()).await.ok()?;
    let mut raw = Vec::new();
    let mut buf = [0u8; 8192];
    let deadline = Instant::now() + Duration::from_millis(1200);
    while Instant::now() < deadline {
        match tokio::time::timeout(Duration::from_millis(300), stream.read(&mut buf)).await {
            Ok(Ok(0)) => break,
            Ok(Ok(n)) => {
                raw.extend_from_slice(&buf[..n]);
                if let Some(split) = raw.windows(4).position(|w| w == b"\r\n\r\n")
                    && let Ok(val) = serde_json::from_slice::<Value>(&raw[split + 4..])
                {
                    return Some(val);
                }
            }
            _ => break,
        }
    }
    let split = raw.windows(4).position(|w| w == b"\r\n\r\n")?;
    serde_json::from_slice(&raw[split + 4..]).ok()
}

/// Returns `true` if a changed file is a binary/visual asset or JSON data file whose
/// replacement under the same URL won't show up in `DOMSnapshot` text/style diffs (Item 12).
pub fn is_binary_or_data_asset(rel: &str) -> bool {
    let ext = Path::new(rel)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        ext.as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "webp"
            | "svg"
            | "gif"
            | "ico"
            | "avif"
            | "woff"
            | "woff2"
            | "ttf"
            | "otf"
            | "eot"
            | "json"
    )
}

/// Returns `true` if a changed file is a shared/global style, config, or entrypoint
/// whose modification can affect every state of the frontend.
pub fn is_shared_affecting_file(rel: &str, front_dir: &str) -> bool {
    let local = if !front_dir.is_empty() {
        rel.strip_prefix(&format!("{front_dir}/")).unwrap_or(rel)
    } else {
        rel
    };
    let lower = local.to_ascii_lowercase();
    let name = Path::new(&lower)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("");

    if matches!(
        name,
        "package.json"
            | "index.html"
            | "index.css"
            | "globals.css"
            | "global.css"
            | "app.css"
            | "style.css"
            | "styles.css"
            | "tokens.css"
            | "theme.css"
            | "main.tsx"
            | "main.ts"
            | "main.js"
            | "app.tsx"
            | "app.jsx"
            | "app.vue"
            | "layout.tsx"
            | "layout.jsx"
            | "layout.js"
    ) {
        return true;
    }
    if name.starts_with("vite.config.")
        || name.starts_with("next.config.")
        || name.starts_with("tailwind.config.")
        || name.starts_with("postcss.config.")
        || name.starts_with("tsconfig")
    {
        return true;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_vite_and_sourcemap_paths() {
        let cov = CoverageCollector::new(
            Path::new("/repo"),
            Path::new("/tmp/copy/repo"),
            "apps/web",
            5173,
        );
        assert_eq!(
            cov.normalize_url_to_project_file("http://127.0.0.1:5173/src/pages/Cart.tsx?t=999")
                .as_deref(),
            Some("apps/web/src/pages/Cart.tsx")
        );
        assert_eq!(
            cov.normalize_url_to_project_file("http://127.0.0.1:5173/node_modules/react/index.js"),
            None
        );
        assert_eq!(
            cov.normalize_fs_path_to_project_file("/tmp/copy/repo/apps/web/src/index.css?direct")
                .as_deref(),
            Some("apps/web/src/index.css")
        );
        assert_eq!(
            cov.normalize_sourcemap_entry("webpack://_N_E/./app/pricing/page.tsx")
                .as_deref(),
            Some("apps/web/app/pricing/page.tsx")
        );
    }

    #[test]
    fn identifies_shared_styles_and_configs() {
        assert!(is_shared_affecting_file("apps/web/src/index.css", "apps/web"));
        assert!(is_shared_affecting_file("apps/web/vite.config.ts", "apps/web"));
        assert!(is_shared_affecting_file("styles.css", ""));
        assert!(!is_shared_affecting_file("apps/web/src/components/CartItem.tsx", "apps/web"));
    }
}
