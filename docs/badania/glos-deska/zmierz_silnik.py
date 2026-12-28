"""Mierzy jeden silnik TTS naraz na zestawie 60 polskich zdań (4 wątki CPU, bez odtwarzania).

Użycie:
  nice -n 10 python -I zmierz_silnik.py <silnik> <folder_proby> <zdania60.json>

Obsługiwane silniki:
  piper-gosia | supertonic3 | moss-nano | zonos3-mini | chatterbox-q4 | reverb

Zapisuje:
  <folder_proby>/audio/<silnik>/<id>.wav         (60 zdań, głos główny)
  <folder_proby>/audio/<silnik>/alt_<id>.wav     (8 zdań próbnych, drugi głos: męski/żeński)
  <folder_proby>/wyniki/<silnik>.jsonl           (czasy startu, pamięci, TTFA, końca, CPU)
"""
import http.client
import json
import os
import resource
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

import numpy as np
import soundfile as sf

THREADS = 4


def self_rss_mb() -> float:
    """Bieżący/szczytowy RSS bieżącego procesu (MB). Na macOS ru_maxrss jest w bajtach, na Linuksie w KB."""
    r = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return r / (1024 * 1024) if sys.platform == "darwin" else r / 1024.0


def self_cpu_s() -> float:
    u = resource.getrusage(resource.RUSAGE_SELF)
    return u.ru_utime + u.ru_stime


def pid_rss_mb(pid: int) -> float:
    try:
        out = subprocess.check_output(["ps", "-o", "rss=", "-p", str(pid)], text=True).strip()
        return float(out) / 1024.0 if out else 0.0
    except Exception:
        return 0.0


def pid_cpu_s(pid: int) -> float:
    """Zwraca skumulowany czas CPU procesu potomnego (sekundy) z `ps -o cputime=`."""
    try:
        out = subprocess.check_output(["ps", "-o", "cputime=", "-p", str(pid)], text=True).strip()
        if not out:
            return 0.0
        parts = out.replace("-", ":").split(":")
        if len(parts) == 2:
            return int(parts[0]) * 60.0 + float(parts[1])
        if len(parts) == 3:
            return int(parts[0]) * 3600.0 + int(parts[1]) * 60.0 + float(parts[2])
        if len(parts) == 4:
            return int(parts[0]) * 86400.0 + int(parts[1]) * 3600.0 + int(parts[2]) * 60.0 + float(parts[3])
        return 0.0
    except Exception:
        return 0.0


def write_mono_wav(path: str, samples: np.ndarray, sr: int) -> float:
    x = np.asarray(samples, dtype=np.float32)
    if x.ndim == 2:
        x = x.mean(axis=1) if x.shape[1] <= 4 else x.mean(axis=0)
    x = np.clip(np.where(np.isfinite(x), x, 0.0), -1.0, 1.0)
    sf.write(path, x, int(sr), subtype="PCM_16")
    return len(x) / float(sr) if sr > 0 else 0.0


def emit(fh, obj: dict) -> None:
    fh.write(json.dumps(obj, ensure_ascii=False) + "\n")
    fh.flush()


