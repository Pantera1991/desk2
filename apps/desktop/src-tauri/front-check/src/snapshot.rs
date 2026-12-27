//! Deterministic hashing for layout fingerprints, rich CDP `DOMSnapshot` layout+style+paintOrder
//! comparisons (Item 13), and full-page WebP + thumbnail screenshots with retention cleanup (Item 14).

use crate::cdp::CdpPage;
use crate::types::FrontShot;
use base64::Engine as _;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::Path;
use std::time::{Duration, Instant};

/// Sensible maximum full-page screenshot height (CSS px) to prevent OOM on infinite scroll pages.
pub const MAX_SHOT_HEIGHT: u32 = 6000;
/// Thumbnail target width (CSS px) for Desk's wall grid.
pub const THUMB_WIDTH: u32 = 320;

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

/// Hash a structural skeleton + normalized route key into a short 16-hex state fingerprint.
pub fn state_fingerprint(route_key: &str, skeleton: &str) -> String {
    let full = sha256_hex(format!("{route_key}\n{skeleton}").as_bytes());
    full[..16].to_string()
}

/// Computed styles tracked in `DOMSnapshot` (Item 13): covers layout, typography, borders,
/// radii, shadows, background images, transforms, stacking order, and SVG fill/stroke.
pub const SNAPSHOT_COMPUTED_STYLES: &[&str] = &[
    "display",
    "visibility",
    "opacity",
    "color",
    "background-color",
    "background-image",
    "font-family",
    "font-size",
    "font-weight",
    "letter-spacing",
    "line-height",
    "position",
    "overflow",
    "z-index",
    "transform",
    "box-shadow",
    "border-top-width",
    "border-right-width",
    "border-bottom-width",
    "border-left-width",
    "border-top-color",
    "border-right-color",
    "border-bottom-color",
    "border-left-color",
    "border-top-style",
    "border-right-style",
    "border-bottom-style",
    "border-left-style",
    "border-top-left-radius",
    "border-top-right-radius",
    "border-bottom-right-radius",
    "border-bottom-left-radius",
    "fill",
    "stroke",
];

/// Capture a deterministic `DOMSnapshot` hash covering layout boxes, rich computed styles,
/// paint order, and DOM structure.
pub async fn capture_dom_snapshot_hash(
    page: &CdpPage,
    server_port: u16,
) -> Result<(String, u64), String> {
    let started = Instant::now();
    let snap = page
        .call(
            "DOMSnapshot.captureSnapshot",
            json!({
                "computedStyles": SNAPSHOT_COMPUTED_STYLES,
                "includeDOMRects": true,
                "includePaintOrder": true
            }),
            Duration::from_secs(6),
        )
        .await?;

    let canonical = canonicalize_dom_snapshot(&snap, server_port);
    let hash = sha256_hex(canonical.as_bytes());
    let ms = started.elapsed().as_millis() as u64;
    Ok((hash, ms))
}

