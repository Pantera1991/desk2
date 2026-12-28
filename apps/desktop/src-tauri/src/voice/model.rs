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

/// Id the frontend uses for this model (VoiceModelInfo.id).
pub const MODEL_ID: &str = "parakeet";
const MODEL: &str = "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8";
const REV: &str = "47ae16ffe8296c615b38407145d645adf5f9e8c0";

/// Forced-Polish Whisper Large-v3-Turbo INT8 model (MIT, csukuangfj/sherpa-onnx-whisper-turbo, 809M params).
pub const WHISPER_PL_MODEL_ID: &str = "whisper-pl";
const WHISPER_MODEL: &str = "sherpa-onnx-whisper-turbo";
const WHISPER_REV: &str = "2ca6ff69fc878651b770880507669577ac41c2ff";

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

const WHISPER_FILES: [Part; 3] = [
    Part {
        name: "turbo-encoder.int8.onnx",
        bytes: 674_716_297,
        sha256: Some("b02dcdf54f348741e93fe732b67d933c8dcb6735655f710640143081db38878b"),
        gzip: None,
    },
    Part {
        name: "turbo-decoder.int8.onnx",
        bytes: 361_080_764,
        sha256: Some("20accd02388482eb3a46bd615631adfdc85e1eb2c7db9ea3f02a40ffe6b81547"),
        gzip: None,
    },
    Part {
        name: "turbo-tokens.txt",
        bytes: 816_730,
        sha256: None,
        gzip: None,
    },
];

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

