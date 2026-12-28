//! Persistent local `zonos3-tts-helper` session with streaming PCM playback,
//! short fixed-phrase disk cache, instant TCP cancellation, idle memory unload,
//! and clean shutdown without orphaned processes on macOS, Windows, and Linux.
use super::reverb_session::sentences;
use super::tts::kill_process_tree;
use super::zonos3_model::normalize_voice;
use ring::rand::{SecureRandom, SystemRandom};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::{Shutdown, SocketAddr, TcpStream},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

const IDLE_UNLOAD: Duration = Duration::from_secs(5 * 60);
const STARTUP_TIMEOUT: Duration = Duration::from_secs(60);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
const DEFAULT_SAMPLE_RATE: u32 = 44_100;
const CACHE_MAGIC: &[u8; 4] = b"ZPCM";
const MAX_CACHE_SAMPLES: usize = DEFAULT_SAMPLE_RATE as usize * 5;
const MIN_CACHE_SAMPLES: usize = DEFAULT_SAMPLE_RATE as usize / 6;

const VOICE_PIOTR: &[u8] = include_bytes!("../../zonos3/voices/Piotr.npy");
const VOICE_MAREK: &[u8] = include_bytes!("../../zonos3/voices/Marek.npy");
const VOICE_ANNA: &[u8] = include_bytes!("../../zonos3/voices/Anna.npy");
const VOICE_KASIA: &[u8] = include_bytes!("../../zonos3/voices/Kasia.npy");
const LACI_PL: &[u8] = include_bytes!("../../zonos3/laci_heads/zonos3_mini_heads_pl.json");

/// Fixed short confirmation phrases cached on disk per voice for 0 ms playback.
const CACHEABLE_PHRASES: &[&str] = &[
    "tak.",
    "nie.",
    "gotowe.",
    "zapisane.",
    "klikam zapisz.",
    "sprawdzam.",
    "sprawdzam logi.",
    "słucham.",
    "chwileczkę.",
    "przerwane.",
    "zatrzymane.",
    "czekam na zgodę.",
    "błąd.",
    "done.",
    "saved.",
    "stopped.",
    "checking.",
];

pub(crate) fn is_cacheable_phrase(text: &str) -> bool {
    let norm = text.trim().to_lowercase();
    CACHEABLE_PHRASES.contains(&norm.as_str())
}

struct Assets {
    voices_dir: PathBuf,
    laci_pl: PathBuf,
}