# ---------------------------------------------------------------------------
# 1. Piper PL (gosia żeński + darkman męski)
# ---------------------------------------------------------------------------
def run_piper(root: str, items: list[dict], out_dir: str, fh) -> None:
    import onnxruntime as ort
    from piper import PiperVoice

    gosia_dir = os.path.expanduser("~/Library/Application Support/desk/voice/vits-piper-pl_PL-gosia-medium")
    dark_dir = os.path.join(root, "modele", "piper-darkman", "pl", "pl_PL", "darkman", "medium")

    def load_voice(onnx_path: str, cfg_path: str):
        v = PiperVoice.load(onnx_path, cfg_path)
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = THREADS
        opts.inter_op_num_threads = 1
        v.session = ort.InferenceSession(onnx_path, sess_options=opts, providers=["CPUExecutionProvider"])
        return v

    t0, c0 = time.perf_counter(), self_cpu_s()
    voice = load_voice(
        os.path.join(gosia_dir, "pl_PL-gosia-medium.onnx"),
        os.path.join(gosia_dir, "pl_PL-gosia-medium.onnx.json"),
    )
    emit(fh, {
        "etap": "start",
        "silnik": "piper-gosia",
        "glos": "pl_PL-gosia-medium (F)",
        "glos_alt": "pl_PL-darkman-medium (M)",
        "strumieniowanie": False,
        "sr": voice.config.sample_rate,
        "start_s": round(time.perf_counter() - t0, 4),
        "start_cpu": round(self_cpu_s() - c0, 4),
        "pamiec_start_mb": round(self_rss_mb(), 1),
    })

    def synth(v, text: str):
        ts, cs = time.perf_counter(), self_cpu_s()
        ttfa = None
        parts = []
        for chunk in v.synthesize(text):
            arr = chunk.audio_float_array
            if ttfa is None and len(arr) > 0:
                ttfa = time.perf_counter() - ts
            parts.append(arr)
        total = time.perf_counter() - ts
        cpu = self_cpu_s() - cs
        w = np.concatenate(parts) if parts else np.zeros(1, dtype=np.float32)
        if ttfa is None:
            ttfa = total
        return w, ttfa, total, cpu

    # Rozgrzewka
    _, _, w_s, _ = synth(voice, "Gotowe.")
    emit(fh, {"etap": "rozgrzewka", "czas_s": round(w_s, 4)})

    for it in items:
        w, ttfa, total, cpu = synth(voice, it["tekst"])
        dur = write_mono_wav(os.path.join(out_dir, f"{it['id']}.wav"), w, voice.config.sample_rate)
        emit(fh, {
            "id": it["id"], "grupa": it["grupa"],
            "ttfa_s": round(ttfa, 4), "koniec_s": round(total, 4),
            "cpu_s": round(cpu, 4), "audio_s": round(dur, 3),
        })

    peak = self_rss_mb()
    # Drugi głos (męski darkman) na 8 próbek odsłuchowych
    dark_onnx = os.path.join(dark_dir, "pl_PL-darkman-medium.onnx")
    if os.path.exists(dark_onnx):
        v_alt = load_voice(dark_onnx, dark_onnx + ".json")
        for it in items:
            if it.get("sample8"):
                w, _, _, _ = synth(v_alt, it["tekst"])
                write_mono_wav(os.path.join(out_dir, f"alt_{it['id']}.wav"), w, v_alt.config.sample_rate)

    emit(fh, {"etap": "koniec", "pamiec_szczyt_mb": round(peak, 1)})


# ---------------------------------------------------------------------------
# 2. Supertonic-3 (M1 męski + F1 żeński, ONNX CPU 4 wątki)
# ---------------------------------------------------------------------------
def run_supertonic3(root: str, items: list[dict], out_dir: str, fh) -> None:
    import onnxruntime as ort
    sys.path.insert(0, os.path.join(root, "kod", "supertonic"))
    import helper as st

    sdir = os.path.join(root, "modele", "supertonic-3", "onnx")
    vdir = os.path.join(root, "modele", "supertonic-3", "voice_styles")

    t0, c0 = time.perf_counter(), self_cpu_s()
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = THREADS
    opts.inter_op_num_threads = 1
    cfgs = st.load_cfgs(sdir)
    dp, te, ve, voc = st.load_onnx_all(sdir, opts, ["CPUExecutionProvider"])
    tp = st.load_text_processor(sdir)
    tts = st.TextToSpeech(cfgs, tp, dp, te, ve, voc)
    style_m = st.load_voice_style([os.path.join(vdir, "M1.json")])
    style_f = st.load_voice_style([os.path.join(vdir, "F1.json")])
    emit(fh, {
        "etap": "start",
        "silnik": "supertonic3",
        "glos": "M1 (M)",
        "glos_alt": "F1 (F)",
        "strumieniowanie": False,
        "sr": tts.sample_rate,
        "start_s": round(time.perf_counter() - t0, 4),
        "start_cpu": round(self_cpu_s() - c0, 4),
        "pamiec_start_mb": round(self_rss_mb(), 1),
    })

    def synth(text: str, style):
        np.random.seed(42)
        ts, cs = time.perf_counter(), self_cpu_s()
        chunks = st.chunk_text(text, max_len=300)
        parts = []
        ttfa = None
        for ch in chunks:
            wav, dur = tts._infer([ch], ["pl"], style, total_step=5, speed=1.05)
            n = int(tts.sample_rate * dur[0].item())
            piece = wav[0, :n]
            if ttfa is None:
                ttfa = time.perf_counter() - ts
            parts.append(piece)
        total = time.perf_counter() - ts
        cpu = self_cpu_s() - cs
        if len(parts) > 1:
            sil = np.zeros(int(0.25 * tts.sample_rate), dtype=np.float32)
            joined = []
            for idx, p in enumerate(parts):
                if idx > 0:
                    joined.append(sil)
                joined.append(p)
            w = np.concatenate(joined)
        else:
            w = parts[0] if parts else np.zeros(1, dtype=np.float32)
        return w, (ttfa or total), total, cpu

    _, _, w_s, _ = synth("Gotowe.", style_m)
    emit(fh, {"etap": "rozgrzewka", "czas_s": round(w_s, 4)})

    for it in items:
        w, ttfa, total, cpu = synth(it["tekst"], style_m)
        dur = write_mono_wav(os.path.join(out_dir, f"{it['id']}.wav"), w, tts.sample_rate)
        emit(fh, {
            "id": it["id"], "grupa": it["grupa"],
            "ttfa_s": round(ttfa, 4), "koniec_s": round(total, 4),
            "cpu_s": round(cpu, 4), "audio_s": round(dur, 3),
        })

    peak = self_rss_mb()
    for it in items:
        if it.get("sample8"):
            w, _, _, _ = synth(it["tekst"], style_f)
            write_mono_wav(os.path.join(out_dir, f"alt_{it['id']}.wav"), w, tts.sample_rate)

    emit(fh, {"etap": "koniec", "pamiec_szczyt_mb": round(peak, 1)})


