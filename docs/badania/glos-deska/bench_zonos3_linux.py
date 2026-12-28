import http.client, json, os, platform, socket, subprocess, sys, time, urllib.request
import numpy as np

def pid_rss_mb(pid):
    try:
        out = subprocess.check_output(["ps", "-o", "rss=", "-p", str(pid)], text=True).strip()
        return float(out) / 1024.0 if out else 0.0
    except Exception:
        return 0.0

def pid_cpu_s(pid):
    try:
        st = open(f"/proc/{pid}/stat").read().split()
        ticks = int(st[13]) + int(st[14])
        return ticks / os.sysconf(os.sysconf_names["SC_CLK_TCK"])
    except Exception:
        return 0.0

items = json.load(open(sys.argv[1], encoding="utf-8"))
subset = (
    [x for x in items if x["grupa"] == "krotkie"][:6]
    + [x for x in items if x["grupa"] == "srednie"][:6]
    + [x for x in items if x["grupa"] == "dlugie"][:6]
)
bin_path = sys.argv[2]
mdir = sys.argv[3]

with socket.socket() as s:
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]

cpu_model = ""
for line in open("/proc/cpuinfo"):
    if line.startswith("model name"):
        cpu_model = line.split(":", 1)[1].strip()
        break
print("ENV:", json.dumps({"os": platform.platform(), "arch": platform.machine(), "cpu": cpu_model, "ncpu": os.cpu_count(), "threads": 4}), flush=True)

env = dict(os.environ, ZAC_THREADS="4", OMP_NUM_THREADS="4", ZONOS3_NO_WARMUP="1")
t0 = time.perf_counter()
proc = subprocess.Popen(
    [bin_path, f"{mdir}/backbone-ptq.gguf", "--zac", f"{mdir}/zac-keep2.gguf",
     "--cpu", "--zac-cpu", "--batch", "1", "--zac-threads", "4",
     "--stream-decode-default", "prefix", "--tts-default-voices-dir", f"{mdir}/voices",
     "--host", "127.0.0.1", "--port", str(port)],
    stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, env=env, text=True
)
try:
    for _ in range(1200):
        if proc.poll() is not None:
            raise RuntimeError(proc.stderr.read()[-800:])
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/v2/health", timeout=1) as r:
                if r.status == 200:
                    break
        except Exception:
            time.sleep(0.05)
    start_s = time.perf_counter() - t0
    ram_start = pid_rss_mb(proc.pid)
    peak_mb = [ram_start]
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/v2/speakers", timeout=5) as r:
        sp = json.loads(r.read().decode())
    sid = sp["speakers"][0]["id"]

    def synth(txt):
        
        body = json.dumps({"text": txt, "language": "pl", "stream": True, "seed": 42, "speaker_embedding_id": sid}).encode()
        c0 = pid_cpu_s(proc.pid)
        ts = time.perf_counter()
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=180)
        conn.request("POST", "/v2/generate", body=body, headers={"Content-Type": "application/json"})
        resp = conn.getresponse()
        if resp.status != 200:
            raise RuntimeError(f"HTTP {resp.status}: {resp.read().decode()}")
        buf = bytearray()
        ttfa = None
        while True:
            ch = resp.read(4096)
            if not ch: break
            if ttfa is None: ttfa = time.perf_counter() - ts
            buf.extend(ch)
        dt = time.perf_counter() - ts
        conn.close()
        dc = max(0.0, pid_cpu_s(proc.pid) - c0)
        peak_mb[0] = max(peak_mb[0], pid_rss_mb(proc.pid))
        dur = (len(buf) // 4) / 44100.0
        return (ttfa or dt), dt, dc, dur

    synth("Gotowe.")
    rows = []
    for it in subset:
        ttfa, dt, dc, dur = synth(it["tekst"])
        rows.append({"id": it["id"], "grupa": it["grupa"], "ttfa_s": ttfa, "koniec_s": dt, "cpu_s": dc, "audio_s": dur})
    out = {"silnik": "zonos3-mini", "start_s": round(start_s, 3), "ram_start_mb": round(ram_start, 1), "ram_mb": round(peak_mb[0], 1), "grupy": {}}
    for g in ("krotkie", "srednie", "dlugie"):
        sub = [r for r in rows if r["grupa"] == g]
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
    print("RESULT:" + json.dumps(out, ensure_ascii=False), flush=True)
finally:
    proc.terminate()
    proc.wait(timeout=5)
