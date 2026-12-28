"""Pomiar silników TTS na Linuksie x86_64 bez GPU (4 wątki CPU) w Google Colab.
Używa wyłącznie publicznych danych (zdania60.json) i publicznych modeli z Hugging Face.

Użycie:
  python3 -I colab_linux.py zdania60.json
"""
import json
import os
import platform
import resource
import subprocess
import sys
import time

import numpy as np

THREADS = 4


def rss_mb() -> float:
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024.0


def cpu_s() -> float:
    u = resource.getrusage(resource.RUSAGE_SELF)
    return u.ru_utime + u.ru_stime


def bench_piper(work: str, subset: list[dict]) -> dict:
    import onnxruntime as ort
    from huggingface_hub import hf_hub_download
    from piper import PiperVoice

    pdir = os.path.join(work, "piper")
    onnx_p = hf_hub_download("rhasspy/piper-voices", "pl/pl_PL/gosia/medium/pl_PL-gosia-medium.onnx", local_dir=pdir)
    json_p = hf_hub_download("rhasspy/piper-voices", "pl/pl_PL/gosia/medium/pl_PL-gosia-medium.onnx.json", local_dir=pdir)

    t0 = time.perf_counter()
    v = PiperVoice.load(onnx_p, json_p)
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = THREADS
    opts.inter_op_num_threads = 1
    v.session = ort.InferenceSession(onnx_p, sess_options=opts, providers=["CPUExecutionProvider"])
    start_s = time.perf_counter() - t0
    ram_start = rss_mb()

    # Rozgrzewka
    list(v.synthesize("Gotowe."))

    rows = []
    for it in subset:
        ts, cs = time.perf_counter(), cpu_s()
        chunks = list(v.synthesize(it["tekst"]))
        dt = time.perf_counter() - ts
        dc = cpu_s() - cs
        n = sum(len(c.audio_float_array) for c in chunks)
        dur = n / float(v.config.sample_rate)
        rows.append({"id": it["id"], "grupa": it["grupa"], "ttfa_s": dt, "koniec_s": dt, "cpu_s": dc, "audio_s": dur})
    return {"silnik": "piper-gosia", "start_s": round(start_s, 3), "ram_mb": round(rss_mb(), 1), "ram_start_mb": round(ram_start, 1), "rows": rows}


def bench_supertonic3(work: str, subset: list[dict]) -> dict:
    import onnxruntime as ort
    from huggingface_hub import snapshot_download

    sdir = os.path.join(work, "supertonic3")
    snapshot_download("Supertone/supertonic-3", local_dir=sdir, allow_patterns=["onnx/*", "voice_styles/M1.json", "config.json"])
    helper_p = os.path.join(work, "st_helper.py")
    subprocess.run(
        ["curl", "-fsSL", "https://raw.githubusercontent.com/supertone-oss-archive/supertonic/main/py/helper.py", "-o", helper_p],
        check=True,
    )
    sys.path.insert(0, work)
    import st_helper as st

    t0 = time.perf_counter()
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = THREADS
    opts.inter_op_num_threads = 1
    odir = os.path.join(sdir, "onnx")
    cfgs = st.load_cfgs(odir)
    dp, te, ve, voc = st.load_onnx_all(odir, opts, ["CPUExecutionProvider"])
    tp = st.load_text_processor(odir)
    tts = st.TextToSpeech(cfgs, tp, dp, te, ve, voc)
    style = st.load_voice_style([os.path.join(sdir, "voice_styles", "M1.json")])
    start_s = time.perf_counter() - t0
    ram_start = rss_mb()

    np.random.seed(42)
    tts("Gotowe.", "pl", style, total_step=5, speed=1.05)

    rows = []
    for it in subset:
        np.random.seed(42)
        ts, cs = time.perf_counter(), cpu_s()
        wav, dur = tts(it["tekst"], "pl", style, total_step=5, speed=1.05)
        dt = time.perf_counter() - ts
        dc = cpu_s() - cs
        rows.append({"id": it["id"], "grupa": it["grupa"], "ttfa_s": dt, "koniec_s": dt, "cpu_s": dc, "audio_s": float(dur[0].item())})
    return {"silnik": "supertonic3", "start_s": round(start_s, 3), "ram_mb": round(rss_mb(), 1), "ram_start_mb": round(ram_start, 1), "rows": rows}


