//! Only voice_model_download may use the network. The support directory is
//! independent of the app bundle, so updates don't remove the model.
use flate2::read::GzDecoder;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{self, Read, Seek, Write},
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, SystemTime},
};
use tauri::{AppHandle, Emitter, Manager};
use tempfile::NamedTempFile;

/// Compact Polish/Czech/Slovak TinyASR INT4 model + Silero VAD (GPL-3.0-or-later / MIT),
/// downloaded on demand from pinned upstream commit and unpacked from gzip.
pub const TINYASR_MODEL_ID: &str = "tinyasr";
const TINYASR_DIR: &str = "tinyasr-pl-cs-sk";
/// Second TinyASR language pack for English (also covers Spanish, Italian and Portuguese).
pub const TINYASR_EN_MODEL_ID: &str = "tinyasr-en";
const TINYASR_EN_DIR: &str = "tinyasr-en";
const TINYASR_REV: &str = "39021c5372df3d311c9968583c60331e03ab097b";

/// Old local STT model directories left on disk from versions prior to TinyASR.
/// Never deleted silently; removed only when the owner clicks "Usuń stare modele".
const LEGACY_STT_DIRS: [&str; 3] = [
    "sherpa-onnx-whisper-turbo",
    "sherpa-onnx-whisper-small",
    "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8",
];

struct GzipSource {
    remote_name: &'static str,
    compressed_bytes: u64,
    compressed_sha256: &'static str,
}

struct Part {
    name: &'static str,
    bytes: u64,
    sha256: Option<&'static str>,
    gzip: Option<GzipSource>,
}

const TINYASR_FILES: [Part; 2] = [
    Part {
        name: "pl-cs-sk.tzf",
        bytes: 39_697_123,
        sha256: Some("85fe86f3c4dd21c290d8e564def1b3c0b45c92590a39f17baf3205d16189ca84"),
        gzip: Some(GzipSource {
            remote_name: "pl-cs-sk.tzf.gz",
            compressed_bytes: 31_813_790,
            compressed_sha256: "571550b959e5214de3d8426db75cf108eda63bb532795200c32f0838fbb91849",
        }),
    },
    Part {
        name: "silero_vad.onnx",
        bytes: 2_204_103,
        sha256: Some("f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31"),
        gzip: Some(GzipSource {
            remote_name: "silero_vad.onnx.gz",
            compressed_bytes: 1_936_861,
            compressed_sha256: "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13",
        }),
    },
];

const TINYASR_EN_FILES: [Part; 2] = [
    Part {
        name: "en-es-it-pt.tzf",
        bytes: 36_923_569,
        sha256: Some("93d31b5893148bc52012611ad0075fd84d1b51eee5b32bac8fca39fa1c8afdf3"),
        gzip: Some(GzipSource {
            remote_name: "en-es-it-pt.tzf.gz",
            compressed_bytes: 32_201_841,
            compressed_sha256: "7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20",
        }),
    },
    Part {
        name: "silero_vad.onnx",
        bytes: 2_204_103,
        sha256: Some("f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31"),
        gzip: Some(GzipSource {
            remote_name: "silero_vad.onnx.gz",
            compressed_bytes: 1_936_861,
            compressed_sha256: "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13",
        }),
    },
];

/// What the files on disk say, independent of the frontend's shape.
#[derive(Debug)]
struct Snapshot {
    ready: bool,
    downloading: bool,
    downloaded_bytes: u64,
    total_bytes: u64,
}

/// protocol `VoiceModelInfo`.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub(crate) id: &'static str,
    pub(crate) name: &'static str,
    pub(crate) kind: &'static str,
    pub(crate) size_bytes: u64,
    pub(crate) recommended: bool,
    pub(crate) state: &'static str,
    /// 0..100
    pub(crate) progress: u8,
    pub(crate) error: Option<String>,
}

/// protocol `VoiceModelStatus`.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct VoiceModelStatus {
    models: Vec<ModelInfo>,
    active_stt_id: Option<&'static str>,
    active_tts_id: Option<&'static str>,
    running: bool,
    tts: Option<super::tts::EngineStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    stt: Option<super::stt::SttEngineStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    legacy_models_bytes: Option<u64>,
}

