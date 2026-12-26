//! Persistent multiplexed CDP connection over a single browser WebSocket,
//! supporting multiple flattened page sessions plus CDP `Fetch` network isolation
//! and deterministic mock/data-mode interception.

use crate::types::FrontDataMode;
use base64::Engine as _;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, RwLock, mpsc, oneshot};
use tokio_websockets::{ClientBuilder, Message};

#[derive(Debug, Clone)]
pub struct CdpEvent {
    pub session_id: Option<String>,
    pub method: String,
    pub params: Value,
}

type PendingMap = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>;
type EventRouter = Arc<Mutex<HashMap<String, mpsc::UnboundedSender<CdpEvent>>>>;

/// Single persistent WebSocket connection to Chrome's browser DevTools endpoint.
#[derive(Clone)]
pub struct CdpBrowser {
    tx: mpsc::UnboundedSender<String>,
    next_id: Arc<AtomicU64>,
    pending: PendingMap,
    event_routes: EventRouter,
}

impl CdpBrowser {
    pub async fn connect(browser_ws_url: &str) -> Result<Self, String> {
        let builder = ClientBuilder::new()
            .uri(browser_ws_url)
            .map_err(|e| format!("Invalid DevTools WS URI: {e}"))?;
        let (ws_stream, _) = tokio::time::timeout(Duration::from_secs(5), builder.connect())
            .await
            .map_err(|_| "Timed out connecting to Chrome DevTools WebSocket".to_string())?
            .map_err(|e| format!("Failed to connect to Chrome DevTools WebSocket: {e}"))?;

        let (mut sink, mut stream) = ws_stream.split();
        let (tx, mut rx) = mpsc::unbounded_channel::<String>();
        let pending: PendingMap = Arc::new(Mutex::new(HashMap::new()));
        let event_routes: EventRouter = Arc::new(Mutex::new(HashMap::new()));

        // Writer loop.
        tokio::spawn(async move {
            while let Some(msg) = rx.recv().await {
                if sink.send(Message::text(msg)).await.is_err() {
                    break;
                }
            }
            let _ = sink.close().await;
        });

        // Reader loop.
        let pending_r = pending.clone();
        let routes_r = event_routes.clone();
        tokio::spawn(async move {
            while let Some(frame) = stream.next().await {
                let Ok(msg) = frame else { break };
                let Some(text) = msg.as_text() else { continue };
                let Ok(val) = serde_json::from_str::<Value>(text) else {
                    continue;
                };
                if let Some(id) = val.get("id").and_then(Value::as_u64) {
                    if let Some(waiter) = pending_r.lock().await.remove(&id) {
                        let res = if let Some(err) = val.get("error") {
                            let emsg = err
                                .get("message")
                                .and_then(Value::as_str)
                                .unwrap_or("CDP error");
                            Err(emsg.to_string())
                        } else {
                            Ok(val.get("result").cloned().unwrap_or(Value::Null))
                        };
                        let _ = waiter.send(res);
                    }
                } else if let Some(method) = val.get("method").and_then(Value::as_str) {
                    let session_id = val
                        .get("sessionId")
                        .and_then(Value::as_str)
                        .map(str::to_string);
                    let evt = CdpEvent {
                        session_id: session_id.clone(),
                        method: method.to_string(),
                        params: val.get("params").cloned().unwrap_or(Value::Null),
                    };
                    if let Some(sid) = session_id {
                        let tx_opt = routes_r.lock().await.get(&sid).cloned();
                        if let Some(etx) = tx_opt {
                            let _ = etx.send(evt);
                        }
                    }
                }
            }
            // Fail any remaining waiters on disconnect.
            let mut map = pending_r.lock().await;
            for (_, waiter) in map.drain() {
                let _ = waiter.send(Err("DevTools connection closed".into()));
            }
        });

        Ok(Self {
            tx,
            next_id: Arc::new(AtomicU64::new(1)),
            pending,
            event_routes,
        })
    }

