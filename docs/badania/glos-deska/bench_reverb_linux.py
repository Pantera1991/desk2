"""Mierzy pomocnika reverb-tts-helper (--serve) na Linuksie bez GPU (4 i 8 wątków)."""
import json, os, platform, subprocess, sys, tempfile, time
import numpy as np
import soundfile as sf


def pid_rss_mb(pid: int) -> float:
    try:
        out = subprocess.check_output(["ps", "-o", "rss=", "-p", str(pid)], text=True).strip()
        return float(out) / 1024.0 if out else 0.0
    except Exception:
        return 0.0


def pid_cpu_s(pid: int) -> float:
    try:
        st = open(f"/proc/{pid}/stat").read().split()
        ticks = int(st[13]) + int(st[14])
        return ticks / os.sysconf(os.sysconf_names["SC_CLK_TCK"])
    except Exception:
        return 0.0


def run_bench(label: str, helper: str, model_dir: str, subset: list[dict]) -> dict:
    with tempfile.TemporaryDirectory(prefix="reverb-linux-") as tmpdir:
        t0 = time.perf_counter()
        proc = subprocess.Popen(
            [helper, "--model-dir", model_dir, "--language", "pl", "--voice", "pl_male_standard", "--serve", "--output-dir", tmpdir],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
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
                        err = proc.stderr.read() if proc.stderr else ""
                        raise RuntimeError(f"reverb-tts-helper zakończył się ({proc.poll()}): {err[-500:]}")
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

            # Pierwsze wywołanie ładuje model (leniwe ładowanie) + generuje „Gotowe.”
            w0, sr0, load_plus_first, _ = ask(1, "Gotowe.")
            ram_start = pid_rss_mb(proc.pid)
            peak_mb = ram_start

            rid = 2
            rows = []
            for it in subset:
                # Tak jak w Desku (reverb_session.rs): dzielenie po zdaniach
                parts = [s.strip() for s in it["tekst"].replace("? ", "?|").replace(". ", ".|").split("|") if s.strip()]
                ttfa = None
                cpu_sum = 0.0
                dur_sum = 0.0
                t_all = time.perf_counter()
                for p in parts:
                    rid += 1
                    w, sr, dt, dc = ask(rid, p)
                    if ttfa is None:
                        ttfa = time.perf_counter() - t_all
                    cpu_sum += dc
                    dur_sum += len(w) / float(sr)
                total = time.perf_counter() - t_all
                peak_mb = max(peak_mb, pid_rss_mb(proc.pid))
                rows.append({
                    "id": it["id"], "grupa": it["grupa"],
                    "ttfa_s": ttfa or total, "koniec_s": total,
                    "cpu_s": cpu_sum, "audio_s": dur_sum,
                })
                print(f"  [{label}] {it['id']} ({it['grupa']}): ttfa={ttfa:.2f}s koniec={total:.2f}s audio={dur_sum:.2f}s rtf={total/max(0.01,dur_sum):.2f}", flush=True)

            out = {
                "silnik": label,
                "start_plus_pierwsze_s": round(load_plus_first, 3),
                "ram_start_mb": round(ram_start, 1),
                "ram_mb": round(peak_mb, 1),
                "sr": sr0,
                "grupy": {},
            }
            for g in ("krotkie", "srednie", "dlugie"):
                sub = [r for r in rows if r["grupa"] == g]
                ttfa_l = [r["ttfa_s"] for r in sub]
                kon_l = [r["koniec_s"] for r in sub]
                aud = sum(r["audio_s"] for r in sub)
                cpu = sum(r["cpu_s"] for r in sub)
                out["grupy"][g] = {
                    "n": len(sub),
                    "ttfa_med_ms": round(float(np.median(ttfa_l) * 1000), 1),
                    "ttfa_p95_ms": round(float(np.percentile(ttfa_l, 95) * 1000), 1),
                    "koniec_med_ms": round(float(np.median(kon_l) * 1000), 1),
                    "koniec_p95_ms": round(float(np.percentile(kon_l, 95) * 1000), 1),
                    "rtf": round(sum(kon_l) / aud, 2) if aud > 0 else 0.0,
                    "cpu_na_s": round(cpu / aud, 2) if aud > 0 else 0.0,
                }
            return out
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


def main():
    items = json.load(open(sys.argv[1], encoding="utf-8"))
    # 12 zdań (4 krótkie, 4 średnie, 4 długie) — plus osobno zdania bez liczb i z liczbami
    subset = (
        [x for x in items if x["grupa"] == "krotkie"][:4]
        + [x for x in items if x["grupa"] == "srednie" and x["id"] in ("s09", "s15", "s18", "s22")]
        + [x for x in items if x["grupa"] == "dlugie"][:4]
    )
    cpu_model = ""
    for line in open("/proc/cpuinfo"):
        if line.startswith("model name"):
            cpu_model = line.split(":", 1)[1].strip()
            break
    print("ENV:", json.dumps({
        "os": platform.platform(), "arch": platform.machine(),
        "cpu": cpu_model, "ncpu": os.cpu_count(),
    }, ensure_ascii=False), flush=True)

    helper_4t, helper_8t, model_dir = sys.argv[2], sys.argv[3], sys.argv[4]
    res4 = run_bench("reverb-linux-4t", helper_4t, model_dir, subset)
    print("RESULT:" + json.dumps(res4, ensure_ascii=False), flush=True)
    res8 = run_bench("reverb-linux-8t", helper_8t, model_dir, subset)
    print("RESULT:" + json.dumps(res8, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
