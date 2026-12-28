//! Pinned ZONOS3-Mini GGUF model manager and sidecar resolver.
//! Weights are Apache-2.0 (`Zyphra/ZONOS3-Mini`), downloaded only on explicit user click
//! with resumable Range/If-Range transfers and full SHA-256 verification before install.
use super::model::{DownloadEvent, ModelInfo, Progress, percent};
use super::reverb_download::{self, Range, Response};
use super::tts::{ReverbPart, is_executable_file, is_regular_executable_file};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    thread,
    time::{Duration, SystemTime},
};
use tauri::{AppHandle, Emitter, Manager};

pub const ZONOS3_MODEL_ID: &str = "zonos3";
pub const ZONOS3_MODEL_NAME: &str = "ZONOS3-Mini";
pub const ZONOS3_MODEL_KIND: &str = "głos agentów · Apache-2.0";
pub const ZONOS3_HF_REPO: &str = "Zyphra/ZONOS3-Mini";
pub const ZONOS3_REV: &str = "8843977b1f3340c2bd8d7082692809ad5189e33c";
pub const ZONOS3_TOTAL_BYTES: u64 = 1_115_817_280;
pub const DEFAULT_ZONOS3_VOICE: &str = "piotr";
const CANCELLED: &str = "Pobieranie przerwano";

pub const ZONOS3_FILES: [ReverbPart; 2] = [
    ReverbPart {
        name: "backbone-ptq-edit.gguf",
        repo_path: "gguf/backbone-ptq-edit.gguf",
        bytes: 663_491_840,
        sha256: Some("7e23d261e2cef3cbbbaa33f43fbe683acb393a157ac672f2de04858aef21011f"),
    },
    ReverbPart {
        name: "zac-keep2.gguf",
        repo_path: "gguf/zac-keep2.gguf",
        bytes: 452_325_440,
        sha256: Some("834e5b70b88294afc3c702a478487e0664dcc6b574c16fc6167d72444aabeafd"),
    },
];

/// Normalizes a configured ZONOS3 voice id to one of the four bundled synthetic Polish profiles.
pub fn normalize_voice(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "marek" => "marek",
        "anna" => "anna",
        "kasia" => "kasia",
        _ => DEFAULT_ZONOS3_VOICE,
    }
}

fn zonos3_helper_candidates(
    exe_dir: &Path,
    target_triple: Option<&str>,
    windows: bool,
) -> Vec<PathBuf> {
    let ext = if windows { ".exe" } else { "" };
    let mut candidates = vec![exe_dir.join(format!("zonos3-tts-helper{ext}"))];
    if let Some(triple) = target_triple.filter(|t| !t.is_empty()) {
        candidates.push(exe_dir.join(format!("zonos3-tts-helper-{triple}{ext}")));
    }
    candidates
}

fn resolve_zonos3_helper(
    exe_dir: Option<&Path>,
    target_triple: Option<&str>,
    debug_override: Option<&std::ffi::OsStr>,
    windows: bool,
) -> Option<PathBuf> {
    if let Some(custom) = debug_override.filter(|v| !v.is_empty()) {
        let path = PathBuf::from(custom);
        if path.is_absolute() && is_executable_file(&path) {
            return Some(path);
        }
    }
    let dir = exe_dir?;
    zonos3_helper_candidates(dir, target_triple, windows)
        .into_iter()
        .find(|p| is_regular_executable_file(p))
}

/// Locates the bundled `zonos3-tts-helper` sidecar next to the main executable
/// (Tauri `externalBin` convention). Never searches `PATH` or the support directory.
pub fn find_zonos3_helper() -> Option<PathBuf> {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf));
    #[cfg(debug_assertions)]
    let debug_override = std::env::var_os("DESK_ZONOS3_BIN");
    #[cfg(not(debug_assertions))]
    let debug_override: Option<std::ffi::OsString> = None;
    resolve_zonos3_helper(
        exe_dir.as_deref(),
        option_env!("DESK_TARGET_TRIPLE"),
        debug_override.as_deref(),
        cfg!(windows),
    )
}

#[derive(Debug)]
struct Snapshot {
    ready: bool,
    downloading: bool,
    downloaded_bytes: u64,
    total_bytes: u64,
}

#[derive(Default)]
struct ReadyCache {
    epoch: u64,
    ready: Option<bool>,
}

pub(crate) struct Zonos3DownloadGuard(Arc<Zonos3Model>);

impl Drop for Zonos3DownloadGuard {
    fn drop(&mut self) {
        self.0.downloading.store(false, Ordering::Release);
    }
}