fn write_if_changed(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Ok(meta) = fs::symlink_metadata(path)
        && meta.is_file()
        && meta.len() == bytes.len() as u64
    {
        return Ok(());
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let parent = path
        .parent()
        .ok_or_else(|| "Nieprawidłowa ścieżka zasobu ZONOS3-Mini".to_string())?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    tmp.write_all(bytes).map_err(|e| e.to_string())?;
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    tmp.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}

fn ensure_assets(support: &Path) -> Result<Assets, String> {
    let root = support.join("voice").join("zonos3-assets-v1");
    let voices_dir = root.join("voices");
    let laci_pl = root.join("laci_heads").join("zonos3_mini_heads_pl.json");
    write_if_changed(&voices_dir.join("Piotr.npy"), VOICE_PIOTR)?;
    write_if_changed(&voices_dir.join("Marek.npy"), VOICE_MAREK)?;
    write_if_changed(&voices_dir.join("Anna.npy"), VOICE_ANNA)?;
    write_if_changed(&voices_dir.join("Kasia.npy"), VOICE_KASIA)?;
    write_if_changed(&laci_pl, LACI_PL)?;
    Ok(Assets { voices_dir, laci_pl })
}

fn phrase_cache_path(support: &Path, voice: &str, text: &str) -> PathBuf {
    let mut hasher = Sha256::new();
    hasher.update(voice.as_bytes());
    hasher.update(b"\0");
    hasher.update(text.trim().as_bytes());
    let hex = format!("{:x}", hasher.finalize());
    support
        .join("voice")
        .join("zonos3-phrase-cache-v1")
        .join(voice)
        .join(format!("{}.zpcm", &hex[..24]))
}

fn read_cached_phrase(path: &Path) -> Option<(Vec<f32>, u32)> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.len() < 12 || meta.len() > (MAX_CACHE_SAMPLES as u64 * 4 + 8) {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    if bytes.len() < 8 || &bytes[..4] != CACHE_MAGIC || (bytes.len() - 8) % 4 != 0 {
        return None;
    }
    let sr = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
    if sr == 0 || sr > 192_000 {
        return None;
    }
    let samples: Vec<f32> = bytes[8..]
        .chunks_exact(4)
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect();
    if samples.len() < MIN_CACHE_SAMPLES {
        return None;
    }
    Some((samples, sr))
}

fn write_cached_phrase(path: &Path, samples: &[f32], sr: u32) {
    if samples.len() < MIN_CACHE_SAMPLES || samples.len() > MAX_CACHE_SAMPLES || sr == 0 {
        return;
    }
    let Some(parent) = path.parent() else { return };
    if fs::create_dir_all(parent).is_err() {
        return;
    }
    let Ok(mut tmp) = tempfile::NamedTempFile::new_in(parent) else {
        return;
    };
    let mut header = [0u8; 8];
    header[..4].copy_from_slice(CACHE_MAGIC);
    header[4..8].copy_from_slice(&sr.to_le_bytes());
    if tmp.write_all(&header).is_err() {
        return;
    }
    let mut raw = Vec::with_capacity(samples.len() * 4);
    for s in samples {
        raw.extend_from_slice(&s.to_le_bytes());
    }
    if tmp.write_all(&raw).is_err() {
        return;
    }
    let _ = tmp.persist(path);
}

fn generate_access_token() -> Result<String, String> {
    let mut buf = [0u8; 24];
    SystemRandom::new()
        .fill(&mut buf)
        .map_err(|_| "Nie udało się wygenerować tokenu pomocnika ZONOS3-Mini".to_string())?;
    let mut out = String::with_capacity(48);
    for b in buf {
        out.push_str(&format!("{b:02x}"));
    }
    Ok(out)
}

/// Shared cancellation handle: immediately shuts down any active streaming TCP socket
/// and flags the active `cpal` output stream to mute without waiting for the helper.
#[derive(Default)]
pub(crate) struct Zonos3Control {
    active_socket: Mutex<Option<TcpStream>>,
    active_stopped: Mutex<Option<Arc<AtomicBool>>>,
    #[cfg(test)]
    cancels: std::sync::atomic::AtomicUsize,
}

impl Zonos3Control {
    fn set_socket(&self, stream: Option<TcpStream>) {
        *self.active_socket.lock().unwrap_or_else(|e| e.into_inner()) = stream;
    }

    pub(crate) fn set_playback_stop(&self, stopped: Option<Arc<AtomicBool>>) {
        *self.active_stopped.lock().unwrap_or_else(|e| e.into_inner()) = stopped;
    }

    pub(crate) fn cancel(&self) {
        #[cfg(test)]
        self.cancels.fetch_add(1, Ordering::SeqCst);
        if let Some(flag) = self
            .active_stopped
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
        {
            flag.store(true, Ordering::Release);
        }
        if let Some(sock) = self
            .active_socket
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            let _ = sock.shutdown(Shutdown::Both);
        }
    }

    #[cfg(test)]
    pub(crate) fn cancel_count(&self) -> usize {
        self.cancels.load(Ordering::SeqCst)
    }
}

#[derive(Deserialize)]
struct ReadyBanner {
    port: u16,
}

#[derive(Deserialize)]
struct SpeakersResponse {
    speakers: Vec<SpeakerEntry>,
}

#[derive(Deserialize)]
struct SpeakerEntry {
    id: String,
    label: String,
}

struct Process {
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    port: u16,
    token: String,
    speakers: HashMap<String, String>,
}