# ---------------------------------------------------------------------------
# 3. MOSS-TTS-Nano-100M-ONNX (Adam M + Ava F, ONNX CPU 4 wątki, streaming!)
# ---------------------------------------------------------------------------
def run_moss(root: str, items: list[dict], out_dir: str, fh) -> None:
    import sentencepiece as spm
    sys.path.insert(0, os.path.join(root, "kod", "moss"))
    from ort_cpu_runtime import OrtCpuRuntime

    mdir = os.path.join(root, "modele", "moss-tts-nano-onnx")
    t0, c0 = time.perf_counter(), self_cpu_s()
    moss = OrtCpuRuntime(mdir, thread_count=THREADS, max_new_frames=375, sample_mode="fixed")
    sp = spm.SentencePieceProcessor()
    sp.load(os.path.join(mdir, "MOSS-TTS-Nano-100M-ONNX", "tokenizer.model"))
    voice_m = next(v for v in moss.list_builtin_voices() if v["voice"] == "Adam")
    voice_f = next(v for v in moss.list_builtin_voices() if v["voice"] == "Ava")
    sr = int(moss.codec_meta["codec_config"]["sample_rate"])
    emit(fh, {
        "etap": "start",
        "silnik": "moss-nano",
        "glos": "Adam (EN M, wbudowany)",
        "glos_alt": "Ava (EN F, wbudowany)",
        "strumieniowanie": True,
        "sr": sr,
        "start_s": round(time.perf_counter() - t0, 4),
        "start_cpu": round(self_cpu_s() - c0, 4),
        "pamiec_start_mb": round(self_rss_mb(), 1),
    })

    def synth(text: str, voice_obj: dict):
        moss.rng = np.random.default_rng(42)
        t_prep = text.strip()
        if len(t_prep.split()) < 5:
            t_prep = "        " + t_prep
        ts, cs = time.perf_counter(), self_cpu_s()
        tids = sp.encode(t_prep, out_type=int)
        req = moss.build_voice_clone_request_rows(voice_obj["prompt_audio_codes"], tids)
        moss.codec_streaming_session.reset()
        chunks = []
        ttfa = [None]

        def on_frame(_frames, _idx, fr):
            res = moss.codec_streaming_session.run_frames([fr])
            if res is not None:
                aud, alen = res
                if alen > 0:
                    if ttfa[0] is None:
                        ttfa[0] = time.perf_counter() - ts
                    # 2-kanałowe audio -> mono
                    chunks.append(aud[0, :, :alen].mean(axis=0))

        moss.generate_audio_frames(req, on_frame=on_frame)
        total = time.perf_counter() - ts
        cpu = self_cpu_s() - cs
        w = np.concatenate(chunks) if chunks else np.zeros(1, dtype=np.float32)
        return w, (ttfa[0] if ttfa[0] is not None else total), total, cpu

    _, _, w_s, _ = synth("Gotowe.", voice_m)
    emit(fh, {"etap": "rozgrzewka", "czas_s": round(w_s, 4)})

    for it in items:
        w, ttfa, total, cpu = synth(it["tekst"], voice_m)
        dur = write_mono_wav(os.path.join(out_dir, f"{it['id']}.wav"), w, sr)
        emit(fh, {
            "id": it["id"], "grupa": it["grupa"],
            "ttfa_s": round(ttfa, 4), "koniec_s": round(total, 4),
            "cpu_s": round(cpu, 4), "audio_s": round(dur, 3),
        })

    peak = self_rss_mb()
    for it in items:
        if it.get("sample8"):
            w, _, _, _ = synth(it["tekst"], voice_f)
            write_mono_wav(os.path.join(out_dir, f"alt_{it['id']}.wav"), w, sr)

    emit(fh, {"etap": "koniec", "pamiec_szczyt_mb": round(peak, 1)})


