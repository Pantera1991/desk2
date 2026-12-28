"""Zlicza metryki szybkości, pamięci i zrozumiałości (Whisper + TinyASR) oraz wypisuje błędne zdania.

Użycie:
  python -I policz.py <folder_proby> <zdania60.json> [--bledy SILNIK] [--json OUT.json]
"""
import json
import os
import re
import sys
from collections import Counter

import jiwer
import numpy as np
from num2words import num2words

ENGINES_ORDER = ["piper-gosia", "supertonic3", "moss-nano", "zonos3-mini", "chatterbox-q4", "reverb"]


def norm(s: str) -> str:
    s = s.lower()
    # Rozwiń skróty popularne w zapisie Whispera / TinyASR
    s = re.sub(r"\b(\d+)[,.](\d+)\b", lambda m: f" {num2words(int(m[1]), lang='pl')} {num2words(int(m[2]), lang='pl')} ", s)
    s = re.sub(r"[-–—/:]", " ", s)
    s = re.sub(r"\d+", lambda m: " " + num2words(int(m[0]), lang="pl") + " ", s)
    s = re.sub(r"[^\w\s]", " ", s)
    return " ".join(s.split())


def load_speed(root: str, engine: str):
    path = os.path.join(root, "wyniki", f"{engine}.jsonl")
    if not os.path.exists(path):
        return None
    meta, rows = {}, {}
    for line in open(path, encoding="utf-8"):
        r = json.loads(line)
        if r.get("etap") == "start":
            meta.update(r)
        elif r.get("etap") == "rozgrzewka":
            meta["rozgrzewka_s"] = r["czas_s"]
        elif r.get("etap") == "koniec":
            meta["pamiec_szczyt_mb"] = r["pamiec_szczyt_mb"]
        elif "id" in r:
            rows[r["id"]] = r
    return meta, rows


def load_stt(root: str, engine: str, variant: str, asr: str):
    path = os.path.join(root, "wyniki", "stt", f"{engine}.{variant}.{asr}.jsonl")
    if not os.path.exists(path):
        return None
    rows = {}
    for line in open(path, encoding="utf-8"):
        r = json.loads(line)
        if "plik" not in r or r.get("rozgrzewka"):
            continue
        stem = os.path.splitext(os.path.basename(r["plik"]))[0]
        if "kawalki" in r:
            txt = " ".join(w["text"] for piece in r["kawalki"] for w in piece)
        else:
            txt = r.get("tekst", "")
        rows[stem] = txt.strip()
    return rows


def bootstrap_ci(arr: np.ndarray, rng=np.random.default_rng(7)):
    idx = rng.integers(0, len(arr), (4000, len(arr)))
    wer = arr[idx, 0].sum(1) / np.maximum(1.0, arr[idx, 1].sum(1))
    lo, hi = np.percentile(wer, [2.5, 97.5]) * 100.0
    return float(lo), float(hi)


def eval_pair(items: list[dict], hyps: dict[str, str]):
    """Ocenia transkrypcje przeciwko `oczekiwane` (i dopuszcza też formę zapisu `tekst` dla liczb/skrótów)."""
    rows = []
    details = []
    for it in items:
        sid = it["id"]
        hyp_raw = hyps.get(sid, "")
        hyp = norm(hyp_raw)
        # Bierzemy korzystniejsze z (oczekiwane, tekst) — bo Whisper czasem zapisze „14:30”, a czasem „czternastej trzydzieści”
        ref_exp = norm(it["oczekiwane"])
        ref_raw = norm(it["tekst"])
        m1 = jiwer.process_words(ref_exp, hyp)
        m2 = jiwer.process_words(ref_raw, hyp)
        e1 = m1.substitutions + m1.deletions + m1.insertions
        e2 = m2.substitutions + m2.deletions + m2.insertions
        if e2 / max(1, len(ref_raw.split())) < e1 / max(1, len(ref_exp.split())):
            ref, m = ref_raw, m2
        else:
            ref, m = ref_exp, m1
        c = jiwer.process_characters(ref, hyp)
        w_err = m.substitutions + m.deletions + m.insertions
        w_tot = max(1, len(ref.split()))
        c_err = c.substitutions + c.deletions + c.insertions
        c_tot = max(1, len(ref))
        rows.append((w_err, w_tot, c_err, c_tot, 1.0 if not hyp else 0.0, 1.0 if w_err == 0 else 0.0))
        details.append({
            "id": sid,
            "grupa": it["grupa"],
            "kategorie": it["kategorie"],
            "tekst": it["tekst"],
            "hyp": hyp_raw,
            "wer": w_err / w_tot,
            "cer": c_err / c_tot,
            "w_err": w_err,
            "w_tot": w_tot,
        })
    arr = np.array(rows, dtype=float)
    wer_pct = float(arr[:, 0].sum() / arr[:, 1].sum() * 100.0)
    cer_pct = float(arr[:, 2].sum() / arr[:, 3].sum() * 100.0)
    lo, hi = bootstrap_ci(arr)
    return {
        "wer": round(wer_pct, 1),
        "ci": [round(lo, 1), round(hi, 1)],
        "cer": round(cer_pct, 1),
        "puste": int(arr[:, 4].sum()),
        "bez_bledu": int(arr[:, 5].sum()),
        "n": len(items),
        "details": details,
    }