/// Extract deterministic structural, text, style, paint-order, and layout fields from a CDP
/// `DOMSnapshot`, dropping volatile `frameId`, `backendNodeId`, string indices, ports, and `?t=`.
fn canonicalize_dom_snapshot(snap: &Value, server_port: u16) -> String {
    let strings: Vec<&str> = snap
        .get("strings")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().map(|v| v.as_str().unwrap_or("")).collect())
        .unwrap_or_default();

    let lookup = |idx: i64| -> String {
        if idx < 0 {
            return String::new();
        }
        let raw = strings.get(idx as usize).copied().unwrap_or("");
        normalize_text(raw, server_port)
    };

    let mut out = String::with_capacity(12288);
    let Some(docs) = snap.get("documents").and_then(Value::as_array) else {
        return normalize_text(&snap.to_string(), server_port);
    };

    for (doc_i, doc) in docs.iter().enumerate() {
        use std::fmt::Write;
        let _ = writeln!(out, "DOC:{doc_i}");

        let mut hidden_details_nodes = std::collections::HashSet::<i64>::new();
        let mut ignored_non_visual = std::collections::HashSet::<i64>::new();
        if let Some(nodes) = doc.get("nodes") {
            let parents = nodes.get("parentIndex").and_then(Value::as_array);
            let types = nodes.get("nodeType").and_then(Value::as_array);
            let names = nodes.get("nodeName").and_then(Value::as_array);
            let values = nodes.get("nodeValue").and_then(Value::as_array);
            let attrs = nodes.get("attributes").and_then(Value::as_array);
            let count = names.map(Vec::len).unwrap_or(0);

            let mut closed_details = std::collections::HashSet::<i64>::new();
            let mut summary_nodes = std::collections::HashSet::<i64>::new();

            for i in 0..count {
                let parent = parents.and_then(|a| a.get(i)).and_then(Value::as_i64).unwrap_or(-1);
                let ntype = types.and_then(|a| a.get(i)).and_then(Value::as_i64).unwrap_or(0);
                let name = names
                    .and_then(|a| a.get(i))
                    .and_then(Value::as_i64)
                    .map(&lookup)
                    .unwrap_or_default();
                let val = values
                    .and_then(|a| a.get(i))
                    .and_then(Value::as_i64)
                    .map(&lookup)
                    .unwrap_or_default();
                let mut pairs = Vec::new();
                if let Some(attr_list) = attrs.and_then(|a| a.get(i)).and_then(Value::as_array) {
                    pairs.reserve(attr_list.len() / 2);
                    for chunk in attr_list.chunks_exact(2) {
                        let k = chunk[0].as_i64().map(&lookup).unwrap_or_default();
                        let v = chunk[1].as_i64().map(&lookup).unwrap_or_default();
                        if k == "data-vite-dev-id" || k == "nonce" {
                            continue;
                        }
                        pairs.push((k, v));
                    }
                    pairs.sort();
                }

                let idx = i as i64;
                let is_devtool_id = pairs.iter().any(|(k, v)| {
                    k == "id"
                        && matches!(
                            v.as_str(),
                            "__nuxt-devtools-container"
                                | "nuxt-devtools-container"
                                | "__vue-devtools-container__"
                                | "__front_engine_hide_devtools"
                        )
                });
                if name.eq_ignore_ascii_case("SCRIPT")
                    || name.eq_ignore_ascii_case("NOSCRIPT")
                    || name.eq_ignore_ascii_case("NEXTJS-PORTAL")
                    || name.eq_ignore_ascii_case("NEXT-ROUTE-ANNOUNCER")
                    || name.eq_ignore_ascii_case("ASTRO-DEV-TOOLBAR")
                    || is_devtool_id
                    || ignored_non_visual.contains(&parent)
                {
                    ignored_non_visual.insert(idx);
                    continue;
                }
                if name.eq_ignore_ascii_case("DETAILS")
                    && !pairs.iter().any(|(k, _)| k.eq_ignore_ascii_case("open"))
                {
                    closed_details.insert(idx);
                } else if name.eq_ignore_ascii_case("SUMMARY") && closed_details.contains(&parent) {
                    summary_nodes.insert(idx);
                } else if summary_nodes.contains(&parent) {
                    summary_nodes.insert(idx);
                } else if closed_details.contains(&parent) || hidden_details_nodes.contains(&parent) {
                    hidden_details_nodes.insert(idx);
                }

                let _ = write!(out, "N:{parent}|{ntype}|{name}|{val}");
                for (k, v) in pairs {
                    let _ = write!(out, "|{k}={v}");
                }
                out.push('\n');
            }
        }

        if let Some(layout) = doc.get("layout") {
            let node_idx = layout.get("nodeIndex").and_then(Value::as_array);
            let styles = layout.get("styles").and_then(Value::as_array);
            let bounds = layout.get("bounds").and_then(Value::as_array);
            let texts = layout.get("text").and_then(Value::as_array);
            let paint_orders = layout.get("paintOrders").and_then(Value::as_array);
            let count = node_idx.map(Vec::len).unwrap_or(0);

            for i in 0..count {
                let ni = node_idx.and_then(|a| a.get(i)).and_then(Value::as_i64).unwrap_or(-1);
                if hidden_details_nodes.contains(&ni) || ignored_non_visual.contains(&ni) {
                    continue;
                }
                let po = paint_orders
                    .and_then(|a| a.get(i))
                    .and_then(Value::as_i64)
                    .unwrap_or(0);
                let _ = write!(out, "L:{ni}|p{po}|");
                if let Some(b) = bounds.and_then(|a| a.get(i)).and_then(Value::as_array) {
                    for coord in b {
                        let rounded = coord.as_f64().unwrap_or(0.0).round() as i64;
                        let _ = write!(out, "{rounded},");
                    }
                }
                out.push('|');
                if let Some(st) = styles.and_then(|a| a.get(i)).and_then(Value::as_array) {
                    for s in st {
                        let sv = s.as_i64().map(&lookup).unwrap_or_default();
                        let _ = write!(out, "{sv};");
                    }
                }
                if let Some(ti) = texts.and_then(|a| a.get(i)).and_then(Value::as_i64)
                    && ti >= 0
                {
                    let _ = write!(out, "|{}", lookup(ti));
                }
                out.push('\n');
            }
        }
    }
    out
}