def bench_moss(work: str, subset: list[dict]) -> dict:
    import sentencepiece as spm
    from huggingface_hub import snapshot_download

    mdir = os.path.join(work, "moss")
    snapshot_download("OpenMOSS-Team/MOSS-TTS-Nano-100M-ONNX", local_dir=os.path.join(mdir, "MOSS-TTS-Nano-100M-ONNX"))
    snapshot_download("OpenMOSS-Team/MOSS-Audio-Tokenizer-Nano-ONNX", local_dir=os.path.join(mdir, "MOSS-Audio-Tokenizer-Nano-ONNX"))
    rt_p = os.path.join(work, "ort_cpu_runtime.py")
    subprocess.run(
        ["curl", "-fsSL", "https://raw.githubusercontent.com/OpenMOSS/MOSS-TTS-Nano/main/ort_cpu_runtime.py", "-o", rt_p],
        check=True,
    )
    sys.path.insert(0, work)
    from ort_cpu_runtime import OrtCpuRuntime

    t0 = time.perf_counter()
    moss = OrtCpuRuntime(mdir, thread_count=THREADS, max_new_frames=375, sample_mode="fixed")
    sp = spm.SentencePieceProcessor()
    sp.load(os.path.join(mdir, "MOSS-TTS-Nano-100M-ONNX", "tokenizer.model"))
    voice = next(v for v in moss.list_builtin_voices() if v["voice"] == "Adam")
    sr = int(moss.codec_meta["codec_config"]["sample_rate"])
    start_s = time.perf_counter() - t0
    ram_start = rss_mb()

    def synth(txt: str):
        moss.rng = np.random.default_rng(42)
        t_prep = ("        " + txt.strip()) if len(txt.split()) < 5 else txt.strip()
        ts, cs = time.perf_counter(), cpu_s()
        tids = sp.encode(t_prep, out_type=int)
        req = moss.build_voice_clone_request_rows(voice["prompt_audio_codes"], tids)
        moss.codec_streaming_session.reset()
        ttfa = [None]
        total_samples = [0]

        def on_frame(_frames, _idx, fr):
            res = moss.codec_streaming_session.run_frames([fr])
            if res is not None:
                _aud, alen = res
                if alen > 0:
                    if ttfa[0] is None:
                        ttfa[0] = time.perf_counter() - ts
                    total_samples[0] += alen

        moss.generate_audio_frames(req, on_frame=on_frame)
        dt = time.perf_counter() - ts
        dc = cpu_s() - cs
        return (ttfa[0] or dt), dt, dc, total_samples[0] / float(sr)

    synth("Gotowe.")
    rows = []
    for it in subset:
        ttfa, dt, dc, dur = synth(it["tekst"])
        rows.append({"id": it["id"], "grupa": it["grupa"], "ttfa_s": ttfa, "koniec_s": dt, "cpu_s": dc, "audio_s": dur})
    return {"silnik": "moss-nano", "start_s": round(start_s, 3), "ram_mb": round(rss_mb(), 1), "ram_start_mb": round(ram_start, 1), "rows": rows}


def bench_chatterbox(work: str, subset: list[dict]) -> dict:
    import librosa
    import onnxruntime as ort
    from huggingface_hub import snapshot_download
    from transformers import AutoTokenizer

    cdir = os.path.join(work, "chatterbox")
    snapshot_download(
        "onnx-community/chatterbox-multilingual-ONNX",
        local_dir=cdir,
        allow_patterns=[
            "default_voice.wav", "tokenizer.json", "tokenizer_config.json", "generation_config.json",
            "onnx/speech_encoder.onnx*", "onnx/embed_tokens.onnx*",
            "onnx/conditional_decoder.onnx*", "onnx/language_model_q4.onnx*",
        ],
    )
    sr = 24000
    START, STOP = 6561, 6562
    t0 = time.perf_counter()
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = THREADS
    opts.inter_op_num_threads = 1
    se = ort.InferenceSession(f"{cdir}/onnx/speech_encoder.onnx", sess_options=opts, providers=["CPUExecutionProvider"])
    et = ort.InferenceSession(f"{cdir}/onnx/embed_tokens.onnx", sess_options=opts, providers=["CPUExecutionProvider"])
    lm = ort.InferenceSession(f"{cdir}/onnx/language_model_q4.onnx", sess_options=opts, providers=["CPUExecutionProvider"])
    cd = ort.InferenceSession(f"{cdir}/onnx/conditional_decoder.onnx", sess_options=opts, providers=["CPUExecutionProvider"])
    tok = AutoTokenizer.from_pretrained(cdir)
    av, _ = librosa.load(f"{cdir}/default_voice.wav", sr=sr)
    cond_emb, prompt_token, ref_x_vector, prompt_feat = se.run(None, {"audio_values": av[np.newaxis, :].astype(np.float32)})
    start_s = time.perf_counter() - t0
    ram_start = rss_mb()

    def synth(txt: str, cap: int):
        ts, cs = time.perf_counter(), cpu_s()
        ids = tok(f"[pl]{txt}", return_tensors="np")["input_ids"].astype(np.int64)
        pos = np.where(ids >= START, 0, np.arange(ids.shape[1])[np.newaxis, :] - 1).astype(np.int64)
        et_in = {"input_ids": ids, "position_ids": pos, "exaggeration": np.array([0.5], dtype=np.float32)}
        gen = np.array([[START]], dtype=np.int64)
        past = {f"past_key_values.{l}.{kv}": np.zeros([1, 16, 0, 64], dtype=np.float32) for l in range(30) for kv in ("key", "value")}
        for i in range(cap):
            emb = et.run(None, et_in)[0]
            if i == 0:
                emb = np.concatenate((cond_emb, emb), axis=1)
                mask = np.ones((1, emb.shape[1]), dtype=np.int64)
            logits, *present = lm.run(None, dict(inputs_embeds=emb, attention_mask=mask, **past))
            logits = logits[:, -1, :]
            sc = np.take_along_axis(logits, gen, axis=1)
            sc = np.where(sc < 0, sc * 1.2, sc / 1.2)
            lp = logits.copy()
            np.put_along_axis(lp, gen, sc, axis=1)
            nt = np.argmax(lp, axis=-1, keepdims=True).astype(np.int64)
            gen = np.concatenate((gen, nt), axis=-1)
            if (nt.flatten() == STOP).all():
                break
            et_in["input_ids"] = nt
            et_in["position_ids"] = np.full((1, 1), i + 1, dtype=np.int64)
            mask = np.concatenate([mask, np.ones((1, 1), dtype=np.int64)], axis=1)
            for j, k in enumerate(past):
                past[k] = present[j]
        stoks = np.concatenate([prompt_token, gen[:, 1:-1]], axis=1)
        wav = np.squeeze(cd.run(None, {"speech_tokens": stoks, "speaker_embeddings": ref_x_vector, "speaker_features": prompt_feat})[0], axis=0)
        return time.perf_counter() - ts, cpu_s() - cs, len(wav) / float(sr)

    synth("Gotowe.", 60)
    rows = []
    # Mierzymy 6 reprezentatywnych zdań (2 krótkie, 2 średnie, 2 długie), bo Q4 na CPU jest wolny
    for it in subset[:2] + subset[6:8] + subset[12:14]:
        cap = 100 if it["grupa"] == "krotkie" else (220 if it["grupa"] == "srednie" else 340)
        dt, dc, dur = synth(it["tekst"], cap)
        rows.append({"id": it["id"], "grupa": it["grupa"], "ttfa_s": dt, "koniec_s": dt, "cpu_s": dc, "audio_s": dur})
    return {"silnik": "chatterbox-q4", "start_s": round(start_s, 3), "ram_mb": round(rss_mb(), 1), "ram_start_mb": round(ram_start, 1), "rows": rows}