    pub async fn call(
        &self,
        session_id: Option<&str>,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (otx, orx) = oneshot::channel();
        self.pending.lock().await.insert(id, otx);

        let mut payload = json!({
            "id": id,
            "method": method,
            "params": params,
        });
        if let Some(sid) = session_id {
            payload["sessionId"] = json!(sid);
        }

        if self.tx.send(payload.to_string()).is_err() {
            self.pending.lock().await.remove(&id);
            return Err("DevTools connection closed".into());
        }

        match tokio::time::timeout(timeout, orx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err(format!("CDP channel dropped for {method}")),
            Err(_) => {
                self.pending.lock().await.remove(&id);
                Err(format!("CDP timeout ({}ms) calling {method}", timeout.as_millis()))
            }
        }
    }

    /// Create a new page tab and attach a flattened CDP session with network isolation.
    pub async fn new_page(
        &self,
        allowed_port: u16,
        mocks: Arc<MockConfig>,
        data_mode: Arc<RwLock<FrontDataMode>>,
    ) -> Result<CdpPage, String> {
        let created = self
            .call(
                None,
                "Target.createTarget",
                json!({ "url": "about:blank" }),
                Duration::from_secs(5),
            )
            .await?;
        let target_id = created
            .get("targetId")
            .and_then(Value::as_str)
            .ok_or("Target.createTarget missing targetId")?
            .to_string();

        let attached = self
            .call(
                None,
                "Target.attachToTarget",
                json!({ "targetId": target_id, "flatten": true }),
                Duration::from_secs(5),
            )
            .await?;
        let session_id = attached
            .get("sessionId")
            .and_then(Value::as_str)
            .ok_or("Target.attachToTarget missing sessionId")?
            .to_string();

        let (evt_tx, mut evt_rx) = mpsc::unbounded_channel::<CdpEvent>();
        self.event_routes
            .lock()
            .await
            .insert(session_id.clone(), evt_tx);

        let stats = Arc::new(Mutex::new(PageNetStats::default()));
        let scripts = Arc::new(Mutex::new(HashMap::<String, ScriptInfo>::new()));
        let stylesheets = Arc::new(Mutex::new(HashMap::<String, String>::new()));
        let in_flight = Arc::new(Mutex::new(HashMap::<String, Instant>::new()));

        let browser_bg = self.clone();
        let sid_bg = session_id.clone();
        let stats_bg = stats.clone();
        let scripts_bg = scripts.clone();
        let styles_bg = stylesheets.clone();
        let in_flight_bg = in_flight.clone();
        let mocks_bg = mocks.clone();
        let data_mode_bg = data_mode.clone();

        // Background event handler for this page session:
        // - Intercepts every network request via `Fetch.requestPaused`
        // - Tracks in-flight network requests (`Network.requestWillBeSent` / `loadingFinished` / `loadingFailed`)
        //   so `wait_network_idle()` waits for lazy ES module chunks (`React.lazy`, Vue `defineAsyncComponent`, etc.)
        // - Tracks parsed scripts (`Debugger.scriptParsed`) and stylesheets (`CSS.styleSheetAdded`)
        // - Records console/page errors
        let bg_task = tokio::spawn(async move {
            while let Some(evt) = evt_rx.recv().await {
                match evt.method.as_str() {
                    "Fetch.requestPaused" => {
                        let browser_c = browser_bg.clone();
                        let sid_c = sid_bg.clone();
                        let params_c = evt.params;
                        let mocks_c = mocks_bg.clone();
                        let mode_c = *data_mode_bg.read().await;
                        let stats_c = stats_bg.clone();
                        let in_flight_c = in_flight_bg.clone();
                        tokio::spawn(async move {
                            let net_id = params_c
                                .get("networkId")
                                .and_then(Value::as_str)
                                .map(str::to_string);
                            let fulfilled_or_failed = handle_fetch_paused(
                                &browser_c,
                                &sid_c,
                                &params_c,
                                allowed_port,
                                &mocks_c,
                                mode_c,
                                &stats_c,
                            )
                            .await;
                            if fulfilled_or_failed && let Some(nid) = net_id {
                                in_flight_c.lock().await.remove(&nid);
                            }
                        });
                    }
                    "Network.requestWillBeSent" => {
                        if let Some(rid) = evt.params.get("requestId").and_then(Value::as_str) {
                            let rtype = evt.params.get("type").and_then(Value::as_str).unwrap_or("");
                            // Ignore long-lived EventSource/WebSocket (e.g. Vite HMR socket) and blocked external pings.
                            let req_url = evt
                                .params
                                .pointer("/request/url")
                                .and_then(Value::as_str)
                                .unwrap_or("");
                            if !matches!(rtype, "WebSocket" | "EventSource")
                                && is_local_project_url(req_url, allowed_port)
                            {
                                in_flight_bg.lock().await.insert(rid.to_string(), Instant::now());
                            }
                        }
                    }
                    "Network.loadingFinished" | "Network.loadingFailed" | "Network.requestServedFromCache" => {
                        if let Some(rid) = evt.params.get("requestId").and_then(Value::as_str) {
                            in_flight_bg.lock().await.remove(rid);
                        }
                    }
                    "Page.frameStartedLoading" => {
                        in_flight_bg.lock().await.clear();
                    }
                    "Debugger.scriptParsed" => {
                        if let Some(script_id) = evt.params.get("scriptId").and_then(Value::as_str) {
                            let url = evt
                                .params
                                .get("url")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            let source_map_url = evt
                                .params
                                .get("sourceMapURL")
                                .and_then(Value::as_str)
                                .filter(|s| !s.is_empty())
                                .map(str::to_string);
                            if !url.is_empty() {
                                scripts_bg.lock().await.insert(
                                    script_id.to_string(),
                                    ScriptInfo {
                                        url,
                                        source_map_url,
                                    },
                                );
                            }
                        }
                    }
                    "CSS.styleSheetAdded" => {
                        if let Some(hdr) = evt.params.get("header")
                            && let Some(id) = hdr.get("styleSheetId").and_then(Value::as_str)
                        {
                            let url = hdr
                                .get("sourceURL")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            if !url.is_empty() {
                                styles_bg.lock().await.insert(id.to_string(), url);
                            }
                        }
                    }
                    "Runtime.exceptionThrown" => {
                        let desc = evt
                            .params
                            .pointer("/exceptionDetails/exception/description")
                            .or_else(|| evt.params.pointer("/exceptionDetails/text"))
                            .and_then(Value::as_str)
                            .unwrap_or("Uncaught JS exception");
                        stats_bg
                            .lock()
                            .await
                            .js_errors
                            .push(desc.lines().next().unwrap_or(desc).to_string());
                    }
                    _ => {}
                }
            }
        });

        let page = CdpPage {
            browser: self.clone(),
            target_id,
            session_id,
            stats,
            scripts,
            stylesheets,
            in_flight,
            data_mode,
            bg_task,
        };

        // Enable core CDP domains + Network tracking + bypass Service Workers + Fetch interception.
        page.call("Page.enable", json!({}), Duration::from_secs(4)).await?;
        page.call("Runtime.enable", json!({}), Duration::from_secs(4)).await?;
        page.call("DOM.enable", json!({}), Duration::from_secs(4)).await?;
        page.call("Network.enable", json!({}), Duration::from_secs(4)).await?;
        page.call(
            "Network.setBypassServiceWorker",
            json!({ "bypass": true }),
            Duration::from_secs(3),
        )
        .await?;
        page.call(
            "Fetch.enable",
            json!({ "patterns": [{ "urlPattern": "*" }] }),
            Duration::from_secs(4),
        )
        .await?;

        Ok(page)
    }