# ---------------------------------------------------------------------------
# 4. ZONOS3-Mini GGUF (zonos3-server --cpu --batch 1 --zac-threads 4, streaming!)
# ---------------------------------------------------------------------------
def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def run_zonos3(root: str, items: list[dict], out_dir: str, fh) -> None:
    bin_path = os.path.join(root, "kod", "zonos3", "servers", "ggml", "build", "zonos3-server")
    mdir = os.path.join(root, "modele", "zonos3-mini", "gguf")
    model_gguf = os.path.join(mdir, "backbone-ptq.gguf")
    zac_gguf = os.path.join(mdir, "zac-keep2.gguf")
    voices_dir = os.path.join(mdir, "voices")

    port = free_port()
    env = dict(os.environ, ZAC_THREADS=str(THREADS), OMP_NUM_THREADS=str(THREADS), ZONOS3_NO_WARMUP="1")
    t0 = time.perf_counter()
    proc = subprocess.Popen(
        [
            bin_path, model_gguf,
            "--zac", zac_gguf,
            "--cpu", "--zac-cpu",
            "--batch", "1",
            "--zac-threads", str(THREADS),
            "--stream-decode-default", "prefix",
            "--tts-default-voices-dir", voices_dir,
            "--host", "127.0.0.1",
            "--port", str(port),
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        env=env,
        text=True,
    )
    try:
        # Czekaj na /v2/health
        ready = False
        for _ in range(600):
            if proc.poll() is not None:
                err = proc.stderr.read() if proc.stderr else ""
                raise RuntimeError(f"zonos3-server zakończył się przedwcześnie ({proc.returncode}): {err[-500:]}")
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/v2/health", timeout=1) as r:
                    if r.status == 200:
                        ready = True
                        break
            except Exception:
                time.sleep(0.05)
        if not ready:
            raise RuntimeError("zonos3-server nie wstał w 30 s")
        start_s = time.perf_counter() - t0
        start_cpu = pid_cpu_s(proc.pid)
        start_mb = pid_rss_mb(proc.pid)

        # Pobierz listę dostępnych głosów
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/v2/speakers", timeout=5) as r:
            sp_data = json.loads(r.read().decode())
        speakers = sp_data.get("speakers", [])
        by_id = {sp.get("id"): sp for sp in speakers}
        # Identyfikatory z gguf/voices/README.md (Wolfgang M, Liesel F)
        sp_m = by_id.get("default_ec650ef042ed1f14") or (speakers[0] if speakers else None)
        sp_f = by_id.get("default_09d206a5b067ae71") or (speakers[1] if len(speakers) > 1 else None)
        sr = 44100
        emit(fh, {
            "etap": "start",
            "silnik": "zonos3-mini",
            "glos": "Wolfgang (DE M, wbudowany)",
            "glos_alt": "Liesel (DE F, wbudowany)",
            "strumieniowanie": True,
            "sr": sr,
            "start_s": round(start_s, 4),
            "start_cpu": round(start_cpu, 4),
            "pamiec_start_mb": round(start_mb, 1),
        })

        peak_mb = start_mb

        def synth(text: str, sp_obj: dict | None):
            nonlocal peak_mb
            payload = {
                "text": text,
                "language": "pl",
                "stream": True,
                "seed": 42,
            }
            if sp_obj:
                payload["speaker_embedding_id"] = sp_obj["id"]
            body = json.dumps(payload).encode("utf-8")
            c_before = pid_cpu_s(proc.pid)
            ts = time.perf_counter()
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=180)
            conn.request("POST", "/v2/generate", body=body, headers={"Content-Type": "application/json"})
            resp = conn.getresponse()
            if resp.status != 200:
                err_txt = resp.read().decode("utf-8", errors="replace")
                conn.close()
                raise RuntimeError(f"zonos3 HTTP {resp.status}: {err_txt}")
            buf = bytearray()
            ttfa = None
            while True:
                chunk = resp.read(4096)
                if not chunk:
                    break
                if ttfa is None and len(chunk) > 0:
                    ttfa = time.perf_counter() - ts
                buf.extend(chunk)
            total = time.perf_counter() - ts
            conn.close()
            c_after = pid_cpu_s(proc.pid)
            peak_mb = max(peak_mb, pid_rss_mb(proc.pid))
            # raw float32 LE 44.1 kHz mono
            n_floats = len(buf) // 4
            w = np.frombuffer(buf[: n_floats * 4], dtype=np.float32).copy()
            return w, (ttfa or total), total, max(0.0, c_after - c_before)

        _, _, w_s, _ = synth("Gotowe.", sp_m)
        emit(fh, {"etap": "rozgrzewka", "czas_s": round(w_s, 4)})

        for it in items:
            w, ttfa, total, cpu = synth(it["tekst"], sp_m)
            dur = write_mono_wav(os.path.join(out_dir, f"{it['id']}.wav"), w, sr)
            emit(fh, {
                "id": it["id"], "grupa": it["grupa"],
                "ttfa_s": round(ttfa, 4), "koniec_s": round(total, 4),
                "cpu_s": round(cpu, 4), "audio_s": round(dur, 3),
            })

        if sp_f:
            for it in items:
                if it.get("sample8"):
                    w, _, _, _ = synth(it["tekst"], sp_f)
                    write_mono_wav(os.path.join(out_dir, f"alt_{it['id']}.wav"), w, sr)

        emit(fh, {"etap": "koniec", "pamiec_szczyt_mb": round(peak_mb, 1)})
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