def summarize(res: dict) -> dict:
    out = {k: v for k, v in res.items() if k != "rows"}
    out["grupy"] = {}
    for g in ("krotkie", "srednie", "dlugie"):
        sub = [r for r in res["rows"] if r["grupa"] == g]
        if not sub:
            continue
        ttfa = [r["ttfa_s"] for r in sub]
        kon = [r["koniec_s"] for r in sub]
        aud = sum(r["audio_s"] for r in sub)
        cpu = sum(r["cpu_s"] for r in sub)
        out["grupy"][g] = {
            "n": len(sub),
            "ttfa_med_ms": round(float(np.median(ttfa) * 1000), 1),
            "ttfa_p95_ms": round(float(np.percentile(ttfa, 95) * 1000), 1),
            "koniec_med_ms": round(float(np.median(kon) * 1000), 1),
            "koniec_p95_ms": round(float(np.percentile(kon, 95) * 1000), 1),
            "rtf": round(sum(kon) / aud, 2) if aud > 0 else 0.0,
            "cpu_na_s": round(cpu / aud, 2) if aud > 0 else 0.0,
        }
    return out


def main():
    items = json.load(open(sys.argv[1], encoding="utf-8"))
    # 18 zdań (6 krótkich, 6 średnich, 6 długich) — wystarczy do mediany i p95 na CPU Linuksa
    subset = (
        [x for x in items if x["grupa"] == "krotkie"][:6]
        + [x for x in items if x["grupa"] == "srednie"][:6]
        + [x for x in items if x["grupa"] == "dlugie"][:6]
    )
    which = sys.argv[2] if len(sys.argv) > 2 else "all"
    work = "/tmp/glos-colab-work"
    os.makedirs(work, exist_ok=True)

    cpu_model = ""
    try:
        for line in open("/proc/cpuinfo"):
            if line.startswith("model name"):
                cpu_model = line.split(":", 1)[1].strip()
                break
    except Exception:
        pass

    print("ENV:", json.dumps({
        "os": platform.platform(),
        "arch": platform.machine(),
        "cpu": cpu_model,
        "ncpu": os.cpu_count(),
        "threads": THREADS,
    }, ensure_ascii=False), flush=True)

    funcs = {
        "piper": bench_piper,
        "supertonic3": bench_supertonic3,
        "moss": bench_moss,
        "chatterbox": bench_chatterbox,
    }
    to_run = list(funcs.keys()) if which == "all" else [which]
    for name in to_run:
        res = funcs[name](work, subset)
        print("RESULT:" + json.dumps(summarize(res), ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