const LEGACY_WHISPER_SMALL_DIR: &str = "sherpa-onnx-whisper-small";
const LEGACY_WHISPER_SMALL_FILES: [&str; 3] = [
    "small-encoder.int8.onnx",
    "small-decoder.int8.onnx",
    "small-tokens.txt",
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

// https://huggingface.co/api/models/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8?blobs=true
// Only LFS objects publish a SHA-256. tokens.txt is an ordinary Git blob.
const FILES: [Part; 4] = [
    Part {
        name: "encoder.int8.onnx",
        bytes: 653_312_901,
        sha256: Some("269c3819b33395c9a85b68afa6378d76cb52ccb2f38cb9e657285c23e0a1ebe8"),
        gzip: None,
    },
    Part {
        name: "decoder.int8.onnx",
        bytes: 11_845_274,
        sha256: Some("0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5"),
        gzip: None,
    },
    Part {
        name: "joiner.int8.onnx",
        bytes: 6_355_277,
        sha256: Some("cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98"),
        gzip: None,
    },
    Part {
        name: "tokens.txt",
        bytes: 93_939,
        sha256: None,
        gzip: None,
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

pub struct Model {
    dir: PathBuf,
    download: Mutex<()>,
    // Avoid rehashing 640 MiB on every status poll. Recheck after a restart
    // or a change to the file. Length is checked even on a cache hit.
    verified: Mutex<HashMap<&'static str, SystemTime>>,
    cancel: AtomicBool,
    // Bytes of the running download (finished files plus the current one).
    inflight: AtomicU64,
    error: Mutex<Option<String>>,
}

impl Model {
    pub fn new(support: &Path) -> Self {
        Self::in_dir(support.join("voice").join(MODEL))
    }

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

    pub fn paths(&self) -> [String; 4] {
        FILES.map(|p| self.dir.join(p.name).to_string_lossy().into_owned())
    }

    /// Cheap preflight on the shortcut thread. Full validation runs on a worker.
    pub fn installed(&self) -> bool {
        FILES.iter().all(|p| self.metadata(p).is_some())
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

    fn info(&self, files: &[Part], running: bool) -> VoiceModelStatus {
        let snap = self.status(files);
        let error = self.error.lock().unwrap().clone();
        let (state, progress) = if snap.ready {
            ("ready", 100)
        } else if snap.downloading {
            let bytes = self.inflight.load(Ordering::Acquire).max(snap.downloaded_bytes);
            ("downloading", percent(bytes, snap.total_bytes))
        } else if error.is_some() {
            ("error", percent(snap.downloaded_bytes, snap.total_bytes))
        } else {
            ("missing", percent(snap.downloaded_bytes, snap.total_bytes))
        };
        VoiceModelStatus {
            models: vec![ModelInfo {
                id: MODEL_ID,
                name: "Parakeet TDT v3",
                kind: "rozpoznawanie mowy",
                size_bytes: snap.total_bytes,
                recommended: true,
                state,
                progress,
                error,
            }],
            active_stt_id: snap.ready.then_some(MODEL_ID),
            active_tts_id: None,
            running,
            tts: None,
            stt: None,
            legacy_models_bytes: None,
        }
    }

    /// Asks a running download to stop; the partial temp file is discarded.
    pub fn cancel(&self) {
        self.cancel.store(true, Ordering::Release);
    }

    pub fn ready(&self) -> bool {
        FILES.iter().all(|p| self.valid(p))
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
            .map_err(|_| "Parakeet download already in progress")?;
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

pub struct WhisperModel(Model);

impl WhisperModel {
    pub fn new(support: &Path) -> Self {
        Self(Model::in_dir(support.join("voice").join(WHISPER_MODEL)))
    }

    pub fn paths(&self) -> [String; 3] {
        WHISPER_FILES.map(|p| self.0.dir.join(p.name).to_string_lossy().into_owned())
    }

    pub fn legacy_small_paths(&self) -> Option<[String; 3]> {
        let dir = self.0.dir.parent()?.join(LEGACY_WHISPER_SMALL_DIR);
        let paths = LEGACY_WHISPER_SMALL_FILES.map(|f| dir.join(f));
        if paths.iter().all(|p| p.is_file()) {
            Some(paths.map(|p| p.to_string_lossy().into_owned()))
        } else {
            None
        }
    }

    pub fn turbo_installed(&self) -> bool {
        WHISPER_FILES.iter().all(|p| self.0.metadata(p).is_some())
    }

    pub fn installed(&self) -> bool {
        self.turbo_installed() || self.legacy_small_paths().is_some()
    }

    pub fn ready(&self) -> bool {
        WHISPER_FILES.iter().all(|p| self.0.valid(p))
    }

    pub fn cancel(&self) {
        self.0.cancel();
    }

    #[cfg(test)]
    pub(crate) fn is_cancelled(&self) -> bool {
        self.0.cancel.load(Ordering::Acquire)
    }

    pub fn model_info(&self) -> ModelInfo {
        let snap = self.0.status(&WHISPER_FILES);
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
            id: WHISPER_PL_MODEL_ID,
            name: "Whisper Large-v3-Turbo PL",
            kind: "rozpoznawanie mowy · PL (809M)",
            size_bytes: snap.total_bytes,
            recommended: true,
            state,
            progress,
            error,
        }
    }
}

pub struct TinyAsrModel(Model);

impl TinyAsrModel {
    pub fn new(support: &Path) -> Self {
        Self(Model::in_dir(support.join("voice").join(TINYASR_DIR)))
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

pub struct TinyAsrEnModel(Model);

impl TinyAsrEnModel {
    pub fn new(support: &Path) -> Self {
        Self(Model::in_dir(support.join("voice").join(TINYASR_EN_DIR)))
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
        let mut status = app.state::<Model>().info(&FILES, running);
        let whisper_info = app.state::<WhisperModel>().model_info();
        let tiny_model = app.state::<TinyAsrModel>();
        let tiny_info = tiny_model.model_info();
        let tiny_en_info = app.state::<TinyAsrEnModel>().model_info();
        let legacy_bytes = tiny_model
            .voice_dir()
            .map(legacy_models_bytes)
            .unwrap_or(0);
        let stt_status = app.state::<super::stt::Stt>().status(&app);
        status.active_stt_id = stt_status.active;
        status.stt = Some(stt_status);
        status.legacy_models_bytes = Some(legacy_bytes);
        let piper = app.state::<std::sync::Arc<super::tts::PiperModel>>();
        let piper_info = piper.model_info();
        let reverb = app.state::<std::sync::Arc<super::tts::ReverbModel>>();
        let reverb_info = reverb.model_info();
        let tts = app.state::<super::tts::Tts>().status();
        status.active_tts_id = (tts.engine != "unavailable").then_some(tts.engine);
        status.tts = Some(tts);
        status.models.insert(0, whisper_info);
        status.models.insert(0, tiny_en_info);
        status.models.insert(0, tiny_info);
        status.models.push(piper_info);
        status.models.push(reverb_info);
        status
    })
    .await
    .map_err(|e| e.to_string())
}

/// Starts the download in the background and returns at once. Progress and the
/// outcome arrive on `voice://download` (`done`, `error`).
#[tauri::command]
pub fn voice_model_download(app: AppHandle, model_id: String) -> Result<(), String> {
    if model_id == super::tts::MODEL_ID {
        return super::tts::start_reverb_download(&app);
    }
    if model_id == super::tts::PIPER_MODEL_ID {
        return super::tts::start_piper_download(&app);
    }
    if model_id == WHISPER_PL_MODEL_ID {
        return start_whisper_download(&app);
    }
    if model_id == TINYASR_MODEL_ID {
        return start_tinyasr_download(&app);
    }
    if model_id == TINYASR_EN_MODEL_ID {
        return start_tinyasr_en_download(&app);
    }
    if model_id != MODEL_ID {
        return Err(format!("Nieznany model: {model_id}"));
    }
    if app.state::<Model>().download.try_lock().is_err() {
        return Ok(());
    }
    std::thread::Builder::new()
        .name("voice-download".into())
        .spawn(move || {
            let result = download(&app);
            let model = app.state::<Model>();
            let total_bytes = FILES.iter().map(|p| p.bytes).sum();
            let (downloaded_bytes, error) = match result {
                Ok(()) => (total_bytes, None),
                Err(e) => (model.status(&FILES).downloaded_bytes, Some(e)),
            };
            emit_download(
                &app,
                DownloadEvent {
                    model_id: MODEL_ID,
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

fn start_whisper_download(app: &AppHandle) -> Result<(), String> {
    if app.state::<WhisperModel>().0.download.try_lock().is_err() {
        return Ok(());
    }
    let handle = app.clone();
    std::thread::Builder::new()
        .name("voice-whisper-download".into())
        .spawn(move || {
            let result = download_whisper(&handle);
            let model = handle.state::<WhisperModel>();
            let total_bytes = WHISPER_FILES.iter().map(|p| p.bytes).sum();
            let (downloaded_bytes, error) = match result {
                Ok(()) => (total_bytes, None),
                Err(e) => (model.0.status(&WHISPER_FILES).downloaded_bytes, Some(e)),
            };
            emit_download(
                &handle,
                DownloadEvent {
                    model_id: WHISPER_PL_MODEL_ID,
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

fn download_whisper(app: &AppHandle) -> Result<(), String> {
    let model = app.state::<WhisperModel>();
    let client = ureq::AgentBuilder::new()
        .https_only(true)
        .timeout_connect(Duration::from_secs(20))
        .timeout_read(Duration::from_secs(60))
        .build();
    model.0.install(
        &WHISPER_FILES,
        |name| {
            let url = format!(
                "https://huggingface.co/csukuangfj/{WHISPER_MODEL}/resolve/{WHISPER_REV}/{name}"
            );
            client
                .get(&url)
                .call()
                .map(|r| r.into_reader())
                .map_err(|e| format!("{name}: {e}"))
        },
        |p| {
            emit_download(
                app,
                DownloadEvent {
                    model_id: WHISPER_PL_MODEL_ID,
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
    parakeet: &Model,
    whisper: &WhisperModel,
    tiny: &TinyAsrModel,
    tiny_en: &TinyAsrEnModel,
    reverb: &super::tts::ReverbModel,
    piper: &super::tts::PiperModel,
    model_id: Option<&str>,
) -> Result<(), String> {
    match model_id {
        None => {
            parakeet.cancel();
            whisper.cancel();
            tiny.cancel();
            tiny_en.cancel();
            reverb.cancel();
            piper.cancel();
            Ok(())
        }
        Some(MODEL_ID) => {
            parakeet.cancel();
            Ok(())
        }
        Some(WHISPER_PL_MODEL_ID) => {
            whisper.cancel();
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
    let parakeet = app.state::<Model>();
    let whisper = app.state::<WhisperModel>();
    let tiny = app.state::<TinyAsrModel>();
    let tiny_en = app.state::<TinyAsrEnModel>();
    let reverb = app.state::<std::sync::Arc<super::tts::ReverbModel>>();
    let piper = app.state::<std::sync::Arc<super::tts::PiperModel>>();
    cancel_model(
        parakeet.inner(),
        whisper.inner(),
        tiny.inner(),
        tiny_en.inner(),
        reverb.inner().as_ref(),
        piper.inner().as_ref(),
        model_id.as_deref(),
    )
}

pub(crate) fn emit_download(app: &AppHandle, event: DownloadEvent) {
    let _ = app.emit_to("main", "voice://download", event);
}

fn download(app: &AppHandle) -> Result<(), String> {
    let model = app.state::<Model>();
    let client = ureq::AgentBuilder::new()
        .https_only(true)
        .timeout_connect(Duration::from_secs(20))
        .timeout_read(Duration::from_secs(60))
        .build();
    model.install(
        &FILES,
        |name| {
            let url = format!("https://huggingface.co/csukuangfj/{MODEL}/resolve/{REV}/{name}");
            client
                .get(&url)
                .call()
                .map(|r| r.into_reader())
                .map_err(|e| format!("{name}: {e}"))
        },
        |p| {
            emit_download(
                app,
                DownloadEvent {
                    model_id: MODEL_ID,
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

#[cfg(test)]
mod tests {
    use super::*;
    const SMALL: [Part; 2] = [
        Part {
            name: "encoder",
            bytes: 3,
            sha256: Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"),
            gzip: None,
        },
        Part {
            name: "tokens",
            bytes: 2,
            sha256: None,
            gzip: None,
        },
    ];

    #[test]
    fn status_checks_size_type_and_digest_without_creating_any_files() {
        let tmp = tempfile::tempdir().unwrap();
        let model = Model::new(tmp.path());
        assert!(!model.status(&FILES).ready);
        assert!(!model.dir.exists());
        fs::create_dir_all(&model.dir).unwrap();
        fs::write(model.dir.join("encoder"), b"bad").unwrap();
        fs::write(model.dir.join("tokens"), b"xyz").unwrap();
        assert_eq!(model.status(&SMALL).downloaded_bytes, 0);
        fs::write(model.dir.join("encoder"), b"abc").unwrap();
        assert_eq!(model.status(&SMALL).downloaded_bytes, 3);
        fs::write(model.dir.join("tokens"), b"xy").unwrap();
        assert!(model.status(&SMALL).ready);
        fs::create_dir(model.dir.join("dir")).unwrap();
        assert!(!model.valid(&Part {
            name: "dir",
            bytes: 2,
            sha256: None,
            gzip: None,
        }));
    }

    #[test]
    fn only_verified_files_are_published_and_retries_skip_good_parts() {
        let tmp = tempfile::tempdir().unwrap();
        let model = Model::new(tmp.path());
        for body in ["ab", "abcd", "xyz"] {
            assert!(
                model
                    .install(&SMALL, |_| Ok(body.as_bytes()), |_| {})
                    .is_err()
            );
            assert_eq!(fs::read_dir(&model.dir).unwrap().count(), 0);
        }
        assert!(
            model
                .install(
                    &SMALL,
                    |name| match name {
                        "encoder" => Ok("abc".as_bytes()),
                        _ => Err("offline".to_owned()),
                    },
                    |_| {}
                )
                .is_err()
        );
        let mut events = Vec::new();
        model
            .install(
                &SMALL,
                |name| {
                    assert_eq!(name, "tokens");
                    assert!(model.status(&SMALL).downloading);
                    Ok("xy".as_bytes())
                },
                |p| events.push(p.downloaded_bytes),
            )
            .unwrap();
        assert_eq!(events, vec![3, 3, 5]);
        assert!(Model::new(tmp.path()).status(&SMALL).ready);
    }

    #[test]
    fn cancel_discards_the_partial_file_and_is_not_an_error() {
        let tmp = tempfile::tempdir().unwrap();
        let model = Model::new(tmp.path());
        let result = model.install(
            &SMALL,
            |_| {
                model.cancel();
                Ok("abc".as_bytes())
            },
            |_| {},
        );
        assert!(result.unwrap_err().ends_with(CANCELLED));
        assert_eq!(fs::read_dir(&model.dir).unwrap().count(), 0);
        assert!(model.error.lock().unwrap().is_none());
        // A new download clears the flag.
        model
            .install(
                &SMALL,
                |name| Ok(if name == "tokens" { "xy" } else { "abc" }.as_bytes()),
                |_| {},
            )
            .unwrap();
        assert!(model.status(&SMALL).ready);
    }

    #[test]
    fn failed_download_surfaces_an_error_state() {
        let tmp = tempfile::tempdir().unwrap();
        let model = Model::new(tmp.path());
        assert!(model.install(&SMALL, |_| Ok("zzz".as_bytes()), |_| {}).is_err());
        let info = serde_json::to_value(model.info(&FILES, false)).unwrap();
        assert_eq!(info["models"][0]["state"], "error");
        assert!(info["models"][0]["error"].is_string());
    }

    /// The frontend reads exactly these keys (packages/protocol VoiceModelStatus,
    /// VoiceModelInfo, VoiceDownloadEvent).
    #[test]
    fn payloads_use_the_field_names_the_frontend_reads() {
        let tmp = tempfile::tempdir().unwrap();
        let status = serde_json::to_value(Model::new(tmp.path()).info(&FILES, true)).unwrap();
        let mut keys: Vec<_> = status.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(keys, ["activeSttId", "activeTtsId", "models", "running", "tts"]);
        assert_eq!(status["running"], true);
        assert!(status["activeSttId"].is_null());
        let m = &status["models"][0];
        let mut keys: Vec<_> = m.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(
            keys,
            ["error", "id", "kind", "name", "progress", "recommended", "sizeBytes", "state"]
        );
        assert_eq!(m["id"], MODEL_ID);
        assert_eq!(m["state"], "missing");
        assert_eq!(m["sizeBytes"], FILES.iter().map(|p| p.bytes).sum::<u64>());

        let event = serde_json::to_value(DownloadEvent {
            model_id: MODEL_ID,
            downloaded_bytes: 1,
            total_bytes: 2,
            percent: 50,
            done: false,
            error: None,
        })
        .unwrap();
        let mut keys: Vec<_> = event.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(
            keys,
            ["done", "downloadedBytes", "error", "modelId", "percent", "totalBytes"]
        );
    }

    #[test]
    fn cancel_model_targets_only_requested_model_or_all_when_omitted() {
        let tmp = tempfile::tempdir().unwrap();
        let parakeet = Model::new(tmp.path());
        let whisper = WhisperModel::new(tmp.path());
        let tiny = TinyAsrModel::new(tmp.path());
        let tiny_en = TinyAsrEnModel::new(tmp.path());
        let reverb = super::super::tts::ReverbModel::new(tmp.path());
        let piper = super::super::tts::PiperModel::new(tmp.path());

        cancel_model(&parakeet, &whisper, &tiny, &tiny_en, &reverb, &piper, Some("parakeet")).unwrap();
        assert!(parakeet.cancel.load(Ordering::Acquire));
        assert!(!whisper.is_cancelled());
        assert!(!tiny.is_cancelled());
        assert!(!tiny_en.is_cancelled());

        let parakeet = Model::new(tmp.path());
        let whisper = WhisperModel::new(tmp.path());
        let tiny = TinyAsrModel::new(tmp.path());
        let tiny_en = TinyAsrEnModel::new(tmp.path());
        let reverb = super::super::tts::ReverbModel::new(tmp.path());
        let piper = super::super::tts::PiperModel::new(tmp.path());
        cancel_model(&parakeet, &whisper, &tiny, &tiny_en, &reverb, &piper, Some("tinyasr")).unwrap();
        assert!(tiny.is_cancelled());
        assert!(!tiny_en.is_cancelled());

        let parakeet = Model::new(tmp.path());
        let whisper = WhisperModel::new(tmp.path());
        let tiny = TinyAsrModel::new(tmp.path());
        let tiny_en = TinyAsrEnModel::new(tmp.path());
        let reverb = super::super::tts::ReverbModel::new(tmp.path());
        let piper = super::super::tts::PiperModel::new(tmp.path());
        cancel_model(&parakeet, &whisper, &tiny, &tiny_en, &reverb, &piper, Some("tinyasr-en")).unwrap();
        assert!(!tiny.is_cancelled());
        assert!(tiny_en.is_cancelled());

        let parakeet = Model::new(tmp.path());
        let whisper = WhisperModel::new(tmp.path());
        let tiny = TinyAsrModel::new(tmp.path());
        let tiny_en = TinyAsrEnModel::new(tmp.path());
        let reverb = super::super::tts::ReverbModel::new(tmp.path());
        let piper = super::super::tts::PiperModel::new(tmp.path());
        cancel_model(&parakeet, &whisper, &tiny, &tiny_en, &reverb, &piper, None).unwrap();
        assert!(parakeet.cancel.load(Ordering::Acquire));
        assert!(whisper.is_cancelled());
        assert!(tiny.is_cancelled());
        assert!(tiny_en.is_cancelled());
        assert!(reverb.is_cancelled());
        assert!(piper.is_cancelled());

        assert!(cancel_model(&parakeet, &whisper, &tiny, &tiny_en, &reverb, &piper, Some("unknown")).is_err());
    }
}