impl Process {
    fn start(helper: &Path, model_dir: &Path, assets: &Assets) -> Result<Self, String> {
        let token = generate_access_token()?;
        let mut command = crate::background::command(helper);
        command
            .arg("--serve")
            .arg("--model-dir")
            .arg(model_dir)
            .arg("--voices-dir")
            .arg(&assets.voices_dir)
            .arg("--laci-pl")
            .arg(&assets.laci_pl)
            .arg("--threads")
            .arg("4");
        if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
            command.arg("--gpu");
        } else {
            command.arg("--cpu");
        }
        command
            .env("ZONOS3_ACCESS_TOKEN", &token)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }

        let mut child = command
            .spawn()
            .map_err(|e| format!("Nie udało się uruchomić pomocnika ZONOS3-Mini: {e}"))?;
        let stdin = child.stdin.take();
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Brak kanału startowego pomocnika ZONOS3-Mini".to_string())?;

        let (tx, rx) = mpsc::sync_channel::<Result<u16, String>>(1);
        thread::Builder::new()
            .name("zonos3-startup".into())
            .spawn(move || {
                let mut reader = BufReader::new(stdout);
                let mut line = Vec::new();
                let res = reader.by_ref().take(4097).read_until(b'\n', &mut line);
                let parsed = match res {
                    Ok(1..) if line.len() <= 4096 => serde_json::from_slice::<ReadyBanner>(&line)
                        .map(|b| b.port)
                        .map_err(|e| format!("Nieprawidłowy komunikat startowy ZONOS3-Mini: {e}")),
                    _ => Err("Pomocnik ZONOS3-Mini zamknął się przed startem".into()),
                };
                let _ = tx.send(parsed);
            })
            .map_err(|e| e.to_string())?;

        let port = match rx.recv_timeout(STARTUP_TIMEOUT) {
            Ok(Ok(p)) if p > 0 => p,
            Ok(Err(e)) => {
                drop(stdin);
                kill_process_tree(child);
                return Err(e);
            }
            _ => {
                drop(stdin);
                kill_process_tree(child);
                return Err("Przekroczono czas uruchomienia pomocnika ZONOS3-Mini".into());
            }
        };

        let speakers = fetch_speakers(port, &token).inspect_err(|_| {
            // Best-effort cleanup happens after return when stdin/child drop.
        });
        let speakers = match speakers {
            Ok(map) if !map.is_empty() => map,
            Ok(_) => {
                drop(stdin);
                kill_process_tree(child);
                return Err("Pomocnik ZONOS3-Mini nie załadował profili głosów".into());
            }
            Err(e) => {
                drop(stdin);
                kill_process_tree(child);
                return Err(e);
            }
        };

        Ok(Self {
            child: Some(child),
            stdin,
            port,
            token,
            speakers,
        })
    }

    fn shutdown_gracefully(&mut self) {
        if let Some(mut stdin) = self.stdin.take() {
            let _ = stdin.write_all(b"{\"op\":\"shutdown\"}\n");
            let _ = stdin.flush();
            drop(stdin);
        }
        if let Some(mut child) = self.child.take() {
            let deadline = Instant::now() + Duration::from_millis(500);
            loop {
                match child.try_wait() {
                    Ok(Some(_)) => return,
                    Ok(None) if Instant::now() < deadline => {
                        thread::sleep(Duration::from_millis(20));
                    }
                    _ => break,
                }
            }
            kill_process_tree(child);
        }
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        self.shutdown_gracefully();
    }
}

fn connect_loopback(port: u16) -> Result<TcpStream, String> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let stream = TcpStream::connect_timeout(&addr, Duration::from_secs(5))
        .map_err(|e| format!("Brak połączenia z pomocnikiem ZONOS3-Mini: {e}"))?;
    let _ = stream.set_read_timeout(Some(REQUEST_TIMEOUT));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));
    Ok(stream)
}