    pub async fn close(&self) {
        let _ = self
            .call(None, "Browser.close", json!({}), Duration::from_secs(2))
            .await;
    }
}

#[derive(Debug, Clone)]
pub struct ScriptInfo {
    pub url: String,
    pub source_map_url: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct PageNetStats {
    pub blocked_external: Vec<String>,
    pub mocked_requests: Vec<String>,
    pub failed_requests: Vec<String>,
    pub js_errors: Vec<String>,
}

/// One browser tab attached via a flattened CDP session on the shared `CdpBrowser`.
pub struct CdpPage {
    pub browser: CdpBrowser,
    pub target_id: String,
    pub session_id: String,
    pub stats: Arc<Mutex<PageNetStats>>,
    pub scripts: Arc<Mutex<HashMap<String, ScriptInfo>>>,
    pub stylesheets: Arc<Mutex<HashMap<String, String>>>,
    pub in_flight: Arc<Mutex<HashMap<String, Instant>>>,
    pub data_mode: Arc<RwLock<FrontDataMode>>,
    bg_task: tokio::task::JoinHandle<()>,
}

impl CdpPage {
    /// Returns true if any fresh (<2s old) local HTTP/module request is still in flight.
    pub async fn has_active_in_flight(&self) -> bool {
        let mut g = self.in_flight.lock().await;
        g.retain(|_, started| started.elapsed() < Duration::from_secs(2));
        !g.is_empty()
    }

