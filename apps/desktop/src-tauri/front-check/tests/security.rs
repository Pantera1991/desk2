//! Live security integration tests for items 3 & 4:
//! - Item 3: Vite and Next dev servers boot and refresh after file edit inside macOS `sandbox-exec`.
//! - Item 4: Headless Chrome with dead proxy + bypass list + `Network.setBypassServiceWorker`
//!   blocks `fetch`, `WebSocket`, and Service Worker requests to any other localhost port.

use front_check::cdp::CdpBrowser;
use front_check::chrome::HeadlessChrome;
use front_check::config::FrontConfig;
use front_check::discover::discover_fronts;
use front_check::launch::RunningServer;
use front_check::sandbox::{SandboxKind, create_temp_dir};
use front_check::types::{FrontDataMode, FrontProject, FrontSize};
use std::fs;
use std::net::Ipv4Addr;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::RwLock;

async fn http_get_body(port: u16, path: &str) -> Result<String, String> {
    let mut stream = tokio::time::timeout(
        Duration::from_secs(10),
        TcpStream::connect((Ipv4Addr::LOCALHOST, port)),
    )
    .await
    .map_err(|_| "connect timeout".to_string())?
    .map_err(|e| e.to_string())?;
    let req = format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    stream.write_all(req.as_bytes()).await.map_err(|e| e.to_string())?;
    let mut raw = Vec::new();
    let _ = tokio::time::timeout(Duration::from_secs(35), stream.read_to_end(&mut raw)).await;
    Ok(String::from_utf8_lossy(&raw).into_owned())
}

#[tokio::test]
async fn chrome_blocks_fetch_websocket_and_service_worker_to_other_localhost_port() {
    // 1. Start a "foreign real backend" TCP server on an unrelated localhost port.
    let foreign_listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let foreign_port = foreign_listener.local_addr().unwrap().port();
    let hits = Arc::new(AtomicUsize::new(0));
    let hits_bg = hits.clone();
    let foreign_task = tokio::spawn(async move {
        while let Ok((mut s, _)) = foreign_listener.accept().await {
            hits_bg.fetch_add(1, Ordering::SeqCst);
            let _ = s
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nLEAK")
                .await;
        }
    });

    // 2. Create a tiny static app trying fetch, WebSocket, and Service Worker against `foreign_port`.
    let app_dir = create_temp_dir("test-chrome-iso-").unwrap();
    fs::write(
        app_dir.path().join("sw.js"),
        format!(
            "self.addEventListener('install', (e) => {{ e.waitUntil(fetch('http://127.0.0.1:{foreign_port}/sw-leak').catch(() => {{}})); self.skipWaiting(); }});\n\
             self.addEventListener('fetch', (e) => {{ e.respondWith(fetch('http://127.0.0.1:{foreign_port}/sw-proxy').catch(() => new Response('blocked'))); }});\n"
        ),
    )
    .unwrap();
    fs::write(
        app_dir.path().join("index.html"),
        format!(
            r#"<!doctype html>
<html><body>
<h1>Isolation Probe</h1>
<script>
window.__probe = (async () => {{
  const res = {{ fetchBlocked: false, wsBlocked: false, swDone: false }};
  try {{
    await fetch("http://127.0.0.1:{foreign_port}/secret");
  }} catch {{
    res.fetchBlocked = true;
  }}
  res.wsBlocked = await new Promise((resolve) => {{
    try {{
      const ws = new WebSocket("ws://127.0.0.1:{foreign_port}/ws");
      ws.onopen = () => {{ ws.close(); resolve(false); }};
      ws.onerror = () => resolve(true);
      setTimeout(() => resolve(true), 1500);
    }} catch {{
      resolve(true);
    }}
  }});
  try {{
    if (navigator.serviceWorker) {{
      await navigator.serviceWorker.register("/sw.js");
      await new Promise((r) => setTimeout(r, 300));
    }}
  }} catch {{}}
  res.swDone = true;
  return res;
}})();
</script>
</body></html>"#
        ),
    )
    .unwrap();

    let project = FrontProject {
        root: app_dir.path().to_string_lossy().into(),
        dir: "".into(),
        label: "HTML".into(),
        start: "builtin:static".into(),
        screens: 1,
        sizes: vec![FrontSize::Desktop],
        themes: vec!["light".into()],
        languages: vec!["en".into()],
        data_modes: FrontDataMode::all(),
        allowed: true,
    };

    let (server, _, _) = RunningServer::start(&project, Duration::from_secs(10))
        .await
        .unwrap();
    let (chrome, _) = HeadlessChrome::launch(server.port).await.unwrap();
    let cdp = CdpBrowser::connect(&chrome.browser_ws_url).await.unwrap();
    let page = cdp
        .new_page(
            server.port,
            Arc::new(FrontConfig::default()),
            Arc::new(RwLock::new(FrontDataMode::Normal)),
        )
        .await
        .unwrap();

    page.call(
        "Page.navigate",
        serde_json::json!({ "url": format!("{}/", server.base_url) }),
        Duration::from_secs(5),
    )
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_millis(600)).await;
    let probe_res = page
        .eval_json("window.__probe", Duration::from_secs(6))
        .await
        .unwrap();

    assert_eq!(probe_res["fetchBlocked"], true, "fetch to other port must fail");
    assert_eq!(probe_res["wsBlocked"], true, "WebSocket to other port must fail");
    assert_eq!(
        hits.load(Ordering::SeqCst),
        0,
        "foreign localhost server received {} unexpected connection(s)!",
        hits.load(Ordering::SeqCst)
    );

    page.close().await;
    cdp.close().await;
    drop(chrome);
    drop(server);
    foreign_task.abort();
}

