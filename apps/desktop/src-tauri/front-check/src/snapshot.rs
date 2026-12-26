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

    // Extract stable document layout/nodes/strings (strip dynamic documentURL port & Vite `?t=` cache busters).
    let normalized = normalize_snapshot_json(&snap, server_port);
    let hash = sha256_hex(normalized.as_bytes());
    let ms = started.elapsed().as_millis() as u64;
    Ok((hash, ms))
}

fn normalize_snapshot_json(snap: &Value, server_port: u16) -> String {
    let mut text = snap.to_string();
    let port_pat = format!("127.0.0.1:{server_port}");
    text = text.replace(&port_pat, "127.0.0.1:PORT");
    let localhost_pat = format!("localhost:{server_port}");
    text = text.replace(&localhost_pat, "127.0.0.1:PORT");
    // Strip Vite dev HMR timestamps like `?t=1735234567890` that differ across fresh dev servers.
    strip_query_timestamps(&text)
}

fn strip_query_timestamps(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < bytes.len() {
        if i + 3 < bytes.len()
            && (bytes[i] == b'?' || bytes[i] == b'&')
            && bytes[i + 1] == b't'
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
        let a = json!({"strings":["http://127.0.0.1:41001/src/App.tsx?t=1700000123","hello"]});
        let b = json!({"strings":["http://127.0.0.1:49999/src/App.tsx?t=1799999999","hello"]});
        assert_eq!(
            normalize_snapshot_json(&a, 41001),
            normalize_snapshot_json(&b, 49999)
        );
    }
}
