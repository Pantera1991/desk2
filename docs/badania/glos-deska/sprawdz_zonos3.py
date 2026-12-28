"""Weryfikacja ZONOS3-Mini pod kątem wdrożenia w Desku:
  1. Próg TTFA na Macu: osobno Metal GPU (domyślny na Apple Silicon) i CPU 4 wątki.
  2. Spójność głosu: 5 powtórzeń tego samego zdania (różne seedy) + 5 różnych zdań pod rząd + determinizm (ten sam seed).
     Mierzy medianę wysokości F0 (Hz) i cosinusowe podobieństwo MFCC wewnątrz głosu vs między różnymi głosami.
  3. Krótkie zdania („Klikam Zapisz.”, „Tak.”, „Gotowe.”, „Nie.”, „Słucham.”, „Chwileczkę.”, „Przerwane.”,
     „Zapisane.”, „Sprawdzam logi.”, „Otwieram ustawienia.”) dla wszystkich 4 polskich głosów (Marek, Piotr, Anna, Kasia)
     z short_text="auto" + polskie LACI + start_immediately=True.
  4. Pełne 60 zdań z głosem Marek.npy + short_text="auto" (do szybkiej weryfikacji TinyASR).

Użycie:
  nice -n 10 python -I sprawdz_zonos3.py <folder_proby> <zdania60.json>
"""
import http.client
import json
import os
import socket
import subprocess
import sys
import time
import urllib.request

import librosa
import numpy as np
import soundfile as sf

SHORT_10 = [
    ("sh01", "Klikam Zapisz."),
    ("sh02", "Tak."),
    ("sh03", "Gotowe."),
    ("sh04", "Nie."),
    ("sh05", "Słucham."),
    ("sh06", "Chwileczkę."),
    ("sh07", "Przerwane."),
    ("sh08", "Zapisane."),
    ("sh09", "Sprawdzam logi."),
    ("sh10", "Otwieram ustawienia."),
]

CONSIST_SENTENCES = [
    "Spotkanie w biurze zaczyna się o 14:30.",
    "Claude sprawdził nowy commit bez konfliktów.",
    "Czy mam uruchomić testy przed wdrożeniem?",
    "Zapisano 37 zmian w 9 plikach.",
    "Od 1 lutego używamy jednego lokalnego głosu.",
]


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def pid_rss_mb(pid: int) -> float:
    try:
        out = subprocess.check_output(["ps", "-o", "rss=", "-p", str(pid)], text=True).strip()
        return float(out) / 1024.0 if out else 0.0
    except Exception:
        return 0.0


def start_server(root: str, use_gpu: bool):
    z = os.path.join(root, "kod", "zonos3")
    mdir = os.path.join(root, "modele", "zonos3-mini", "gguf")
    vdir = os.path.join(root, "zonos3-glosy", "profile_npy")
    laci_pl = os.path.join(z, "assets", "laci_heads", "zonos3_mini_heads_pl.json")
    port = free_port()
    cmd = [
        os.path.join(z, "servers", "ggml", "build", "zonos3-server"),
        os.path.join(mdir, "backbone-ptq-edit.gguf"),
        "--zac", os.path.join(mdir, "zac-keep2.gguf"),
        "--laci-heads", f"pl={laci_pl}",
        "--tts-default-voices-dir", vdir,
        "--batch", "1", "--zac-threads", "4",
        "--stream-decode-default", "prefix",
        "--host", "127.0.0.1", "--port", str(port),
    ]
    if use_gpu:
        cmd.append("--gpu")
    else:
        cmd += ["--cpu", "--zac-cpu"]
    env = dict(os.environ, ZAC_THREADS="4", OMP_NUM_THREADS="4", ZONOS3_NO_WARMUP="1")
    t0 = time.perf_counter()
    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, env=env, text=True)
    for _ in range(600):
        if proc.poll() is not None:
            raise RuntimeError(proc.stderr.read()[-800:])
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/v2/health", timeout=1) as r:
                if r.status == 200:
                    break
        except Exception:
            time.sleep(0.05)
    start_s = time.perf_counter() - t0
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/v2/speakers", timeout=5) as r:
        sp_list = json.loads(r.read().decode()).get("speakers", [])
    sp_map = {}
    for sp in sp_list:
        for nm in ("Marek", "Piotr", "Anna", "Kasia"):
            if nm.lower() in str(sp).lower():
                sp_map[nm] = sp["id"]
    return proc, port, start_s, sp_map