/// protocol `VoiceDownloadEvent`, emitted on `voice://download`.
#[derive(Clone, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DownloadEvent {
    pub(crate) model_id: &'static str,
    pub(crate) downloaded_bytes: u64,
    pub(crate) total_bytes: u64,
    /// 0..100
    pub(crate) percent: u8,
    pub(crate) done: bool,
    pub(crate) error: Option<String>,
}

pub(crate) struct Progress {
    pub(crate) downloaded_bytes: u64,
    pub(crate) total_bytes: u64,
}

pub(crate) fn percent(done: u64, total: u64) -> u8 {
    if total == 0 {
        return 0;
    }
    (done.min(total) * 100 / total) as u8
}

/// Aborts a transfer between reads once the user cancels.
pub(crate) struct Cancellable<'a, R>(pub(crate) R, pub(crate) &'a AtomicBool);

impl<R: Read> Read for Cancellable<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.1.load(Ordering::Acquire) {
            return Err(io::Error::other(CANCELLED));
        }
        self.0.read(buf)
    }
}

const CANCELLED: &str = "Pobieranie przerwano";

struct PartStore {
    dir: PathBuf,
    download: Mutex<()>,
    // Avoid rehashing model files on every status poll; recheck after a restart or mtime change.
    verified: Mutex<HashMap<&'static str, SystemTime>>,
    cancel: AtomicBool,
    inflight: AtomicU64,
    error: Mutex<Option<String>>,
}

impl PartStore {
    fn in_dir(dir: PathBuf) -> Self {
        Self {
            dir,
            download: Mutex::new(()),
            verified: Mutex::default(),
            cancel: AtomicBool::new(false),
            inflight: AtomicU64::new(0),
            error: Mutex::default(),
        }
    }

    fn metadata(&self, part: &Part) -> Option<fs::Metadata> {
        self.dir
            .join(part.name)
            .symlink_metadata()
            .ok()
            .filter(|m| m.is_file() && m.len() == part.bytes)
    }