fn normalize_text(raw: &str, server_port: u16) -> String {
    let port_pat = format!("127.0.0.1:{server_port}");
    let localhost_pat = format!("localhost:{server_port}");
    let text = raw
        .replace(&port_pat, "127.0.0.1:PORT")
        .replace(&localhost_pat, "127.0.0.1:PORT");
    strip_query_timestamps(&text)
}

fn strip_query_timestamps(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < bytes.len() {
        if i + 3 < bytes.len()
            && (bytes[i] == b'?' || bytes[i] == b'&')
            && (bytes[i + 1] == b't' || bytes[i + 1] == b'v')
            && bytes[i + 2] == b'='
            && bytes[i + 3].is_ascii_digit()
        {
            i += 3;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            continue;
        }
        out.push(bytes[i] as char);
        i += 1;
    }
    out
}

/// Full-page WebP capture + small thumbnail WebP (Item 14).
#[derive(Debug, Clone)]
pub struct CapturedShot {
    pub full_webp: Vec<u8>,
    pub thumb_webp: Vec<u8>,
    pub hash: String,
    pub width: u32,
    pub height: u32,
    pub ms: u64,
}

/// Capture a full-page WebP screenshot (`captureBeyondViewport: true`, height clamped to
/// `MAX_SHOT_HEIGHT`) plus a compact thumbnail WebP, hiding framework dev-tool overlays (Item 7 & 14).
pub async fn capture_full_page_shot(
    page: &CdpPage,
    viewport_width: u32,
    viewport_height: u32,
) -> Result<CapturedShot, String> {
    let started = Instant::now();
    // Hide dev-tool overlays (Next/Vite/Nuxt/Astro) before capturing pixels.
    let _ = page
        .eval_json(
            "globalThis.__frontEngine && globalThis.__frontEngine.setDevToolsHidden(true)",
            Duration::from_secs(1),
        )
        .await;

    let dims = page
        .eval_json(
            "(() => { const d = document.documentElement, b = document.body; return { w: Math.max(window.innerWidth, d?.scrollWidth || 0), h: Math.max(window.innerHeight, d?.scrollHeight || 0, b?.scrollHeight || 0) }; })()",
            Duration::from_secs(2),
        )
        .await
        .unwrap_or_else(|_| json!({ "w": viewport_width, "h": viewport_height }));

    let shot_w = viewport_width.max(1);
    let page_h = dims
        .get("h")
        .and_then(Value::as_u64)
        .unwrap_or(viewport_height as u64) as u32;
    let shot_h = page_h.clamp(viewport_height.max(1), MAX_SHOT_HEIGHT);

    // 1. Full-page WebP (`captureBeyondViewport: true`)
    let full_res = page
        .call(
            "Page.captureScreenshot",
            json!({
                "format": "webp",
                "quality": 80,
                "fromSurface": true,
                "captureBeyondViewport": true,
                "clip": {
                    "x": 0,
                    "y": 0,
                    "width": shot_w,
                    "height": shot_h,
                    "scale": 1
                }
            }),
            Duration::from_secs(10),
        )
        .await;

    // 2. Small thumbnail WebP for the wall grid (~320px wide, capped to 2x viewport height)
    let thumb_scale = (THUMB_WIDTH as f64 / shot_w as f64).min(1.0);
    let thumb_h = shot_h.min(viewport_height.saturating_mul(2).max(900));
    let thumb_res = page
        .call(
            "Page.captureScreenshot",
            json!({
                "format": "webp",
                "quality": 65,
                "fromSurface": true,
                "captureBeyondViewport": true,
                "clip": {
                    "x": 0,
                    "y": 0,
                    "width": shot_w,
                    "height": thumb_h,
                    "scale": thumb_scale
                }
            }),
            Duration::from_secs(8),
        )
        .await;

    let _ = page
        .eval_json(
            "globalThis.__frontEngine && globalThis.__frontEngine.setDevToolsHidden(false)",
            Duration::from_secs(1),
        )
        .await;

    let full_b64 = full_res?
        .get("data")
        .and_then(Value::as_str)
        .ok_or("Page.captureScreenshot returned no image data")?
        .to_string();
    let full_webp = base64::engine::general_purpose::STANDARD
        .decode(&full_b64)
        .map_err(|e| format!("Invalid WebP screenshot base64: {e}"))?;

    let thumb_webp = match thumb_res {
        Ok(val) => val
            .get("data")
            .and_then(Value::as_str)
            .and_then(|s| base64::engine::general_purpose::STANDARD.decode(s).ok())
            .unwrap_or_else(|| full_webp.clone()),
        Err(_) => full_webp.clone(),
    };

    let hash = sha256_hex(&full_webp);
    let ms = started.elapsed().as_millis() as u64;
    Ok(CapturedShot {
        full_webp,
        thumb_webp,
        hash,
        width: shot_w,
        height: shot_h,
        ms,
    })
}

