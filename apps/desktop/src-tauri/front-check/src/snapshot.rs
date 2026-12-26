//! Deterministic hashing for layout fingerprints, CDP `DOMSnapshot` layout+style
//! comparisons, and PNG screenshots.

use crate::cdp::CdpPage;
use base64::Engine as _;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};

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

/// Capture a deterministic `DOMSnapshot` hash covering layout boxes, computed styles,
/// and DOM structure — much cheaper than encoding a PNG screenshot!
/// Volatile local port strings (`127.0.0.1:<port>`) are normalized so two runs on
/// different random ports produce the exact same hash.
pub async fn capture_dom_snapshot_hash(
    page: &CdpPage,
    server_port: u16,
) -> Result<(String, u64), String> {
    let started = Instant::now();
    let snap = page
        .call(
            "DOMSnapshot.captureSnapshot",
            json!({
                "computedStyles": [
                    "display",
                    "visibility",
                    "opacity",
                    "color",
                    "background-color",
                    "font-size",
                    "font-weight",
                    "position",
                    "overflow"
                ],
                "includeDOMRects": true,
                "includePaintOrder": false
            }),
            Duration::from_secs(6),
        )
        .await?;

    let canonical = canonicalize_dom_snapshot(&snap, server_port);
    let hash = sha256_hex(canonical.as_bytes());
    let ms = started.elapsed().as_millis() as u64;
    Ok((hash, ms))
}

/// Extract only deterministic structural, text, style, and layout fields from a CDP
/// `DOMSnapshot`, explicitly dropping volatile Chrome-assigned `frameId`, `backendNodeId`,
/// raw string-table indices, dynamic localhost ports, and Vite `?t=` cache-busters.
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

    let mut out = String::with_capacity(8192);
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
                if name.eq_ignore_ascii_case("SCRIPT")
                    || name.eq_ignore_ascii_case("NOSCRIPT")
                    || name.eq_ignore_ascii_case("NEXTJS-PORTAL")
                    || name.eq_ignore_ascii_case("NEXT-ROUTE-ANNOUNCER")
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
            let count = node_idx.map(Vec::len).unwrap_or(0);

            for i in 0..count {
                let ni = node_idx.and_then(|a| a.get(i)).and_then(Value::as_i64).unwrap_or(-1);
                if hidden_details_nodes.contains(&ni) || ignored_non_visual.contains(&ni) {
                    continue;
                }
                let _ = write!(out, "L:{ni}|");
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

/// Capture a PNG screenshot using software-rendered Chromium and return `(png_bytes, sha256_hex, ms)`.
pub async fn capture_screenshot(page: &CdpPage) -> Result<(Vec<u8>, String, u64), String> {
    let started = Instant::now();
    let res = page
        .call(
            "Page.captureScreenshot",
            json!({
                "format": "png",
                "optimizeForSpeed": true,
                "fromSurface": true
            }),
            Duration::from_secs(8),
        )
        .await?;
    let b64 = res
        .get("data")
        .and_then(Value::as_str)
        .ok_or("Page.captureScreenshot returned no image data")?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| format!("Invalid screenshot base64: {e}"))?;
    let hash = sha256_hex(&bytes);
    let ms = started.elapsed().as_millis() as u64;
    Ok((bytes, hash, ms))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_ports_and_vite_timestamps() {
        let a = json!({
            "strings": ["http://127.0.0.1:41001/src/App.tsx?t=1700000123", "DIV", "hello", "FRAME-AAA"],
            "documents": [{
                "frameId": 3,
                "nodes": { "parentIndex": [-1], "nodeType": [1], "nodeName": [1], "nodeValue": [2], "backendNodeId": [10] },
                "layout": { "nodeIndex": [0], "bounds": [[0.1, 0.2, 100.0, 40.0]], "styles": [[]], "text": [2] }
            }]
        });
        let b = json!({
            "strings": ["FRAME-BBB", "hello", "DIV", "http://127.0.0.1:49999/src/App.tsx?t=1799999999"],
            "documents": [{
                "frameId": 0,
                "nodes": { "parentIndex": [-1], "nodeType": [1], "nodeName": [2], "nodeValue": [1], "backendNodeId": [999] },
                "layout": { "nodeIndex": [0], "bounds": [[0.2, 0.1, 100.0, 40.0]], "styles": [[]], "text": [1] }
            }]
        });
        assert_eq!(
            canonicalize_dom_snapshot(&a, 41001),
            canonicalize_dom_snapshot(&b, 49999)
        );
    }
}