def detect_issues(items: list[dict], speed_rows: dict, w_hyps: dict, t_hyps: dict):
    """Wykrywa podejrzane zdania: ucięcia, powtórzenia, czytanie liter, błędy wymowy."""
    issues = []
    for it in items:
        sid = it["id"]
        txt = it["tekst"]
        wh = (w_hyps or {}).get(sid, "")
        th = (t_hyps or {}).get(sid, "")
        sp = (speed_rows or {}).get(sid, {})
        dur = sp.get("audio_s", 0.0)
        chars = len(txt)
        flags = []

        # 1. Ucięcie / zbyt krótkie albo zbyt długie audio (typowo 10-20 znaków/s w polskim)
        if dur < 0.25 or (chars >= 20 and dur < chars / 28.0):
            flags.append(f"ucięcie/za krótkie ({dur:.2f}s dla {chars} zn.)")
        if chars >= 10 and dur > max(6.0, chars / 4.0):
            flags.append(f"przeciągnięte/halucynacja ({dur:.2f}s dla {chars} zn.)")

        # 2. Powtórzenia w transkrypcji Whispera
        words = norm(wh).split()
        for k in range(len(words) - 1):
            if words[k] == words[k + 1] and len(words[k]) >= 2:
                flags.append(f"powtórzenie („{words[k]} {words[k+1]}”)")
                break
        if len(words) >= 6:
            bigrams = [" ".join(words[i:i+2]) for i in range(len(words) - 1)]
            most, cnt = Counter(bigrams).most_common(1)[0]
            if cnt >= 2 and most not in ("dwa tysiące", "sto dwadzieścia"):
                flags.append(f"powtórzona fraza („{most}” x{cnt})")

        # 3. Czytanie liter (ciąg pojedynczych liter lub sylab)
        if re.search(r"\b[a-ząćęłńóśźż]\s+[a-ząćęłńóśźż]\s+[a-ząćęłńóśźż]\b", wh.lower()):
            flags.append("czytanie liter")

        # 4. Wysoki WER u obu ASR (czyli realny błąd wymowy / akcentu / pominięcie, nie kaprys jednego ASR)
        ref_n = norm(it["oczekiwane"])
        ref_r = norm(it["tekst"])
        def best_wer(h):
            hn = norm(h)
            w1 = jiwer.wer(ref_n, hn) if ref_n else 0.0
            w2 = jiwer.wer(ref_r, hn) if ref_r else 0.0
            return min(w1, w2)
        ww = best_wer(wh)
        tw = best_wer(th)
        if ww >= 0.35 and tw >= 0.35:
            flags.append(f"duży błąd (W:{ww*100:.0f}% T:{tw*100:.0f}%)")
        elif ww >= 0.50 or not norm(wh):
            flags.append(f"Whisper błąd ({ww*100:.0f}%)")

        if flags:
            issues.append({
                "id": sid, "grupa": it["grupa"], "kategorie": it["kategorie"],
                "tekst": txt, "whisper": wh, "tinyasr": th,
                "audio_s": dur, "flagi": flags,
            })
    return issues


def ms_pair(vals):
    if not vals:
        return "—"
    return f"{np.median(vals)*1000:.0f} / {np.percentile(vals, 95)*1000:.0f}"