    /// Wait until all active local HTTP/module/fetch requests finish (up to `max_wait`).
    pub async fn wait_network_idle(&self, max_wait: Duration) {
        let deadline = Instant::now() + max_wait;
        let mut quiet_ticks = 0u8;
        while Instant::now() < deadline {
            if !self.has_active_in_flight().await {
                quiet_ticks += 1;
                if quiet_ticks >= 2 {
                    return;
                }
            } else {
                quiet_ticks = 0;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    pub async fn clear_in_flight(&self) {
        self.in_flight.lock().await.clear();
    }
    pub async fn call(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        self.browser
            .call(Some(&self.session_id), method, params, timeout)
            .await
    }

    pub async fn eval_json(&self, expression: &str, timeout: Duration) -> Result<Value, String> {
        let res = self
            .call(
                "Runtime.evaluate",
                json!({
                    "expression": expression,
                    "awaitPromise": true,
                    "returnByValue": true,
                }),
                timeout,
            )
            .await?;
        if let Some(exc) = res.get("exceptionDetails") {
            let msg = exc
                .pointer("/exception/description")
                .or_else(|| exc.get("text"))
                .and_then(Value::as_str)
                .unwrap_or("JS evaluation exception");
            return Err(msg.to_string());
        }
        Ok(res
            .pointer("/result/value")
            .cloned()
            .unwrap_or(Value::Null))
    }

    pub async fn add_init_script(&self, source: &str) -> Result<(), String> {
        self.call(
            "Page.addScriptToEvaluateOnNewDocument",
            json!({ "source": source }),
            Duration::from_secs(4),
        )
        .await?;
        Ok(())
    }

    pub async fn set_data_mode(&self, mode: FrontDataMode) {
        *self.data_mode.write().await = mode;
    }

    pub async fn take_stats(&self) -> PageNetStats {
        let mut g = self.stats.lock().await;
        std::mem::take(&mut *g)
    }

    pub async fn close(self) {
        self.bg_task.abort();
        self.browser
            .event_routes
            .lock()
            .await
            .remove(&self.session_id);
        let _ = self
            .browser
            .call(
                None,
                "Target.closeTarget",
                json!({ "targetId": self.target_id }),
                Duration::from_secs(2),
            )
            .await;
    }
}

/// Optional mock definition file (`front-check.mocks.json`) in project root.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MockConfig {
    #[serde(default)]
    pub rules: Vec<MockRule>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MockRule {
    /// Substring or glob-like prefix matched against request URL (e.g. `"/api/items"` or `"https://api.example.com"`).
    pub match_url: String,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default = "default_status")]
    pub status: u16,
    #[serde(default = "default_content_type")]
    pub content_type: String,
    #[serde(default)]
    pub body: Value,
}

fn default_status() -> u16 {
    200
}

fn default_content_type() -> String {
    "application/json; charset=utf-8".into()
}

impl MockConfig {
    pub fn load_for_project(project_root: &Path) -> Self {
        for name in ["front-check.mocks.json", ".front-check.mocks.json"] {
            let p = project_root.join(name);
            if let Ok(text) = std::fs::read_to_string(&p)
                && let Ok(cfg) = serde_json::from_str::<Self>(&text)
            {
                return cfg;
            }
        }
        Self::default()
    }