/// Thumbnail filename paired with a full screenshot name (e.g. `foo-abc123.webp` -> `foo-abc123.thumb.webp`).
pub fn thumb_name_for(shot_name: &str) -> String {
    if let Some(stem) = shot_name.strip_suffix(".webp") {
        format!("{stem}.thumb.webp")
    } else {
        format!("{shot_name}.thumb.webp")
    }
}

/// Write full-page WebP + thumbnail WebP to `dir`, and prune any older screenshot versions for
/// `view_id`, retaining ONLY the newest shot and `keep_previous_name` (and their thumbnails).
pub fn write_shot_and_prune(
    dir: &Path,
    view_id: &str,
    captured: &CapturedShot,
    keep_previous_name: Option<&str>,
) -> FrontShot {
    let safe = view_id.replace(':', "_");
    let shot_name = format!("{safe}-{}.webp", &captured.hash[..12]);
    let thumb_name = thumb_name_for(&shot_name);
    let _ = std::fs::create_dir_all(dir);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
    }
    let shot_path = dir.join(&shot_name);
    let thumb_path = dir.join(&thumb_name);
    let _ = std::fs::write(&shot_path, &captured.full_webp);
    let _ = std::fs::write(&thumb_path, &captured.thumb_webp);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&shot_path, std::fs::Permissions::from_mode(0o600));
        let _ = std::fs::set_permissions(&thumb_path, std::fs::Permissions::from_mode(0o600));
    }

    // Retention cleanup: keep newest + previous (and their thumbnails), delete older files for this view.
    let prefix = format!("{safe}-");
    let keep_prev_thumb = keep_previous_name.map(thumb_name_for);
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let fname = entry.file_name().to_string_lossy().to_string();
            if !fname.starts_with(&prefix) {
                continue;
            }
            let keep = fname == shot_name
                || fname == thumb_name
                || keep_previous_name.is_some_and(|p| p == fname)
                || keep_prev_thumb.as_deref().is_some_and(|t| t == fname);
            if !keep {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }

    FrontShot {
        name: shot_name,
        width: captured.width,
        height: captured.height,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sandbox::create_temp_dir;

    #[test]
    fn normalizes_ports_and_vite_timestamps() {
        let a = json!({
            "strings": ["http://127.0.0.1:41001/src/App.tsx?t=1700000123", "DIV", "hello", "FRAME-AAA"],
            "documents": [{
                "frameId": 3,
                "nodes": { "parentIndex": [-1], "nodeType": [1], "nodeName": [1], "nodeValue": [2], "backendNodeId": [10] },
                "layout": { "nodeIndex": [0], "bounds": [[0.1, 0.2, 100.0, 40.0]], "styles": [[]], "text": [2], "paintOrders": [1] }
            }]
        });
        let b = json!({
            "strings": ["FRAME-BBB", "hello", "DIV", "http://127.0.0.1:49999/src/App.tsx?t=1799999999"],
            "documents": [{
                "frameId": 0,
                "nodes": { "parentIndex": [-1], "nodeType": [1], "nodeName": [2], "nodeValue": [1], "backendNodeId": [999] },
                "layout": { "nodeIndex": [0], "bounds": [[0.2, 0.1, 100.0, 40.0]], "styles": [[]], "text": [1], "paintOrders": [1] }
            }]
        });
        assert_eq!(
            canonicalize_dom_snapshot(&a, 41001),
            canonicalize_dom_snapshot(&b, 49999)
        );
    }

    #[test]
    fn snapshot_detects_paint_order_and_rich_style_changes() {
        assert!(SNAPSHOT_COMPUTED_STYLES.contains(&"border-top-color"));
        assert!(SNAPSHOT_COMPUTED_STYLES.contains(&"border-top-left-radius"));
        assert!(SNAPSHOT_COMPUTED_STYLES.contains(&"box-shadow"));
        assert!(SNAPSHOT_COMPUTED_STYLES.contains(&"background-image"));
        assert!(SNAPSHOT_COMPUTED_STYLES.contains(&"transform"));
        assert!(SNAPSHOT_COMPUTED_STYLES.contains(&"font-family"));
        assert!(SNAPSHOT_COMPUTED_STYLES.contains(&"letter-spacing"));
        assert!(SNAPSHOT_COMPUTED_STYLES.contains(&"line-height"));
        assert!(SNAPSHOT_COMPUTED_STYLES.contains(&"fill"));
        assert!(SNAPSHOT_COMPUTED_STYLES.contains(&"stroke"));

        let a = json!({
            "strings": ["DIV", "rgb(255, 0, 0)"],
            "documents": [{
                "nodes": { "parentIndex": [-1], "nodeType": [1], "nodeName": [0], "nodeValue": [-1] },
                "layout": { "nodeIndex": [0], "bounds": [[0,0,10,10]], "styles": [[1]], "paintOrders": [1] }
            }]
        });
        let b = json!({
            "strings": ["DIV", "rgb(255, 0, 0)"],
            "documents": [{
                "nodes": { "parentIndex": [-1], "nodeType": [1], "nodeName": [0], "nodeValue": [-1] },
                "layout": { "nodeIndex": [0], "bounds": [[0,0,10,10]], "styles": [[1]], "paintOrders": [2] }
            }]
        });
        assert_ne!(
            canonicalize_dom_snapshot(&a, 3000),
            canonicalize_dom_snapshot(&b, 3000),
            "paintOrder difference must change DOMSnapshot hash"
        );
    }

    #[test]
    fn write_shot_and_prune_keeps_only_newest_and_previous_with_thumbnails() {
        let dir = create_temp_dir("test-shots-prune-").unwrap();
        let make = |tag: &[u8]| CapturedShot {
            full_webp: tag.to_vec(),
            thumb_webp: tag.to_vec(),
            hash: sha256_hex(tag),
            width: 1280,
            height: 2400,
            ms: 10,
        };
        let s1 = write_shot_and_prune(dir.path(), "st_a:v1", &make(b"v1"), None);
        let s2 = write_shot_and_prune(dir.path(), "st_a:v1", &make(b"v2"), Some(&s1.name));
        let s3 = write_shot_and_prune(dir.path(), "st_a:v1", &make(b"v3"), Some(&s2.name));

        // v1 and v1.thumb must be deleted; v2 + v2.thumb + v3 + v3.thumb must exist!
        assert!(!dir.path().join(&s1.name).exists());
        assert!(!dir.path().join(thumb_name_for(&s1.name)).exists());
        assert!(dir.path().join(&s2.name).exists());
        assert!(dir.path().join(thumb_name_for(&s2.name)).exists());
        assert!(dir.path().join(&s3.name).exists());
        assert!(dir.path().join(thumb_name_for(&s3.name)).exists());
    }
}