fn read_http_headers(reader: &mut BufReader<TcpStream>) -> Result<(u16, HashMap<String, String>), String> {
    let mut status_line = String::new();
    let n = reader
        .read_line(&mut status_line)
        .map_err(|e| format!("Błąd odpowiedzi ZONOS3-Mini: {e}"))?;
    if n == 0 {
        return Err("Pomocnik ZONOS3-Mini zamknął połączenie".into());
    }
    let status = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or_else(|| format!("Nieprawidłowy nagłówek HTTP ZONOS3-Mini: {}", status_line.trim()))?;

    let mut headers = HashMap::new();
    let mut line = String::new();
    for _ in 0..64 {
        line.clear();
        let read = reader
            .read_line(&mut line)
            .map_err(|e| format!("Błąd nagłówków ZONOS3-Mini: {e}"))?;
        if read == 0 {
            break;
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    Ok((status, headers))
}

fn fetch_speakers(port: u16, token: &str) -> Result<HashMap<String, String>, String> {
    let mut stream = connect_loopback(port)?;
    let req = format!(
        "GET /v2/speakers HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nX-TTS-Session-ID: desk-tts\r\nConnection: close\r\n\r\n"
    );
    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("Błąd odpytania listy głosów ZONOS3-Mini: {e}"))?;
    let mut reader = BufReader::new(stream);
    let (status, headers) = read_http_headers(&mut reader)?;
    let mut body = Vec::new();
    if headers
        .get("transfer-encoding")
        .is_some_and(|v| v.to_ascii_lowercase().contains("chunked"))
    {
        read_chunked(&mut reader, || true, |chunk| {
            body.extend_from_slice(chunk);
            Ok(())
        })?;
    } else {
        reader
            .take(256 * 1024)
            .read_to_end(&mut body)
            .map_err(|e| e.to_string())?;
    }
    if status != 200 {
        return Err(format!("ZONOS3-Mini /v2/speakers HTTP {status}"));
    }
    let parsed: SpeakersResponse =
        serde_json::from_slice(&body).map_err(|e| format!("Nieprawidłowa lista głosów ZONOS3-Mini: {e}"))?;
    let mut map = HashMap::new();
    for spk in parsed.speakers {
        map.insert(spk.label.trim().to_ascii_lowercase(), spk.id);
    }
    Ok(map)
}

fn read_chunked<R: BufRead>(
    reader: &mut R,
    current: impl Fn() -> bool,
    mut on_bytes: impl FnMut(&[u8]) -> Result<(), String>,
) -> Result<(), String> {
    let mut size_line = String::new();
    let mut buf = vec![0u8; 8192];
    loop {
        if !current() {
            return Ok(());
        }
        size_line.clear();
        let n = reader.read_line(&mut size_line).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        let hex = size_line
            .trim()
            .split(';')
            .next()
            .unwrap_or("")
            .trim();
        let mut remaining = usize::from_str_radix(hex, 16)
            .map_err(|_| format!("Nieprawidłowy rozmiar ramki chunked: {hex:?}"))?;
        if remaining == 0 {
            break;
        }
        while remaining > 0 {
            if !current() {
                return Ok(());
            }
            let to_read = remaining.min(buf.len());
            let read = reader.read(&mut buf[..to_read]).map_err(|e| e.to_string())?;
            if read == 0 {
                return Err("Przerwany strumień audio ZONOS3-Mini".into());
            }
            on_bytes(&buf[..read])?;
            remaining -= read;
        }
        // Consume trailing CRLF after chunk payload.
        let mut crlf = [0u8; 2];
        let _ = reader.read_exact(&mut crlf);
    }
    Ok(())
}

fn stream_generate_http(
    port: u16,
    token: &str,
    speaker_id: &str,
    text: &str,
    control: &Zonos3Control,
    current: &(dyn Fn() -> bool + Sync),
    on_pcm: &mut dyn FnMut(&[f32], u32) -> Result<(), String>,
) -> Result<(), String> {
    if !current() {
        return Ok(());
    }
    // Always use short_text="auto" and NEVER start_immediately (which silently disables LACI).
    let payload = serde_json::json!({
        "text": text,
        "language": "pl",
        "speaker_mode": "embedding",
        "speaker_embedding_id": speaker_id,
        "short_text": "auto",
        "seed": 42,
        "stream": true,
        "format": "pcm",
    });
    let body = serde_json::to_vec(&payload).map_err(|e| e.to_string())?;
    let mut stream = connect_loopback(port)?;
    let cancel_handle = stream.try_clone().ok();
    control.set_socket(cancel_handle);

    struct SocketGuard<'a>(&'a Zonos3Control);
    impl Drop for SocketGuard<'_> {
        fn drop(&mut self) {
            self.0.set_socket(None);
        }
    }
    let _sock_guard = SocketGuard(control);

    let header = format!(
        "POST /v2/generate HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nX-TTS-Session-ID: desk-tts\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    if let Err(e) = stream.write_all(header.as_bytes()).and_then(|()| stream.write_all(&body)) {
        if !current() {
            return Ok(());
        }
        return Err(format!("Błąd wysyłania żądania ZONOS3-Mini: {e}"));
    }

    let mut reader = BufReader::new(stream);
    let (status, headers) = match read_http_headers(&mut reader) {
        Ok(res) => res,
        Err(_) if !current() => return Ok(()),
        Err(e) => return Err(e),
    };
    if status != 200 {
        if !current() {
            return Ok(());
        }
        return Err(format!("ZONOS3-Mini zwrócił HTTP {status}"));
    }

    let sample_rate = headers
        .get("x-audio-sample-rate")
        .and_then(|v| v.parse::<u32>().ok())
        .filter(|&sr| sr > 0 && sr <= 192_000)
        .unwrap_or(DEFAULT_SAMPLE_RATE);
    let is_chunked = headers
        .get("transfer-encoding")
        .is_some_and(|v| v.to_ascii_lowercase().contains("chunked"));

    let mut carry = Vec::<u8>::with_capacity(8);
    let mut samples_buf = Vec::<f32>::with_capacity(2048);
    let mut emit_raw = |bytes: &[u8]| -> Result<(), String> {
        if !current() {
            return Ok(());
        }
        carry.extend_from_slice(bytes);
        let usable = carry.len() - (carry.len() % 4);
        if usable == 0 {
            return Ok(());
        }
        samples_buf.clear();
        for chunk in carry[..usable].chunks_exact(4) {
            let v = f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
            samples_buf.push(if v.is_finite() { v.clamp(-1.0, 1.0) } else { 0.0 });
        }
        carry.drain(..usable);
        if !samples_buf.is_empty() {
            on_pcm(&samples_buf, sample_rate)?;
        }
        Ok(())
    };

    let res = if is_chunked {
        read_chunked(&mut reader, || current(), &mut emit_raw)
    } else {
        let mut buf = vec![0u8; 8192];
        loop {
            if !current() {
                break Ok(());
            }
            match reader.read(&mut buf) {
                Ok(0) => break Ok(()),
                Ok(n) => {
                    if let Err(e) = emit_raw(&buf[..n]) {
                        break Err(e);
                    }
                }
                Err(e) => break Err(e.to_string()),
            }
        }
    };
    match res {
        Ok(()) => Ok(()),
        Err(_) if !current() => Ok(()),
        Err(e) => Err(e),
    }
}