# ---------------------------------------------------------------------------
# 5. Chatterbox Multilingual ONNX (q4, 4 wątki CPU)
# ---------------------------------------------------------------------------
def run_chatterbox(root: str, items: list[dict], out_dir: str, fh) -> None:
    import librosa
    import onnxruntime as ort
    from transformers import AutoTokenizer

    cdir = os.path.join(root, "modele", "chatterbox-onnx")
    sr = 24000
    START_SPEECH_TOKEN, STOP_SPEECH_TOKEN = 6561, 6562

    t0, c0 = time.perf_counter(), self_cpu_s()
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = THREADS
    opts.inter_op_num_threads = 1
    se_sess = ort.InferenceSession(f"{cdir}/onnx/speech_encoder.onnx", sess_options=opts, providers=["CPUExecutionProvider"])
    et_sess = ort.InferenceSession(f"{cdir}/onnx/embed_tokens.onnx", sess_options=opts, providers=["CPUExecutionProvider"])
    lm_sess = ort.InferenceSession(f"{cdir}/onnx/language_model_q4.onnx", sess_options=opts, providers=["CPUExecutionProvider"])
    cd_sess = ort.InferenceSession(f"{cdir}/onnx/conditional_decoder.onnx", sess_options=opts, providers=["CPUExecutionProvider"])
    tok = AutoTokenizer.from_pretrained(cdir)
    audio_values, _ = librosa.load(f"{cdir}/default_voice.wav", sr=sr)
    audio_values = audio_values[np.newaxis, :].astype(np.float32)
    cond_emb, prompt_token, ref_x_vector, prompt_feat = se_sess.run(None, {"audio_values": audio_values})
    emit(fh, {
        "etap": "start",
        "silnik": "chatterbox-q4",
        "glos": "default_voice.wav (EN, jedyny wbudowany)",
        "glos_alt": "brak",
        "strumieniowanie": False,
        "sr": sr,
        "start_s": round(time.perf_counter() - t0, 4),
        "start_cpu": round(self_cpu_s() - c0, 4),
        "pamiec_start_mb": round(self_rss_mb(), 1),
    })

    def synth(text: str, max_tokens: int):
        ts, cs = time.perf_counter(), self_cpu_s()
        input_ids = tok(f"[pl]{text}", return_tensors="np")["input_ids"].astype(np.int64)
        position_ids = np.where(input_ids >= START_SPEECH_TOKEN, 0, np.arange(input_ids.shape[1])[np.newaxis, :] - 1).astype(np.int64)
        et_in = {"input_ids": input_ids, "position_ids": position_ids, "exaggeration": np.array([0.5], dtype=np.float32)}
        gen = np.array([[START_SPEECH_TOKEN]], dtype=np.int64)
        past = {f"past_key_values.{l}.{kv}": np.zeros([1, 16, 0, 64], dtype=np.float32) for l in range(30) for kv in ("key", "value")}
        for i in range(max_tokens):
            emb = et_sess.run(None, et_in)[0]
            if i == 0:
                emb = np.concatenate((cond_emb, emb), axis=1)
                mask = np.ones((1, emb.shape[1]), dtype=np.int64)
            logits, *present = lm_sess.run(None, dict(inputs_embeds=emb, attention_mask=mask, **past))
            logits = logits[:, -1, :]
            sc = np.take_along_axis(logits, gen, axis=1)
            sc = np.where(sc < 0, sc * 1.2, sc / 1.2)
            lp = logits.copy()
            np.put_along_axis(lp, gen, sc, axis=1)
            nt = np.argmax(lp, axis=-1, keepdims=True).astype(np.int64)
            gen = np.concatenate((gen, nt), axis=-1)
            if (nt.flatten() == STOP_SPEECH_TOKEN).all():
                break
            et_in["input_ids"] = nt
            et_in["position_ids"] = np.full((1, 1), i + 1, dtype=np.int64)
            mask = np.concatenate([mask, np.ones((1, 1), dtype=np.int64)], axis=1)
            for j, k in enumerate(past):
                past[k] = present[j]
        stoks = np.concatenate([prompt_token, gen[:, 1:-1]], axis=1)
        wav = np.squeeze(cd_sess.run(None, {"speech_tokens": stoks, "speaker_embeddings": ref_x_vector, "speaker_features": prompt_feat})[0], axis=0)
        total = time.perf_counter() - ts
        cpu = self_cpu_s() - cs
        return wav, total, total, cpu

    _, _, w_s, _ = synth("Gotowe.", 80)
    emit(fh, {"etap": "rozgrzewka", "czas_s": round(w_s, 4)})

    for it in items:
        cap = 120 if it["grupa"] == "krotkie" else (260 if it["grupa"] == "srednie" else 420)
        w, ttfa, total, cpu = synth(it["tekst"], cap)
        dur = write_mono_wav(os.path.join(out_dir, f"{it['id']}.wav"), w, sr)
        emit(fh, {
            "id": it["id"], "grupa": it["grupa"],
            "ttfa_s": round(ttfa, 4), "koniec_s": round(total, 4),
            "cpu_s": round(cpu, 4), "audio_s": round(dur, 3),
        })

    emit(fh, {"etap": "koniec", "pamiec_szczyt_mb": round(self_rss_mb(), 1)})