    fn valid(&self, part: &Part) -> bool {
        let Some(meta) = self.metadata(part) else {
            return false;
        };
        if part.sha256.is_none() {
            return true;
        }
        let modified = meta.modified().ok();
        if modified.is_some() && self.verified.lock().unwrap().get(part.name).copied() == modified {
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

    fn status(&self, files: &[Part]) -> Snapshot {
        let downloaded_bytes = files
            .iter()
            .filter(|p| self.valid(p))
            .map(Part::download_bytes)
            .sum();
        let total_bytes = files.iter().map(Part::download_bytes).sum();
        Snapshot {
            ready: downloaded_bytes == total_bytes,
            downloading: self.download.try_lock().is_err(),
            downloaded_bytes,
            total_bytes,
        }
    }

    fn cancel(&self) {
        self.cancel.store(true, Ordering::Release);
    }

    fn install<R: Read>(
        &self,
        files: &[Part],
        mut fetch: impl FnMut(&str) -> Result<R, String>,
        mut emit: impl FnMut(Progress),
    ) -> Result<(), String> {
        let _guard = self
            .download
            .try_lock()
            .map_err(|_| "TinyASR download already in progress")?;
        self.cancel.store(false, Ordering::Release);
        *self.error.lock().unwrap() = None;
        let result = self.fetch_all(files, &mut fetch, &mut emit);
        self.inflight.store(0, Ordering::Release);
        if let Err(e) = &result
            && !e.ends_with(CANCELLED)
        {
            *self.error.lock().unwrap() = Some(e.clone());
        }
        result
    }

    fn fetch_all<R: Read>(
        &self,
        files: &[Part],
        fetch: &mut impl FnMut(&str) -> Result<R, String>,
        emit: &mut impl FnMut(Progress),
    ) -> Result<(), String> {
        fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        let total_bytes = files.iter().map(Part::download_bytes).sum();
        let mut done = 0;
        for part in files {
            let file = part.name;
            let part_bytes = part.download_bytes();
            let mut progress = |n| {
                self.inflight.store(done + n, Ordering::Release);
                emit(Progress {
                    downloaded_bytes: done + n,
                    total_bytes,
                })
            };
            if !self.valid(part) {
                progress(0);
                let body = fetch(part.remote_name())?;
                let mut tmp = NamedTempFile::new_in(&self.dir).map_err(|e| e.to_string())?;
                if part.gzip.is_some() {
                    let mut gz_tmp =
                        NamedTempFile::new_in(&self.dir).map_err(|e| e.to_string())?;
                    part.copy_verified_compressed(
                        Cancellable(body, &self.cancel),
                        &mut gz_tmp,
                        &mut progress,
                    )
                    .map_err(|e| format!("{}: {e}", part.remote_name()))?;
                    gz_tmp
                        .as_file_mut()
                        .seek(io::SeekFrom::Start(0))
                        .map_err(|e| format!("{file}: {e}"))?;
                    let decoder = GzDecoder::new(Cancellable(gz_tmp.as_file(), &self.cancel));
                    part.copy_verified(decoder, &mut tmp, |_| {})
                        .map_err(|e| format!("{file}: {e}"))?;
                } else {
                    part.copy_verified(Cancellable(body, &self.cancel), &mut tmp, &mut progress)
                        .map_err(|e| format!("{file}: {e}"))?;
                }
                let saved = tmp
                    .persist(self.dir.join(file))
                    .map_err(|e| e.to_string())?;
                if let Ok(time) = saved.metadata().and_then(|m| m.modified()) {
                    self.verified.lock().unwrap().insert(file, time);
                }
            }
            progress(part_bytes);
            done += part_bytes;
        }
        Ok(())
    }
}

impl Part {
    fn download_bytes(&self) -> u64 {
        self.gzip
            .as_ref()
            .map_or(self.bytes, |gz| gz.compressed_bytes)
    }

    fn remote_name(&self) -> &'static str {
        self.gzip.as_ref().map_or(self.name, |gz| gz.remote_name)
    }

    fn copy_verified_compressed(
        &self,
        mut src: impl Read,
        mut dst: impl Write,
        mut progress: impl FnMut(u64),
    ) -> io::Result<()> {
        let gz = self
            .gzip
            .as_ref()
            .ok_or_else(|| io::Error::other("missing gzip source metadata"))?;
        let mut buf = vec![0; 128 * 1024];
        let mut hash = Sha256::new();
        let mut len = 0;
        let mut reported = 0;
        loop {
            let n = src.read(&mut buf)?;
            if n == 0 {
                break;
            }
            len += n as u64;
            if len > gz.compressed_bytes {
                return Err(io::Error::other("exceeds published size"));
            }
            hash.update(&buf[..n]);
            dst.write_all(&buf[..n])?;
            if len - reported >= 256 * 1024 && len < gz.compressed_bytes {
                progress(len);
                reported = len;
            }
        }
        if len != gz.compressed_bytes {
            return Err(io::Error::other(format!(
                "expected {} bytes, got {len}",
                gz.compressed_bytes
            )));
        }
        if format!("{:x}", hash.finalize()) != gz.compressed_sha256 {
            return Err(io::Error::other("SHA-256 mismatch"));
        }
        dst.flush()?;
        Ok(())
    }

    fn copy_verified(
        &self,
        mut src: impl Read,
        mut dst: impl Write,
        mut progress: impl FnMut(u64),
    ) -> io::Result<()> {
        let mut buf = vec![0; 128 * 1024];
        let mut hash = Sha256::new();
        let mut len = 0;
        let mut reported = 0;
        loop {
            let n = src.read(&mut buf)?;
            if n == 0 {
                break;
            }
            len += n as u64;
            if len > self.bytes {
                return Err(io::Error::other("exceeds published size"));
            }
            hash.update(&buf[..n]);
            dst.write_all(&buf[..n])?;
            if len - reported >= 1024 * 1024 && len < self.bytes {
                progress(len);
                reported = len;
            }
        }
        if len != self.bytes {
            return Err(io::Error::other(format!(
                "expected {} bytes, got {len}",
                self.bytes
            )));
        }
        if let Some(expected) = self.sha256
            && format!("{:x}", hash.finalize()) != expected
        {
            return Err(io::Error::other("SHA-256 mismatch"));
        }
        Ok(())
    }
}

pub struct TinyAsrModel(PartStore);

impl TinyAsrModel {
    pub fn new(support: &Path) -> Self {
        Self(PartStore::in_dir(support.join("voice").join(TINYASR_DIR)))
    }

    pub fn dir(&self) -> &Path {
        &self.0.dir
    }