#[tokio::test]
#[cfg(target_os = "macos")]
async fn sandboxed_vite_boots_and_refreshes_on_file_edit() {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/react-vite");
    if !fixture.join("node_modules").is_dir() {
        return;
    }
    let fronts = discover_fronts(&fixture).unwrap();
    let (server, _, _) = RunningServer::start(&fronts[0], Duration::from_secs(30))
        .await
        .expect("Vite must boot cleanly inside macOS sandbox-exec");
    assert_eq!(server.sandbox.kind, SandboxKind::MacosSandboxExec);

    let before = http_get_body(server.port, "/src/HomeView.jsx").await.unwrap();
    assert!(before.contains("Sklep React + Vite"));

    // Modify file ONLY inside the isolated copy and verify Vite serves the updated module.
    let copy_file = server.copy_root.join("src/HomeView.jsx");
    let updated = fs::read_to_string(&copy_file)
        .unwrap()
        .replace("Sklep React + Vite", "Sandbox Refresh OK");
    fs::write(&copy_file, updated).unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;

    let after = http_get_body(server.port, "/src/HomeView.jsx").await.unwrap();
    assert!(
        after.contains("Sandbox Refresh OK"),
        "Sandboxed Vite did not serve refreshed module"
    );
    // Original file on disk MUST remain completely untouched!
    assert!(
        fs::read_to_string(fixture.join("src/HomeView.jsx"))
            .unwrap()
            .contains("Sklep React + Vite")
    );
    drop(server);
}

#[tokio::test]
#[cfg(target_os = "macos")]
async fn sandboxed_next_ssr_boots_and_refreshes_on_file_edit() {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/next-ssr");
    if !fixture.join("node_modules").is_dir() {
        return;
    }
    let fronts = discover_fronts(&fixture).unwrap();
    let (server, _, _) = RunningServer::start(&fronts[0], Duration::from_secs(60))
        .await
        .expect("Next.js must boot cleanly inside macOS sandbox-exec");
    assert_eq!(server.sandbox.kind, SandboxKind::MacosSandboxExec);

    let before = http_get_body(server.port, "/").await.unwrap();
    assert!(
        before.contains("Sklep Next.js SSR"),
        "expected initial Next.js SSR HTML, got: {:?}\nserver log:\n{}",
        &before[..before.len().min(300)],
        server.log_tail()
    );

    let copy_page = server.copy_root.join("app/page.jsx");
    let updated = fs::read_to_string(&copy_page)
        .unwrap()
        .replace("Sklep Next.js SSR", "Next Sandbox Refresh OK");
    fs::write(&copy_page, updated).unwrap();

    // Poll briefly for Next.js dev watcher to recompile `/` on request.
    let mut refreshed = false;
    for _ in 0..8 {
        tokio::time::sleep(Duration::from_millis(400)).await;
        if let Ok(body) = http_get_body(server.port, "/").await
            && body.contains("Next Sandbox Refresh OK")
        {
            refreshed = true;
            break;
        }
    }
    assert!(refreshed, "Sandboxed Next.js did not refresh after file edit");
    assert!(
        fs::read_to_string(fixture.join("app/page.jsx"))
            .unwrap()
            .contains("Sklep Next.js SSR")
    );
    drop(server);
}