def gen_stream(port: int, text: str, sp_id: str, seed: int = 42, short_auto: bool = True):
    payload = {
        "text": text,
        "language": "pl",
        "stream": True,
        "seed": seed,
        "short_text": "auto" if short_auto else "off",
        "start_immediately": True,
        "speaker_mode": "embedding",
        "speaker_embedding_id": sp_id,
    }
    body = json.dumps(payload).encode("utf-8")
    ts = time.perf_counter()
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=120)
    conn.request("POST", "/v2/generate", body=body, headers={"Content-Type": "application/json"})
    resp = conn.getresponse()
    if resp.status != 200:
        err = resp.read().decode("utf-8", errors="replace")
        conn.close()
        raise RuntimeError(f"HTTP {resp.status}: {err}")
    buf = bytearray()
    ttfa = None
    while True:
        ch = resp.read(4096)
        if not ch:
            break
        if ttfa is None and ch:
            ttfa = time.perf_counter() - ts
        buf.extend(ch)
    total = time.perf_counter() - ts
    conn.close()
    w = np.frombuffer(buf[: (len(buf) // 4) * 4], dtype=np.float32).copy()
    return w, (ttfa or total), total


def voice_features(w: np.ndarray, sr: int = 44100):
    w16 = librosa.resample(w, orig_sr=sr, target_sr=16000)
    # Trim leading/trailing silence
    wt, _ = librosa.effects.trim(w16, top_db=28)
    if len(wt) < 1600:
        wt = w16
    mfcc = librosa.feature.mfcc(y=wt, sr=16000, n_mfcc=20).mean(axis=1)
    mfcc = mfcc / (np.linalg.norm(mfcc) + 1e-8)
    f0 = librosa.yin(wt, fmin=65, fmax=360, sr=16000)
    f0 = f0[np.isfinite(f0) & (f0 > 70) & (f0 < 350)]
    med_f0 = float(np.median(f0)) if len(f0) else 0.0
    return mfcc, med_f0


def mean_pairwise_cos(vecs: list[np.ndarray]) -> tuple[float, float]:
    vals = []
    for i in range(len(vecs)):
        for j in range(i + 1, len(vecs)):
            vals.append(float(np.dot(vecs[i], vecs[j])))
    return (float(np.mean(vals)), float(np.min(vals))) if vals else (0.0, 0.0)


def main():
    root = os.path.abspath(sys.argv[1])
    items = json.load(open(os.path.abspath(sys.argv[2]), encoding="utf-8"))
    out_base = os.path.join(root, "zonos3-weryfikacja")
    os.makedirs(out_base, exist_ok=True)
    report = {}

    # 1. Pomiar na Metal GPU (domyślny na Macu) + spójność + krótkie zdania + 60 zdań Marek.npy
    proc, port, start_s, sp_map = start_server(root, use_gpu=True)
    try:
        gen_stream(port, "Gotowe.", sp_map["Marek"])  # rozgrzewka
        ram_start = pid_rss_mb(proc.pid)

        # 1a. Szybkość na Mac Metal GPU (60 zdań Marek.npy + short_text=auto)
        os.makedirs(os.path.join(out_base, "marek60"), exist_ok=True)
        rows_gpu = []
        for it in items:
            w, ttfa, total = gen_stream(port, it["tekst"], sp_map["Marek"], seed=42, short_auto=True)
            sf.write(os.path.join(out_base, "marek60", f"{it['id']}.wav"), np.clip(w, -1, 1), 44100, subtype="PCM_16")
            rows_gpu.append({"id": it["id"], "grupa": it["grupa"], "ttfa_s": ttfa, "koniec_s": total, "audio_s": len(w) / 44100.0})
        ram_peak_gpu = pid_rss_mb(proc.pid)

        def agg(rows):
            res = {}
            for g in ("krotkie", "srednie", "dlugie"):
                sub = [r for r in rows if r["grupa"] == g]
                if not sub:
                    continue
                t = [r["ttfa_s"] * 1000 for r in sub]
                k = [r["koniec_s"] * 1000 for r in sub]
                aud = sum(r["audio_s"] for r in sub)
                res[g] = {
                    "n": len(sub),
                    "ttfa_med_ms": round(float(np.median(t)), 1),
                    "ttfa_p95_ms": round(float(np.percentile(t, 95)), 1),
                    "koniec_med_ms": round(float(np.median(k)), 1),
                    "koniec_p95_ms": round(float(np.percentile(k, 95)), 1),
                    "rtf": round(sum(r["koniec_s"] for r in sub) / max(0.01, aud), 3),
                }
            return res

        report["mac_metal"] = {"start_s": round(start_s, 3), "ram_start_mb": round(ram_start, 1), "ram_peak_mb": round(ram_peak_gpu, 1), "grupy": agg(rows_gpu)}
        print("MAC_METAL:", json.dumps(report["mac_metal"], ensure_ascii=False), flush=True)

        # 1b. Krótkie zdania (10 szt.) dla wszystkich 4 głosów
        os.makedirs(os.path.join(out_base, "krotkie4"), exist_ok=True)
        short_meta = {}
        for nm in ("Marek", "Piotr", "Anna", "Kasia"):
            short_meta[nm] = []
            for sid, txt in SHORT_10:
                w, ttfa, total = gen_stream(port, txt, sp_map[nm], seed=42, short_auto=True)
                p = os.path.join(out_base, "krotkie4", f"{nm}_{sid}.wav")
                sf.write(p, np.clip(w, -1, 1), 44100, subtype="PCM_16")
                short_meta[nm].append({"id": sid, "tekst": txt, "dur_s": round(len(w) / 44100.0, 2), "ttfa_ms": round(ttfa * 1000, 1)})
        report["krotkie4"] = short_meta

        # 1c. Spójność głosu: 5x to samo zdanie (różne seedy) + 5 różnych zdań + 2x ten sam seed
        cons = {}
        voice_centroids = {}
        for nm in ("Marek", "Piotr", "Anna", "Kasia"):
            same_vecs, same_f0 = [], []
            for sd in (10, 20, 30, 40, 50):
                w, _, _ = gen_stream(port, CONSIST_SENTENCES[0], sp_map[nm], seed=sd, short_auto=True)
                v, f0 = voice_features(w)
                same_vecs.append(v)
                same_f0.append(f0)
            diff_vecs, diff_f0 = [], []
            for idx_s, txt in enumerate(CONSIST_SENTENCES):
                w, _, _ = gen_stream(port, txt, sp_map[nm], seed=100 + idx_s, short_auto=True)
                v, f0 = voice_features(w)
                diff_vecs.append(v)
                diff_f0.append(f0)
            # Determinizm (ten sam seed=42 dwa razy)
            w_a, _, _ = gen_stream(port, "Klikam Zapisz.", sp_map[nm], seed=42, short_auto=True)
            w_b, _, _ = gen_stream(port, "Klikam Zapisz.", sp_map[nm], seed=42, short_auto=True)
            same_len_det = (len(w_a) == len(w_b)) and float(np.max(np.abs(w_a - w_b))) < 1e-4

            c_same_mean, c_same_min = mean_pairwise_cos(same_vecs)
            c_diff_mean, c_diff_min = mean_pairwise_cos(diff_vecs)
            voice_centroids[nm] = np.mean(diff_vecs, axis=0)
            voice_centroids[nm] /= (np.linalg.norm(voice_centroids[nm]) + 1e-8)
            cons[nm] = {
                "same_sent_mfcc_cos_mean": round(c_same_mean, 4),
                "same_sent_mfcc_cos_min": round(c_same_min, 4),
                "same_sent_f0_hz": [round(x, 1) for x in same_f0],
                "same_sent_f0_std_hz": round(float(np.std(same_f0)), 1),
                "diff_sent_mfcc_cos_mean": round(c_diff_mean, 4),
                "diff_sent_mfcc_cos_min": round(c_diff_min, 4),
                "diff_sent_f0_hz": [round(x, 1) for x in diff_f0],
                "diff_sent_f0_std_hz": round(float(np.std(diff_f0)), 1),
                "deterministyczny_seed42": same_len_det,
            }
        # Podobieństwo między różnymi głosami (dla skali odniesienia)
        cross = {}
        names = list(voice_centroids.keys())
        for i in range(len(names)):
            for j in range(i + 1, len(names)):
                cross[f"{names[i]}-{names[j]}"] = round(float(np.dot(voice_centroids[names[i]], voice_centroids[names[j]])), 4)
        report["spojnosc"] = {"wewnatrz": cons, "miedzy_glosami": cross}
        print("SPOJNOSC:", json.dumps(report["spojnosc"], ensure_ascii=False), flush=True)
    finally:
        proc.terminate()
        proc.wait(timeout=5)

    # 2. Czysty pomiar Mac CPU (4 wątki, speaker_mode=embedding + short_text=auto) na 18 zdaniach (6+6+6)
    proc_c, port_c, start_c, sp_map_c = start_server(root, use_gpu=False)
    try:
        gen_stream(port_c, "Gotowe.", sp_map_c["Marek"])
        ram_c0 = pid_rss_mb(proc_c.pid)
        subset = (
            [x for x in items if x["grupa"] == "krotkie"][:6]
            + [x for x in items if x["grupa"] == "srednie"][:6]
            + [x for x in items if x["grupa"] == "dlugie"][:6]
        )
        rows_cpu = []
        for it in subset:
            w, ttfa, total = gen_stream(port_c, it["tekst"], sp_map_c["Marek"], seed=42, short_auto=True)
            rows_cpu.append({"id": it["id"], "grupa": it["grupa"], "ttfa_s": ttfa, "koniec_s": total, "audio_s": len(w) / 44100.0})
        ram_c1 = pid_rss_mb(proc_c.pid)
        report["mac_cpu_4t"] = {"start_s": round(start_c, 3), "ram_start_mb": round(ram_c0, 1), "ram_peak_mb": round(ram_c1, 1), "grupy": agg(rows_cpu)}
        print("MAC_CPU_4T:", json.dumps(report["mac_cpu_4t"], ensure_ascii=False), flush=True)
    finally:
        proc_c.terminate()
        proc_c.wait(timeout=5)

    out_json = os.path.join(out_base, "weryfikacja_zonos3.json")
    with open(out_json, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    print("DONE ->", out_json)


if __name__ == "__main__":
    main()