    pub fn voice_dir(&self) -> Option<&Path> {
        self.0.dir.parent()
    }

    pub fn installed(&self) -> bool {
        TINYASR_FILES.iter().all(|p| self.0.metadata(p).is_some())
    }

    pub fn ready(&self) -> bool {
        TINYASR_FILES.iter().all(|p| self.0.valid(p))
    }

    pub fn downloading_percent(&self) -> Option<u8> {
        if self.0.download.try_lock().is_ok() {
            return None;
        }
        let total = TINYASR_FILES.iter().map(Part::download_bytes).sum();
        let bytes = self.0.inflight.load(Ordering::Acquire);
        Some(percent(bytes, total))
    }

    pub fn last_error(&self) -> Option<String> {
        self.0.error.lock().unwrap().clone()
    }

    pub fn cancel(&self) {
        self.0.cancel();
    }

    #[cfg(test)]
    pub(crate) fn is_cancelled(&self) -> bool {
        self.0.cancel.load(Ordering::Acquire)
    }

    pub fn model_info(&self) -> ModelInfo {
        let snap = self.0.status(&TINYASR_FILES);
        let error = self.0.error.lock().unwrap().clone();
        let (state, progress) = if snap.ready {
            ("ready", 100)
        } else if snap.downloading {
            let bytes = self
                .0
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
            id: TINYASR_MODEL_ID,
            name: "TinyASR Polski (pl/cs/sk)",
            kind: "rozpoznawanie mowy · PL/CS/SK · GPL-3.0",
            size_bytes: snap.total_bytes,
            recommended: true,
            state,
            progress,
            error,
        }
    }
}

pub struct TinyAsrEnModel(PartStore);

impl TinyAsrEnModel {
    pub fn new(support: &Path) -> Self {
        Self(PartStore::in_dir(support.join("voice").join(TINYASR_EN_DIR)))
    }

    pub fn dir(&self) -> &Path {
        &self.0.dir
    }

    pub fn installed(&self) -> bool {
        TINYASR_EN_FILES.iter().all(|p| self.0.metadata(p).is_some())
    }

    pub fn ready(&self) -> bool {
        TINYASR_EN_FILES.iter().all(|p| self.0.valid(p))
    }

    pub fn downloading_percent(&self) -> Option<u8> {
        if self.0.download.try_lock().is_ok() {
            return None;
        }
        let total = TINYASR_EN_FILES.iter().map(Part::download_bytes).sum();
        let bytes = self.0.inflight.load(Ordering::Acquire);
        Some(percent(bytes, total))
    }

    pub fn last_error(&self) -> Option<String> {
        self.0.error.lock().unwrap().clone()
    }

    pub fn cancel(&self) {
        self.0.cancel();
    }

    #[cfg(test)]
    pub(crate) fn is_cancelled(&self) -> bool {
        self.0.cancel.load(Ordering::Acquire)
    }