    pub fn find_match(&self, url: &str, method: &str) -> Option<&MockRule> {
        self.rules.iter().find(|r| {
            let method_ok = r
                .method
                .as_deref()
                .is_none_or(|m| m.eq_ignore_ascii_case(method));
            method_ok && url.contains(&r.match_url)
        })
    }
}

/// Decides whether a URL belongs to the local project server on `allowed_port`.
pub fn is_local_project_url(raw_url: &str, allowed_port: u16) -> bool {
    if raw_url.starts_with("data:") || raw_url.starts_with("blob:") || raw_url == "about:blank" {
        return true;
    }
    let Ok(parsed) = url::Url::parse(raw_url) else {
        return false;
    };
    let host_ok = matches!(parsed.host_str(), Some("127.0.0.1") | Some("localhost"));
    let port_ok = parsed.port_or_known_default() == Some(allowed_port);
    host_ok && port_ok
}

fn is_api_path(raw_url: &str) -> bool {
    url::Url::parse(raw_url)
        .map(|u| {
            let p = u.path();
            p.starts_with("/api/") || p == "/api" || p.ends_with(".json")
        })
        .unwrap_or(false)
}

async fn handle_fetch_paused(
    browser: &CdpBrowser,
    session_id: &str,
    params: &Value,
    allowed_port: u16,
    mocks: &MockConfig,
    data_mode: FrontDataMode,
    stats: &Arc<Mutex<PageNetStats>>,
) -> bool {
    let Some(request_id) = params.get("requestId").and_then(Value::as_str) else {
        return false;
    };
    let url = params
        .pointer("/request/url")
        .and_then(Value::as_str)
        .unwrap_or("");
    let method = params
        .pointer("/request/method")
        .and_then(Value::as_str)
        .unwrap_or("GET");

    // 1. Explicit mock rule always takes precedence (safe even for external URLs or mutations).
    if let Some(rule) = mocks.find_match(url, method) {
        let (status, body_str) = apply_data_mode(rule.status, &rule.body, data_mode);
        stats
            .lock()
            .await
            .mocked_requests
            .push(format!("{method} {url}"));
        if status >= 400 {
            stats
                .lock()
                .await
                .failed_requests
                .push(format!("{status} {url}"));
        }
        fulfill_fetch(browser, session_id, request_id, status, &rule.content_type, &body_str).await;
        return true;
    }

    // 2. External origin without mock -> block completely!
    if !is_local_project_url(url, allowed_port) {
        stats
            .lock()
            .await
            .blocked_external
            .push(format!("{method} {url}"));
        let _ = browser
            .call(
                Some(session_id),
                "Fetch.failRequest",
                json!({ "requestId": request_id, "errorReason": "BlockedByClient" }),
                Duration::from_secs(2),
            )
            .await;
        return true;
    }

    // 3. Local project mutating request (POST/PUT/PATCH/DELETE) -> intercept safely so clicking
    //    "Delete" or "Pay" can never mutate real data or fail unpredictably.
    let is_mutation = !matches!(method, "GET" | "HEAD" | "OPTIONS");
    if is_mutation {
        let base = json!({ "ok": true, "mocked": true });
        let (status, body_str) = apply_data_mode(200, &base, data_mode);
        stats
            .lock()
            .await
            .mocked_requests
            .push(format!("{method} {url}"));
        fulfill_fetch(
            browser,
            session_id,
            request_id,
            status,
            "application/json; charset=utf-8",
            &body_str,
        )
        .await;
        return true;
    }

    // 4. Local `/api/*` GET requests under non-normal data modes (`empty`, `error`, `long`).
    if is_api_path(url) && data_mode != FrontDataMode::Normal {
        let synthetic = match data_mode {
            FrontDataMode::Empty => (200, r#"{"items":[],"data":[]}"#.to_string()),
            FrontDataMode::Error => (
                500,
                r#"{"error":"Simulated server error (front-check)"}"#.to_string(),
            ),
            FrontDataMode::Long => (
                200,
                json!({
                    "items": [{
                        "id": "long-1",
                        "title": "Bardzo długi tytuł elementu testowego bez przerw_w_słowie_który_sprawdza_zawijanie_i_przepełnienie_układu_na_ekranie_telefonu_oraz_komputera",
                        "description": "Powtórzony długi opis testowy sprawdzający ucinanie tekstu oraz nachodzenie na sąsiednie elementy interfejsu w różnych rozdzielczościach. ".repeat(4),
                        "price": 99999999
                    }]
                })
                .to_string(),
            ),
            FrontDataMode::Normal => unreachable!(),
        };
        if synthetic.0 >= 400 {
            stats
                .lock()
                .await
                .failed_requests
                .push(format!("{} {url}", synthetic.0));
        }
        stats
            .lock()
            .await
            .mocked_requests
            .push(format!("{method} {url} ({})", data_mode.as_str()));
        fulfill_fetch(
            browser,
            session_id,
            request_id,
            synthetic.0,
            "application/json; charset=utf-8",
            &synthetic.1,
        )
        .await;
        return true;
    }

    // 5. Regular local dev asset / page -> continue normally.
    let _ = browser
        .call(
            Some(session_id),
            "Fetch.continueRequest",
            json!({ "requestId": request_id }),
            Duration::from_secs(2),
        )
        .await;
    false
}

/// Transform a JSON mock body according to the active deterministic data mode.
pub fn apply_data_mode(status: u16, body: &Value, mode: FrontDataMode) -> (u16, String) {
    match mode {
        FrontDataMode::Normal => {
            let s = match body {
                Value::String(s) => s.clone(),
                other => other.to_string(),
            };
            (status, s)
        }
        FrontDataMode::Empty => {
            let emptied = empty_json(body);
            (200, emptied.to_string())
        }
        FrontDataMode::Error => (
            500,
            json!({ "error": "Simulated server error", "code": 500 }).to_string(),
        ),
        FrontDataMode::Long => {
            let stretched = stretch_json(body);
            (status, stretched.to_string())
        }
    }
}

fn empty_json(v: &Value) -> Value {
    match v {
        Value::Array(_) => Value::Array(Vec::new()),
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (k, val) in map {
                out.insert(
                    k.clone(),
                    match val {
                        Value::Array(_) => Value::Array(Vec::new()),
                        Value::Object(_) => empty_json(val),
                        Value::Number(_) => json!(0),
                        Value::String(_) => json!(""),
                        other => other.clone(),
                    },
                );
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

fn stretch_json(v: &Value) -> Value {
    match v {
        Value::String(s) => {
            if s.starts_with("http://") || s.starts_with("https://") || s.starts_with('/') {
                Value::String(s.clone())
            } else {
                Value::String(format!(
                    "{s} — BardzoDługiCiągTestowyBezSpacjiDoSprawdzaniaPrzepełnieniaUkładu oraz dodatkowy długi opis sprawdzający zawijanie wierszy w karcie i tabeli"
                ))
            }
        }
        Value::Array(arr) => Value::Array(arr.iter().map(stretch_json).collect()),
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(k, val)| (k.clone(), stretch_json(val)))
                .collect(),
        ),
        other => other.clone(),
    }
}

async fn fulfill_fetch(
    browser: &CdpBrowser,
    session_id: &str,
    request_id: &str,
    status: u16,
    content_type: &str,
    body: &str,
) {
    let encoded = base64::engine::general_purpose::STANDARD.encode(body.as_bytes());
    let _ = browser
        .call(
            Some(session_id),
            "Fetch.fulfillRequest",
            json!({
                "requestId": request_id,
                "responseCode": status,
                "responseHeaders": [
                    { "name": "Content-Type", "value": content_type },
                    { "name": "Access-Control-Allow-Origin", "value": "*" },
                    { "name": "Cache-Control", "value": "no-store" }
                ],
                "body": encoded,
            }),
            Duration::from_secs(2),
        )
        .await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_only_matching_loopback_port() {
        assert!(is_local_project_url("http://127.0.0.1:4123/src/App.tsx", 4123));
        assert!(is_local_project_url("http://localhost:4123/api/items", 4123));
        assert!(!is_local_project_url("http://127.0.0.1:9999/other", 4123));
        assert!(!is_local_project_url("https://api.stripe.com/v1/charges", 4123));
        assert!(is_local_project_url("data:image/png;base64,AAA", 4123));
    }

    #[test]
    fn data_modes_transform_mock_payloads() {
        let sample = json!({ "items": [{ "name": "Mug", "price": 19 }] });
        let (st_e, body_e) = apply_data_mode(200, &sample, FrontDataMode::Empty);
        assert_eq!(st_e, 200);
        assert_eq!(body_e, r#"{"items":[]}"#);

        let (st_err, body_err) = apply_data_mode(200, &sample, FrontDataMode::Error);
        assert_eq!(st_err, 500);
        assert!(body_err.contains("Simulated server error"));

        let (st_l, body_l) = apply_data_mode(200, &sample, FrontDataMode::Long);
        assert_eq!(st_l, 200);
        assert!(body_l.len() > 100);
    }
}