# ---------------------------------------------------------------------------
# 6. Obecny Reverb-TTS (reverb-tts-helper --serve, punkt odniesienia na Macu)
# ---------------------------------------------------------------------------
def run_reverb(root: str, items: list[dict], out_dir: str, fh) -> None:
    helper = "/Applications/Desk 2.app/Contents/MacOS/reverb-tts-helper"
    model_dir = os.path.expanduser("~/Library/Application Support/desk/voice/reverb-tts-gguf-v1")

    def run_voice(voice_preset: str, subset: list[dict], prefix: str, record_metrics: bool):
        with tempfile.TemporaryDirectory(prefix="reverb-bench-") as tmpdir:
            t0 = time.perf_counter()
            proc = subprocess.Popen(
                [helper, "--model-dir", model_dir, "--language", "pl", "--voice", voice_preset, "--serve", "--output-dir", tmpdir],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
            )
            assert proc.stdin and proc.stdout
            try:
                def ask(req_id: int, text: str):
                    c0 = pid_cpu_s(proc.pid)
                    ts = time.perf_counter()
                    proc.stdin.write(json.dumps({"op": "speak", "id": req_id, "text": text}, ensure_ascii=False) + "\n")
                    proc.stdin.flush()
                    while True:
                        line = proc.stdout.readline()
                        if not line:
                            raise RuntimeError("reverb-tts-helper zakończył się")
                        rep = json.loads(line)
                        if rep.get("id") == req_id and rep.get("state") == "ready":
                            dt = time.perf_counter() - ts
                            dc = max(0.0, pid_cpu_s(proc.pid) - c0)
                            wav_path = os.path.join(tmpdir, rep["file"])
                            data, sr = sf.read(wav_path, dtype="float32")
                            os.remove(wav_path)
                            return data, sr, dt, dc
                        if rep.get("state") == "error":
                            raise RuntimeError(f"Reverb error: {rep}")

                # Pierwsze wywołanie ładuje model w pomocniku (leniwym ładowaniem)
                w0, sr0, load_plus_first, _ = ask(1, "Gotowe.")
                start_mb = pid_rss_mb(proc.pid)
                peak_mb = start_mb
                if record_metrics:
                    emit(fh, {
                        "etap": "start",
                        "silnik": "reverb",
                        "glos": "pl_male_standard (M, Metal+CPU)",
                        "glos_alt": "pl_female_standard (F)",
                        "strumieniowanie": False,
                        "sr": sr0,
                        "start_s": round(time.perf_counter() - t0, 4),
                        "start_cpu": round(pid_cpu_s(proc.pid), 4),
                        "pamiec_start_mb": round(start_mb, 1),
                    })
                    emit(fh, {"etap": "rozgrzewka", "czas_s": round(load_plus_first, 4)})

                rid = 2
                for it in subset:
                    # Desk dzieli dłuższe teksty po zdaniach (reverb_session.rs)
                    parts = [s.strip() for s in it["tekst"].replace("? ", "?|").replace(". ", ".|").split("|") if s.strip()]
                    waves = []
                    ttfa = None
                    total = 0.0
                    cpu_sum = 0.0
                    t_all = time.perf_counter()
                    for p in parts:
                        rid += 1
                        w, sr, dt, dc = ask(rid, p)
                        if ttfa is None:
                            ttfa = time.perf_counter() - t_all
                        waves.append(w)
                        cpu_sum += dc
                    total = time.perf_counter() - t_all
                    peak_mb = max(peak_mb, pid_rss_mb(proc.pid))
                    joined = np.concatenate(waves) if waves else np.zeros(1, dtype=np.float32)
                    dur = write_mono_wav(os.path.join(out_dir, f"{prefix}{it['id']}.wav"), joined, sr0)
                    if record_metrics:
                        emit(fh, {
                            "id": it["id"], "grupa": it["grupa"],
                            "ttfa_s": round(ttfa or total, 4), "koniec_s": round(total, 4),
                            "cpu_s": round(cpu_sum, 4), "audio_s": round(dur, 3),
                        })
                if record_metrics:
                    emit(fh, {"etap": "koniec", "pamiec_szczyt_mb": round(peak_mb, 1)})
            finally:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()

    run_voice("pl_male_standard", items, "", True)
    run_voice("pl_female_standard", [it for it in items if it.get("sample8")], "alt_", False)


def main():
    if len(sys.argv) != 4:
        print("Użycie: python -I zmierz_silnik.py <silnik> <folder_proby> <zdania60.json>")
        sys.exit(2)
    engine, root, json_path = sys.argv[1], os.path.abspath(sys.argv[2]), os.path.abspath(sys.argv[3])
    items = json.load(open(json_path, encoding="utf-8"))
    out_dir = os.path.join(root, "audio", engine)
    os.makedirs(out_dir, exist_ok=True)
    res_dir = os.path.join(root, "wyniki")
    os.makedirs(res_dir, exist_ok=True)
    jsonl_path = os.path.join(res_dir, f"{engine}.jsonl")

    runners = {
        "piper-gosia": run_piper,
        "supertonic3": run_supertonic3,
        "moss-nano": run_moss,
        "zonos3-mini": run_zonos3,
        "chatterbox-q4": run_chatterbox,
        "reverb": run_reverb,
    }
    if engine not in runners:
        raise SystemExit(f"Nieznany silnik: {engine}")

    with open(jsonl_path, "w", encoding="utf-8") as fh:
        runners[engine](root, items, out_dir, fh)
    print(f"DONE {engine} -> {jsonl_path}")


if __name__ == "__main__":
    main()