    pub fn model_info(&self) -> ModelInfo {
        let snap = self.0.status(&TINYASR_EN_FILES);
        let error = self.0.error.lock().unwrap().clone();
        let (state, progress) = if snap.ready {
            ("ready", 100)
        } else if snap.downloading {
            let bytes = self
                .0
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
            id: TINYASR_EN_MODEL_ID,
            name: "TinyASR English (en/es/it/pt)",
            kind: "rozpoznawanie mowy · EN/ES/IT/PT · GPL-3.0",
            size_bytes: snap.total_bytes,
            recommended: false,
            state,
            progress,
            error,
        }
    }
}

fn dir_size_bytes(dir: &Path) -> u64 {
    let Ok(meta) = fs::symlink_metadata(dir) else {
        return 0;
    };
    if !meta.file_type().is_dir() {
        return 0;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    let mut total = 0u64;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(m) = fs::symlink_metadata(&path) else {
            continue;
        };
        if m.file_type().is_file() {
            total = total.saturating_add(m.len());
        } else if m.file_type().is_dir() {
            total = total.saturating_add(dir_size_bytes(&path));
        }
    }
    total
}

/// Disk space used by old Whisper/Parakeet model directories under `<support>/voice`.
pub(crate) fn legacy_models_bytes(voice_dir: &Path) -> u64 {
    LEGACY_STT_DIRS
        .iter()
        .map(|name| dir_size_bytes(&voice_dir.join(name)))
        .sum()
}

/// Deletes only the known legacy Whisper/Parakeet directories under `<support>/voice`.
/// Returns total bytes freed.
fn remove_legacy_dirs(voice_dir: &Path) -> Result<u64, String> {
    let mut freed = 0u64;
    for name in LEGACY_STT_DIRS {
        let path = voice_dir.join(name);
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.file_type().is_dir() {
            continue;
        }
        let size = dir_size_bytes(&path);
        fs::remove_dir_all(&path).map_err(|e| format!("{name}: {e}"))?;
        freed = freed.saturating_add(size);
    }
    Ok(freed)
}

#[tauri::command]
pub async fn voice_remove_legacy_models(app: AppHandle) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let voice_dir = app
            .state::<TinyAsrModel>()
            .voice_dir()
            .map(Path::to_path_buf)
            .ok_or_else(|| "Brak folderu modeli głosu".to_string())?;
        remove_legacy_dirs(&voice_dir)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn voice_model_status(app: AppHandle) -> Result<VoiceModelStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let running = super::running(&app);
        let tiny_model = app.state::<TinyAsrModel>();
        let tiny_info = tiny_model.model_info();
        let tiny_en_info = app.state::<TinyAsrEnModel>().model_info();
        let legacy_bytes = tiny_model.voice_dir().map(legacy_models_bytes).unwrap_or(0);
        let stt_status = app.state::<super::stt::Stt>().status(&app);
        let zonos3 = app.state::<std::sync::Arc<super::zonos3_model::Zonos3Model>>();
        let zonos3_info = zonos3.model_info();
        let piper = app.state::<std::sync::Arc<super::tts::PiperModel>>();
        let piper_info = piper.model_info();
        let reverb = app.state::<std::sync::Arc<super::tts::ReverbModel>>();
        let reverb_info = reverb.model_info();
        let tts = app.state::<super::tts::Tts>().status();
        VoiceModelStatus {
            models: vec![tiny_info, tiny_en_info, zonos3_info, piper_info, reverb_info],
            active_stt_id: stt_status.active,
            active_tts_id: (tts.engine != "unavailable").then_some(tts.engine),
            running,
            tts: Some(tts),
            stt: Some(stt_status),
            legacy_models_bytes: Some(legacy_bytes),
        }
    })
    .await
    .map_err(|e| e.to_string())
}

/// Starts the download in the background and returns at once. Progress and the
/// outcome arrive on `voice://download` (`done`, `error`).
#[tauri::command]
pub fn voice_model_download(app: AppHandle, model_id: String) -> Result<(), String> {
    if model_id == super::zonos3_model::ZONOS3_MODEL_ID {
        return super::zonos3_model::start_zonos3_download(&app);
    }
    if model_id == super::tts::MODEL_ID {
        return super::tts::start_reverb_download(&app);
    }
    if model_id == super::tts::PIPER_MODEL_ID {
        return super::tts::start_piper_download(&app);
    }
    if model_id == TINYASR_MODEL_ID {
        return start_tinyasr_download(&app);
    }
    if model_id == TINYASR_EN_MODEL_ID {
        return start_tinyasr_en_download(&app);
    }
    Err(format!("Nieznany model: {model_id}"))
}