pub struct Zonos3Model {
    dir: PathBuf,
    download: Mutex<()>,
    downloading: AtomicBool,
    verified: Mutex<HashMap<&'static str, SystemTime>>,
    ready_cache: Mutex<ReadyCache>,
    cancel: AtomicBool,
    inflight: AtomicU64,
    error: Mutex<Option<String>>,
}

impl Zonos3Model {
    pub fn new(support: &Path) -> Self {
        Self {
            dir: support.join("voice").join("zonos3-mini-gguf-v1"),
            download: Mutex::new(()),
            downloading: AtomicBool::new(false),
            verified: Mutex::default(),
            ready_cache: Mutex::default(),
            cancel: AtomicBool::new(false),
            inflight: AtomicU64::new(0),
            error: Mutex::default(),
        }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn url_for(rev: &str, repo_path: &str) -> String {
        format!("https://huggingface.co/{ZONOS3_HF_REPO}/resolve/{rev}/{repo_path}")
    }

    fn is_pinned(rev: &str, files: &[ReverbPart]) -> bool {
        !rev.is_empty()
            && !files.is_empty()
            && files.iter().all(|p| p.bytes > 0)
            && files.iter().all(|p| {
                p.sha256
                    .is_some_and(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            })
    }

    fn metadata(&self, part: &ReverbPart) -> Option<fs::Metadata> {
        if part.bytes == 0 {
            return None;
        }
        self.dir
            .join(part.name)
            .symlink_metadata()
            .ok()
            .filter(|m| m.is_file() && m.len() == part.bytes)
    }

    fn valid(&self, part: &ReverbPart) -> bool {
        let Some(meta) = self.metadata(part) else {
            return false;
        };
        if part.sha256.is_none() {
            return true;
        }
        let modified = meta.modified().ok();
        if modified.is_some() && self.verified.lock().unwrap().get(part.name).copied() == modified
        {
            return true;
        }
        let Ok(file) = File::open(self.dir.join(part.name)) else {
            return false;
        };
        if part.copy_verified(file, io::sink(), |_| {}).is_err() {
            return false;
        }
        if let Some(time) = modified {
            self.verified.lock().unwrap().insert(part.name, time);
        }
        true
    }

    fn is_downloading(&self) -> bool {
        self.downloading.load(Ordering::Acquire) || self.download.try_lock().is_err()
    }

    fn begin_ready_check(&self) -> u64 {
        self.ready_cache.lock().unwrap().epoch
    }

    fn finish_ready_check(&self, epoch: u64, ready: bool) {
        let mut cache = self.ready_cache.lock().unwrap();
        if cache.epoch == epoch {
            cache.ready = Some(ready);
        }
    }

    fn set_ready_authoritative(&self, ready: bool) {
        let mut cache = self.ready_cache.lock().unwrap();
        cache.epoch = cache.epoch.wrapping_add(1);
        cache.ready = Some(ready);
    }

    pub fn refresh_ready(&self) -> bool {
        self.status(ZONOS3_REV, &ZONOS3_FILES).ready
    }

    pub fn ready(&self) -> bool {
        self.ready_cache.lock().unwrap().ready.unwrap_or(false)
    }

    pub fn cancel(&self) {
        self.cancel.store(true, Ordering::Release);
    }

    #[cfg(test)]
    pub(crate) fn is_cancelled(&self) -> bool {
        self.cancel.load(Ordering::Acquire)
    }

    fn current_progress(&self, files: &[ReverbPart]) -> Progress {
        let total_bytes = files.iter().map(|p| p.bytes).sum();
        let downloaded_bytes = self.inflight.load(Ordering::Acquire).min(total_bytes);
        Progress {
            downloaded_bytes,
            total_bytes,
        }
    }

    fn try_begin_download(self: &Arc<Self>) -> Option<Zonos3DownloadGuard> {
        if self
            .downloading
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return None;
        }
        if self.download.try_lock().is_err() {
            self.downloading.store(false, Ordering::Release);
            return None;
        }
        self.cancel.store(false, Ordering::Release);
        Some(Zonos3DownloadGuard(Arc::clone(self)))
    }

    fn status(&self, rev: &str, files: &[ReverbPart]) -> Snapshot {
        let epoch = self.begin_ready_check();
        let pinned = Self::is_pinned(rev, files);
        let verified_bytes: u64 = if pinned {
            files.iter().filter(|p| self.valid(p)).map(|p| p.bytes).sum()
        } else {
            0
        };
        let partial: u64 = if pinned {
            files
                .iter()
                .filter(|p| !self.valid(p))
                .map(|p| reverb_download::partial_bytes(p, &Self::url_for(rev, p.repo_path), &self.dir))
                .sum()
        } else {
            0
        };
        let total_bytes = files.iter().map(|p| p.bytes).sum();
        let ready = pinned && verified_bytes == total_bytes;
        self.finish_ready_check(epoch, ready);
        Snapshot {
            ready,
            downloading: self.is_downloading(),
            downloaded_bytes: verified_bytes + partial,
            total_bytes,
        }
    }

    pub fn model_info(&self) -> ModelInfo {
        let snap = self.status(ZONOS3_REV, &ZONOS3_FILES);
        let error = self.error.lock().unwrap().clone();
        let (state, progress) = if snap.ready {
            ("ready", 100)
        } else if snap.downloading {
            let bytes = self
                .inflight
                .load(Ordering::Acquire)
                .max(snap.downloaded_bytes);
            ("downloading", percent(bytes, snap.total_bytes))
        } else if error.is_some() {
            ("error", percent(snap.downloaded_bytes, snap.total_bytes))
        } else {
            ("missing", percent(snap.downloaded_bytes, snap.total_bytes))
        };
        ModelInfo {
            id: ZONOS3_MODEL_ID,
            name: ZONOS3_MODEL_NAME,
            kind: ZONOS3_MODEL_KIND,
            size_bytes: snap.total_bytes,
            recommended: true,
            state,
            progress,
            error,
        }
    }

    fn install_resuming<R: Read>(
        &self,
        rev: &str,
        files: &[ReverbPart],
        mut fetch: impl FnMut(&str, Option<&Range>) -> Result<Response<R>, String>,
        mut emit: impl FnMut(Progress),
    ) -> Result<(), String> {
        let _guard = self
            .download
            .try_lock()
            .map_err(|_| "ZONOS3-Mini download already in progress")?;
        *self.error.lock().unwrap() = None;
        if !Self::is_pinned(rev, files) {
            let msg = format!(
                "Manifest wag {ZONOS3_HF_REPO} nie ma kompletnych rozmiarów i sum SHA-256; pobieranie jest wyłączone."
            );
            self.set_ready_authoritative(false);
            *self.error.lock().unwrap() = Some(msg.clone());
            return Err(msg);
        }
        let result = self.fetch_all(rev, files, &mut fetch, &mut emit);
        self.inflight.store(0, Ordering::Release);
        match &result {
            Ok(()) => self.set_ready_authoritative(true),
            Err(e) if !e.ends_with(CANCELLED) => {
                *self.error.lock().unwrap() = Some(e.clone());
            }
            Err(_) => {}
        }
        result
    }

    fn fetch_all<R: Read>(
        &self,
        rev: &str,
        files: &[ReverbPart],
        fetch: &mut impl FnMut(&str, Option<&Range>) -> Result<Response<R>, String>,
        emit: &mut impl FnMut(Progress),
    ) -> Result<(), String> {
        if self.cancel.load(Ordering::Acquire) {
            return Err(CANCELLED.into());
        }
        fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        let total_bytes: u64 = files.iter().map(|p| p.bytes).sum();
        let mut done = 0u64;
        for part in files {
            if self.cancel.load(Ordering::Acquire) {
                return Err(CANCELLED.into());
            }
            let file = part.name;
            let mut progress = |n| {
                self.inflight.store(done + n, Ordering::Release);
                emit(Progress {
                    downloaded_bytes: done + n,
                    total_bytes,
                });
            };
            if !self.valid(part) {
                if self.cancel.load(Ordering::Acquire) {
                    return Err(CANCELLED.into());
                }
                let url = Self::url_for(rev, part.repo_path);
                reverb_download::transfer(part, &url, &self.dir, &self.cancel, fetch, &mut progress)
                    .map_err(|e| format!("{file}: {e}"))?;
                if let Ok(time) = fs::metadata(self.dir.join(file)).and_then(|m| m.modified()) {
                    self.verified.lock().unwrap().insert(file, time);
                }
            }
            progress(part.bytes);
            done += part.bytes;
        }
        Ok(())
    }
}

pub(crate) fn start_zonos3_download(app: &AppHandle) -> Result<(), String> {
    let model = app.state::<Arc<Zonos3Model>>().inner().clone();
    let Some(guard) = model.try_begin_download() else {
        let p = model.current_progress(&ZONOS3_FILES);
        super::model::emit_download(
            app,
            DownloadEvent {
                model_id: ZONOS3_MODEL_ID,
                downloaded_bytes: p.downloaded_bytes,
                total_bytes: p.total_bytes,
                percent: percent(p.downloaded_bytes, p.total_bytes),
                done: false,
                error: None,
            },
        );
        return Ok(());
    };
    let handle = app.clone();
    let worker_model = Arc::clone(&model);
    thread::Builder::new()
        .name("voice-zonos3-download".into())
        .spawn(move || {
            let client = ureq::AgentBuilder::new()
                .https_only(true)
                .timeout_connect(Duration::from_secs(20))
                .timeout_read(Duration::from_secs(60))
                .build();
            let result = worker_model.install_resuming(
                ZONOS3_REV,
                &ZONOS3_FILES,
                |url, range| {
                    let mut request = client.get(url);
                    if let Some(range) = range {
                        request = request
                            .set("Range", &format!("bytes={}-", range.start))
                            .set("If-Range", &range.etag);
                    }
                    let response = match request.call() {
                        Ok(response) | Err(ureq::Error::Status(_, response)) => response,
                        Err(e) => return Err(format!("Pobieranie ZONOS3-Mini: {e}")),
                    };
                    Ok(Response {
                        status: response.status(),
                        etag: response.header("ETag").map(str::to_string),
                        content_range: response.header("Content-Range").map(str::to_string),
                        body: response.into_reader(),
                    })
                },
                |p| {
                    super::model::emit_download(
                        &handle,
                        DownloadEvent {
                            model_id: ZONOS3_MODEL_ID,
                            downloaded_bytes: p.downloaded_bytes,
                            total_bytes: p.total_bytes,
                            percent: percent(p.downloaded_bytes, p.total_bytes),
                            done: false,
                            error: None,
                        },
                    );
                },
            );
            let snap = worker_model.status(ZONOS3_REV, &ZONOS3_FILES);
            let (downloaded_bytes, error) = match result {
                Ok(()) => (snap.total_bytes, None),
                Err(e) => (snap.downloaded_bytes, Some(e)),
            };
            drop(guard);
            super::model::emit_download(
                &handle,
                DownloadEvent {
                    model_id: ZONOS3_MODEL_ID,
                    downloaded_bytes,
                    total_bytes: snap.total_bytes,
                    percent: percent(downloaded_bytes, snap.total_bytes),
                    done: true,
                    error,
                },
            );
            if downloaded_bytes == snap.total_bytes {
                let tts = handle.state::<super::tts::Tts>();
                tts.clear_zonos3_failed();
                let _ = handle.emit_to("main", "voice://engine", tts.status());
            }
        })
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zonos3_manifest_is_pinned_with_complete_sha256_and_expected_total_size() {
        assert_eq!(
            ZONOS3_FILES.iter().map(|p| p.name).collect::<Vec<_>>(),
            vec!["backbone-ptq-edit.gguf", "zac-keep2.gguf"]
        );
        assert_eq!(ZONOS3_FILES.iter().map(|p| p.bytes).sum::<u64>(), ZONOS3_TOTAL_BYTES);
        assert!(Zonos3Model::is_pinned(ZONOS3_REV, &ZONOS3_FILES));
    }

    #[test]
    fn voice_normalization_defaults_to_piotr() {
        assert_eq!(normalize_voice(""), "piotr");
        assert_eq!(normalize_voice("Piotr"), "piotr");
        assert_eq!(normalize_voice("Marek"), "marek");
        assert_eq!(normalize_voice("anna"), "anna");
        assert_eq!(normalize_voice("KASIA"), "kasia");
        assert_eq!(normalize_voice("unknown"), "piotr");
    }

    #[test]
    fn zonos3_helper_candidates_cover_all_platforms() {
        let dir = Path::new("/opt/desk");
        assert_eq!(
            zonos3_helper_candidates(dir, Some("aarch64-apple-darwin"), false),
            vec![
                dir.join("zonos3-tts-helper"),
                dir.join("zonos3-tts-helper-aarch64-apple-darwin"),
            ]
        );
        assert_eq!(
            zonos3_helper_candidates(dir, Some("x86_64-pc-windows-msvc"), true),
            vec![
                dir.join("zonos3-tts-helper.exe"),
                dir.join("zonos3-tts-helper-x86_64-pc-windows-msvc.exe"),
            ]
        );
        assert_eq!(
            zonos3_helper_candidates(dir, Some("x86_64-unknown-linux-gnu"), false),
            vec![
                dir.join("zonos3-tts-helper"),
                dir.join("zonos3-tts-helper-x86_64-unknown-linux-gnu"),
            ]
        );
    }
}