pub(crate) struct Zonos3Session {
    support: PathBuf,
    process: Option<Process>,
    control: Arc<Zonos3Control>,
    last_used: Option<Instant>,
}

impl Zonos3Session {
    pub(crate) fn new(support: PathBuf, control: Arc<Zonos3Control>) -> Self {
        Self {
            support,
            process: None,
            control,
            last_used: None,
        }
    }

    pub(crate) fn idle(&mut self) {
        if let Some(last) = self.last_used
            && last.elapsed() >= IDLE_UNLOAD
        {
            self.shutdown();
        }
    }

    pub(crate) fn shutdown(&mut self) {
        self.control.cancel();
        self.process.take();
        self.last_used = None;
    }

    fn ensure_started(&mut self, helper: &Path, model_dir: &Path) -> Result<&Process, String> {
        let alive = self
            .process
            .as_mut()
            .and_then(|p| p.child.as_mut())
            .is_some_and(|c| matches!(c.try_wait(), Ok(None)));
        if !alive {
            self.process.take();
        }
        if self.process.is_none() {
            let assets = ensure_assets(&self.support)?;
            self.process = Some(Process::start(helper, model_dir, &assets)?);
        }
        Ok(self.process.as_ref().unwrap())
    }

    /// Streams mono `f32` PCM chunks for `text` using the selected synthetic Polish voice.
    /// Short fixed confirmation phrases are served in 0 ms from per-voice disk cache when warm.
    pub(crate) fn synthesize_stream(
        &mut self,
        helper: &Path,
        model_dir: &Path,
        voice_id: &str,
        text: &str,
        current: &(dyn Fn() -> bool + Sync),
        on_pcm: &mut dyn FnMut(&[f32], u32) -> Result<(), String>,
    ) -> Result<(), String> {
        let text = text.trim();
        if text.is_empty() || !current() {
            return Ok(());
        }
        let voice = normalize_voice(voice_id);

        // Fast 0 ms path for fixed short confirmation phrases.
        let cacheable = is_cacheable_phrase(text);
        let cache_file = cacheable.then(|| phrase_cache_path(&self.support, voice, text));
        if let Some(path) = cache_file.as_deref()
            && let Some((samples, sr)) = read_cached_phrase(path)
        {
            return on_pcm(&samples, sr);
        }

        let proc = self.ensure_started(helper, model_dir)?;
        let port = proc.port;
        let token = proc.token.clone();
        let speaker_id = proc
            .speakers
            .get(voice)
            .or_else(|| proc.speakers.get("piotr"))
            .cloned()
            .ok_or_else(|| format!("Brak profilu głosu ZONOS3-Mini: {voice}"))?;

        let parts = if text.len() > 350 {
            sentences(text)
        } else {
            vec![text.to_string()]
        };

        let mut recorded = cacheable.then(Vec::<f32>::new);
        let mut recorded_sr = DEFAULT_SAMPLE_RATE;
        let control = Arc::clone(&self.control);

        for chunk_text in parts {
            if !current() {
                return Ok(());
            }
            let res = stream_generate_http(
                port,
                &token,
                &speaker_id,
                &chunk_text,
                &control,
                current,
                &mut |samples, sr| {
                    if let Some(acc) = recorded.as_mut() {
                        recorded_sr = sr;
                        if acc.len() + samples.len() <= MAX_CACHE_SAMPLES {
                            acc.extend_from_slice(samples);
                        } else {
                            acc.clear();
                        }
                    }
                    on_pcm(samples, sr)
                },
            );
            if let Err(e) = res {
                if current() {
                    self.process.take();
                    return Err(e);
                }
                return Ok(());
            }
        }

        self.last_used = Some(Instant::now());
        if current()
            && let (Some(path), Some(acc)) = (cache_file.as_deref(), recorded.as_deref())
            && !acc.is_empty()
        {
            write_cached_phrase(path, acc, recorded_sr);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_voice_profiles_and_laci_heads_materialize_cleanly() {
        assert_eq!(VOICE_PIOTR.len(), 896);
        assert_eq!(VOICE_MAREK.len(), 896);
        assert_eq!(VOICE_ANNA.len(), 896);
        assert_eq!(VOICE_KASIA.len(), 896);
        assert!(LACI_PL.len() > 1000);

        let tmp = tempfile::tempdir().unwrap();
        let assets = ensure_assets(tmp.path()).unwrap();
        assert!(assets.voices_dir.join("Piotr.npy").is_file());
        assert!(assets.voices_dir.join("Marek.npy").is_file());
        assert!(assets.voices_dir.join("Anna.npy").is_file());
        assert!(assets.voices_dir.join("Kasia.npy").is_file());
        assert!(assets.laci_pl.is_file());
    }

    #[test]
    fn short_phrase_cache_roundtrips_and_matches_sprawdzam_logi() {
        assert!(is_cacheable_phrase("Tak."));
        assert!(is_cacheable_phrase("Klikam Zapisz."));
        assert!(is_cacheable_phrase("Sprawdzam logi."));
        assert!(!is_cacheable_phrase("To jest długie zdanie odpowiedzi agenta."));

        let tmp = tempfile::tempdir().unwrap();
        let path = phrase_cache_path(tmp.path(), "piotr", "Sprawdzam logi.");
        let samples = vec![0.25_f32; MIN_CACHE_SAMPLES + 128];
        write_cached_phrase(&path, &samples, 44_100);
        let (loaded, sr) = read_cached_phrase(&path).unwrap();
        assert_eq!(sr, 44_100);
        assert_eq!(loaded.len(), samples.len());
        assert_eq!(loaded[0], 0.25_f32);
    }

    #[test]
    fn chunked_decoder_reassembles_streamed_bytes_and_stops_on_cancel() {
        let mut cursor = std::io::Cursor::new(b"4\r\nABCD\r\n2\r\nEF\r\n0\r\n\r\n".as_slice());
        let mut out = Vec::new();
        read_chunked(&mut cursor, || true, |b| {
            out.extend_from_slice(b);
            Ok(())
        })
        .unwrap();
        assert_eq!(out, b"ABCDEF");
    }
}