pub(crate) fn start_tinyasr_download(app: &AppHandle) -> Result<(), String> {
    if app.state::<TinyAsrModel>().0.download.try_lock().is_err() {
        return Ok(());
    }
    let handle = app.clone();
    std::thread::Builder::new()
        .name("voice-tinyasr-download".into())
        .spawn(move || {
            let result = download_tinyasr(&handle);
            let model = handle.state::<TinyAsrModel>();
            let total_bytes = TINYASR_FILES.iter().map(Part::download_bytes).sum();
            let (downloaded_bytes, error) = match result {
                Ok(()) => (total_bytes, None),
                Err(e) => (model.0.status(&TINYASR_FILES).downloaded_bytes, Some(e)),
            };
            emit_download(
                &handle,
                DownloadEvent {
                    model_id: TINYASR_MODEL_ID,
                    downloaded_bytes,
                    total_bytes,
                    percent: percent(downloaded_bytes, total_bytes),
                    done: true,
                    error,
                },
            );
        })
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn download_tinyasr(app: &AppHandle) -> Result<(), String> {
    let model = app.state::<TinyAsrModel>();
    let client = ureq::AgentBuilder::new()
        .https_only(true)
        .timeout_connect(Duration::from_secs(20))
        .timeout_read(Duration::from_secs(60))
        .build();
    model.0.install(
        &TINYASR_FILES,
        |remote_name| {
            let url = format!(
                "https://raw.githubusercontent.com/dkaraush/tinyasr/{TINYASR_REV}/models/{remote_name}"
            );
            client
                .get(&url)
                .call()
                .map(|r| r.into_reader())
                .map_err(|e| format!("{remote_name}: {e}"))
        },
        |p| {
            emit_download(
                app,
                DownloadEvent {
                    model_id: TINYASR_MODEL_ID,
                    downloaded_bytes: p.downloaded_bytes,
                    total_bytes: p.total_bytes,
                    percent: percent(p.downloaded_bytes, p.total_bytes),
                    done: false,
                    error: None,
                },
            )
        },
    )
}

pub(crate) fn start_tinyasr_en_download(app: &AppHandle) -> Result<(), String> {
    if app.state::<TinyAsrEnModel>().0.download.try_lock().is_err() {
        return Ok(());
    }
    let handle = app.clone();
    std::thread::Builder::new()
        .name("voice-tinyasr-en-download".into())
        .spawn(move || {
            let result = download_tinyasr_en(&handle);
            let model = handle.state::<TinyAsrEnModel>();
            let total_bytes = TINYASR_EN_FILES.iter().map(Part::download_bytes).sum();
            let (downloaded_bytes, error) = match result {
                Ok(()) => (total_bytes, None),
                Err(e) => (model.0.status(&TINYASR_EN_FILES).downloaded_bytes, Some(e)),
            };
            emit_download(
                &handle,
                DownloadEvent {
                    model_id: TINYASR_EN_MODEL_ID,
                    downloaded_bytes,
                    total_bytes,
                    percent: percent(downloaded_bytes, total_bytes),
                    done: true,
                    error,
                },
            );
        })
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn download_tinyasr_en(app: &AppHandle) -> Result<(), String> {
    let model = app.state::<TinyAsrEnModel>();
    let client = ureq::AgentBuilder::new()
        .https_only(true)
        .timeout_connect(Duration::from_secs(20))
        .timeout_read(Duration::from_secs(60))
        .build();
    model.0.install(
        &TINYASR_EN_FILES,
        |remote_name| {
            let url = format!(
                "https://raw.githubusercontent.com/dkaraush/tinyasr/{TINYASR_REV}/models/{remote_name}"
            );
            client
                .get(&url)
                .call()
                .map(|r| r.into_reader())
                .map_err(|e| format!("{remote_name}: {e}"))
        },
        |p| {
            emit_download(
                app,
                DownloadEvent {
                    model_id: TINYASR_EN_MODEL_ID,
                    downloaded_bytes: p.downloaded_bytes,
                    total_bytes: p.total_bytes,
                    percent: percent(p.downloaded_bytes, p.total_bytes),
                    done: false,
                    error: None,
                },
            )
        },
    )
}

pub(crate) fn cancel_model(
    tiny: &TinyAsrModel,
    tiny_en: &TinyAsrEnModel,
    zonos3: &super::zonos3_model::Zonos3Model,
    reverb: &super::tts::ReverbModel,
    piper: &super::tts::PiperModel,
    model_id: Option<&str>,
) -> Result<(), String> {
    match model_id {
        None => {
            tiny.cancel();
            tiny_en.cancel();
            zonos3.cancel();
            reverb.cancel();
            piper.cancel();
            Ok(())
        }
        Some(TINYASR_MODEL_ID) => {
            tiny.cancel();
            Ok(())
        }
        Some(TINYASR_EN_MODEL_ID) => {
            tiny_en.cancel();
            Ok(())
        }
        Some(super::zonos3_model::ZONOS3_MODEL_ID) => {
            zonos3.cancel();
            Ok(())
        }
        Some(super::tts::MODEL_ID) => {
            reverb.cancel();
            Ok(())
        }
        Some(super::tts::PIPER_MODEL_ID) => {
            piper.cancel();
            Ok(())
        }
        Some(other) => Err(format!("Nieznany model: {other}")),
    }
}

#[tauri::command]
pub fn voice_model_cancel(app: AppHandle, model_id: Option<String>) -> Result<(), String> {
    let tiny = app.state::<TinyAsrModel>();
    let tiny_en = app.state::<TinyAsrEnModel>();
    let zonos3 = app.state::<std::sync::Arc<super::zonos3_model::Zonos3Model>>();
    let reverb = app.state::<std::sync::Arc<super::tts::ReverbModel>>();
    let piper = app.state::<std::sync::Arc<super::tts::PiperModel>>();
    cancel_model(
        tiny.inner(),
        tiny_en.inner(),
        zonos3.inner().as_ref(),
        reverb.inner().as_ref(),
        piper.inner().as_ref(),
        model_id.as_deref(),
    )
}

pub(crate) fn emit_download(app: &AppHandle, event: DownloadEvent) {
    let _ = app.emit_to("main", "voice://download", event);
}

#[cfg(test)]
mod tests {
    use super::*;
    const SMALL: [Part; 2] = [
        Part {
            name: "model.tzf",
            bytes: 3,
            sha256: Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"),
            gzip: None,
        },
        Part {
            name: "vad.onnx",
            bytes: 2,
            sha256: None,
            gzip: None,
        },
    ];

    #[test]
    fn status_checks_size_type_and_digest_without_creating_any_files() {
        let tmp = tempfile::tempdir().unwrap();
        let store = PartStore::in_dir(tmp.path().join("voice").join(TINYASR_DIR));
        assert!(!store.status(&TINYASR_FILES).ready);
        assert!(!store.dir.exists());
        fs::create_dir_all(&store.dir).unwrap();
        fs::write(store.dir.join("model.tzf"), b"bad").unwrap();
        fs::write(store.dir.join("vad.onnx"), b"xyz").unwrap();
        assert_eq!(store.status(&SMALL).downloaded_bytes, 0);
        fs::write(store.dir.join("model.tzf"), b"abc").unwrap();
        assert_eq!(store.status(&SMALL).downloaded_bytes, 3);
        fs::write(store.dir.join("vad.onnx"), b"xy").unwrap();
        assert!(store.status(&SMALL).ready);
        fs::create_dir(store.dir.join("dir")).unwrap();
        assert!(!store.valid(&Part {
            name: "dir",
            bytes: 2,
            sha256: None,
            gzip: None,
        }));
    }

    #[test]
    fn only_verified_files_are_published_and_retries_skip_good_parts() {
        let tmp = tempfile::tempdir().unwrap();
        let store = PartStore::in_dir(tmp.path().join("voice").join(TINYASR_DIR));
        for body in ["ab", "abcd", "xyz"] {
            assert!(store.install(&SMALL, |_| Ok(body.as_bytes()), |_| {}).is_err());
            assert_eq!(fs::read_dir(&store.dir).unwrap().count(), 0);
        }
        assert!(
            store
                .install(
                    &SMALL,
                    |name| match name {
                        "model.tzf" => Ok("abc".as_bytes()),
                        _ => Err("offline".to_owned()),
                    },
                    |_| {}
                )
                .is_err()
        );
        let mut events = Vec::new();
        store
            .install(
                &SMALL,
                |name| {
                    assert_eq!(name, "vad.onnx");
                    assert!(store.status(&SMALL).downloading);
                    Ok("xy".as_bytes())
                },
                |p| events.push(p.downloaded_bytes),
            )
            .unwrap();
        assert_eq!(events, vec![3, 3, 5]);
        assert!(
            PartStore::in_dir(tmp.path().join("voice").join(TINYASR_DIR))
                .status(&SMALL)
                .ready
        );
    }

    #[test]
    fn cancel_discards_the_partial_file_and_is_not_an_error() {
        let tmp = tempfile::tempdir().unwrap();
        let store = PartStore::in_dir(tmp.path().join("voice").join(TINYASR_DIR));
        let result = store.install(
            &SMALL,
            |_| {
                store.cancel();
                Ok("abc".as_bytes())
            },
            |_| {},
        );
        assert!(result.unwrap_err().ends_with(CANCELLED));
        assert_eq!(fs::read_dir(&store.dir).unwrap().count(), 0);
        assert!(store.error.lock().unwrap().is_none());
        store
            .install(
                &SMALL,
                |name| Ok(if name == "vad.onnx" { "xy" } else { "abc" }.as_bytes()),
                |_| {},
            )
            .unwrap();
        assert!(store.status(&SMALL).ready);
    }

    #[test]
    fn legacy_cleanup_removes_only_known_old_dirs_and_leaves_tinyasr_untouched() {
        let tmp = tempfile::tempdir().unwrap();
        let voice = tmp.path().join("voice");
        let old = voice.join("sherpa-onnx-whisper-turbo");
        let tiny = voice.join(TINYASR_DIR);
        fs::create_dir_all(&old).unwrap();
        fs::create_dir_all(&tiny).unwrap();
        fs::write(old.join("weights.onnx"), b"1234567890").unwrap();
        fs::write(tiny.join("pl-cs-sk.tzf"), b"keep").unwrap();
        assert_eq!(legacy_models_bytes(&voice), 10);
        let freed = remove_legacy_dirs(&voice).unwrap();
        assert_eq!(freed, 10);
        assert_eq!(legacy_models_bytes(&voice), 0);
        assert!(!old.exists());
        assert_eq!(fs::read(tiny.join("pl-cs-sk.tzf")).unwrap(), b"keep");
    }

    #[test]
    fn cancel_model_targets_only_requested_model_or_all_when_omitted() {
        let tmp = tempfile::tempdir().unwrap();
        let tiny = TinyAsrModel::new(tmp.path());
        let tiny_en = TinyAsrEnModel::new(tmp.path());
        let zonos3 = super::super::zonos3_model::Zonos3Model::new(tmp.path());
        let reverb = super::super::tts::ReverbModel::new(tmp.path());
        let piper = super::super::tts::PiperModel::new(tmp.path());

        cancel_model(&tiny, &tiny_en, &zonos3, &reverb, &piper, Some("tinyasr")).unwrap();
        assert!(tiny.is_cancelled());
        assert!(!tiny_en.is_cancelled());
        assert!(!zonos3.is_cancelled());
        assert!(!reverb.is_cancelled());
        assert!(!piper.is_cancelled());

        let tiny = TinyAsrModel::new(tmp.path());
        let tiny_en = TinyAsrEnModel::new(tmp.path());
        let zonos3 = super::super::zonos3_model::Zonos3Model::new(tmp.path());
        let reverb = super::super::tts::ReverbModel::new(tmp.path());
        let piper = super::super::tts::PiperModel::new(tmp.path());
        cancel_model(&tiny, &tiny_en, &zonos3, &reverb, &piper, Some("zonos3")).unwrap();
        assert!(!tiny.is_cancelled());
        assert!(zonos3.is_cancelled());

        let tiny = TinyAsrModel::new(tmp.path());
        let tiny_en = TinyAsrEnModel::new(tmp.path());
        let zonos3 = super::super::zonos3_model::Zonos3Model::new(tmp.path());
        let reverb = super::super::tts::ReverbModel::new(tmp.path());
        let piper = super::super::tts::PiperModel::new(tmp.path());
        cancel_model(&tiny, &tiny_en, &zonos3, &reverb, &piper, Some("tinyasr-en")).unwrap();
        assert!(!tiny.is_cancelled());
        assert!(tiny_en.is_cancelled());

        let tiny = TinyAsrModel::new(tmp.path());
        let tiny_en = TinyAsrEnModel::new(tmp.path());
        let zonos3 = super::super::zonos3_model::Zonos3Model::new(tmp.path());
        let reverb = super::super::tts::ReverbModel::new(tmp.path());
        let piper = super::super::tts::PiperModel::new(tmp.path());
        cancel_model(&tiny, &tiny_en, &zonos3, &reverb, &piper, None).unwrap();
        assert!(tiny.is_cancelled());
        assert!(tiny_en.is_cancelled());
        assert!(zonos3.is_cancelled());
        assert!(reverb.is_cancelled());
        assert!(piper.is_cancelled());

        assert!(cancel_model(&tiny, &tiny_en, &zonos3, &reverb, &piper, Some("whisper-pl")).is_err());
        assert!(cancel_model(&tiny, &tiny_en, &zonos3, &reverb, &piper, Some("parakeet")).is_err());
    }
}