def main():
    root = os.path.abspath(sys.argv[1])
    items = json.load(open(os.path.abspath(sys.argv[2]), encoding="utf-8"))

    if "--bledy" in sys.argv:
        eng = sys.argv[sys.argv.index("--bledy") + 1]
        sp = load_speed(root, eng)
        wh = load_stt(root, eng, "czyste", "whisper")
        th = load_stt(root, eng, "czyste", "tiny")
        issues = detect_issues(items, sp[1] if sp else {}, wh, th)
        print(f"=== Problematyczne zdania dla {eng}: {len(issues)}/{len(items)} ===")
        for x in issues:
            print(f"[{x['id']}] ({','.join(x['kategorie'])}) {', '.join(x['flagi'])}")
            print(f"  TEKST:   {x['tekst']}")
            print(f"  Whisper: {x['whisper']}")
            print(f"  TinyASR: {x['tinyasr']}")
        return

    summary = {}
    print("=== SZYBKOŚĆ I PAMIĘĆ (ms: mediana / p95) ===")
    for eng in ENGINES_ORDER:
        loaded = load_speed(root, eng)
        if not loaded:
            continue
        meta, rows = loaded
        s_eng = {"meta": meta, "szybkosc": {}, "stt": {}, "kategorie": {}}
        print(f"\n-- {eng} ({meta.get('glos')}, stream={meta.get('strumieniowanie')}, start={meta.get('start_s')}s, RAM={meta.get('pamiec_start_mb')}/{meta.get('pamiec_szczyt_mb')} MB)")
        for g in ("krotkie", "srednie", "dlugie"):
            sub = [r for r in rows.values() if r["grupa"] == g]
            ttfa = [r["ttfa_s"] for r in sub]
            kon = [r["koniec_s"] for r in sub]
            aud = sum(r["audio_s"] for r in sub)
            cpu = sum(r["cpu_s"] for r in sub)
            rtf = sum(kon) / aud if aud > 0 else 0.0
            cpu_per_s = cpu / aud if aud > 0 else 0.0
            s_eng["szybkosc"][g] = {
                "n": len(sub),
                "ttfa_med_ms": round(float(np.median(ttfa) * 1000), 1),
                "ttfa_p95_ms": round(float(np.percentile(ttfa, 95) * 1000), 1),
                "koniec_med_ms": round(float(np.median(kon) * 1000), 1),
                "koniec_p95_ms": round(float(np.percentile(kon, 95) * 1000), 1),
                "rtf": round(rtf, 3),
                "cpu_na_s": round(cpu_per_s, 3),
                "audio_sr_s": round(aud / len(sub), 2) if sub else 0.0,
            }
            print(f"  {g:8s} n={len(sub):2d}  TTFA {ms_pair(ttfa):13s} ms  koniec {ms_pair(kon):13s} ms  RTF={rtf:.2f}  CPU/s={cpu_per_s:.2f}")

        # STT
        for var in ("czyste", "telefon", "telefon_szum"):
            s_eng["stt"][var] = {}
            for asr in ("whisper", "tiny"):
                hyps = load_stt(root, eng, var, asr)
                if not hyps:
                    continue
                ev = eval_pair(items, hyps)
                s_eng["stt"][var][asr] = {k: v for k, v in ev.items() if k != "details"}
                if var == "czyste" and asr == "whisper":
                    # Zlicz WER wg kategorii
                    cats = sorted({c for it in items for c in it["kategorie"]})
                    for c in cats:
                        sub_d = [d for d in ev["details"] if c in d["kategorie"]]
                        w_e = sum(d["w_err"] for d in sub_d)
                        w_t = sum(d["w_tot"] for d in sub_d)
                        s_eng["kategorie"][c] = round(w_e / max(1, w_t) * 100.0, 1)

        # Problematyczne zdania (na czystym)
        wh = load_stt(root, eng, "czyste", "whisper")
        th = load_stt(root, eng, "czyste", "tiny")
        issues = detect_issues(items, rows, wh, th)
        s_eng["problemy_n"] = len(issues)
        s_eng["problemy"] = issues
        summary[eng] = s_eng

    print("\n=== ZROZUMIAŁOŚĆ (WER % [95% CI] / CER % / bez błędu) ===")
    for var in ("czyste", "telefon", "telefon_szum"):
        print(f"\n-- {var} --")
        for eng, d in summary.items():
            line = f"{eng:15s}"
            for asr in ("whisper", "tiny"):
                v = d["stt"].get(var, {}).get(asr)
                if v:
                    line += f"  {asr}: {v['wer']:4.1f}% [{v['ci'][0]:4.1f}-{v['ci'][1]:4.1f}] (CER {v['cer']:4.1f}%, ok {v['bez_bledu']:2d}/60, puste {v['puste']})"
            print(line)

    if "--json" in sys.argv:
        out_p = sys.argv[sys.argv.index("--json") + 1]
        with open(out_p, "w", encoding="utf-8") as f:
            json.dump(summary, f, ensure_ascii=False, indent=2)
        print(f"\nZapisano podsumowanie JSON -> {out_p}")


if __name__ == "__main__":
    main()
