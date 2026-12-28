"""Liczy wyniki sond. Użycie: python -I policz.py <folder próby> [--bledy ZESTAW]"""
import json
import os
import re
import sys

import jiwer
import numpy as np
from num2words import num2words

P = os.path.abspath(sys.argv[1])
REFS = json.load(open(os.path.join(P, "dane", "wzorce.json")))
ENGINES = ["tiny", "tiny-zywo", "tiny-podpowiedzi", "whisper", "parakeet"]


def norm(s):
    s = re.sub(r"[-–—/]", " ", s.lower())
    s = re.sub(r"\d+", lambda m: " " + num2words(int(m[0]), lang="pl") + " ", s)
    return " ".join(re.sub(r"[^\w\s]", "", s).split())


def words(events):
    """Tekst widoczny po każdym zdarzeniu sesji TinyASR: [(czas, tekst)]."""
    done, out = [], []
    for t, batch in events:
        if isinstance(batch, str):
            out.append((t, batch))
            continue
        shown = []
        for e in batch:
            if e["type"] == "commit":
                done += [w["text"] for w in e["words"]]
            elif e["type"] == "replace":
                done = [w["text"] for w in e["words"]]
            elif e["type"] == "partial":
                shown = [w["text"] for w in e["open"] + e["tail"]]
        out.append((t, " ".join(done + shown)))
    return out


def load(engine, group):
    path = os.path.join(P, "wyniki", f"{engine}.{group}.jsonl")
    if not os.path.exists(path):
        return None
    rows, extra = {}, {}
    for line in open(path):
        r = json.loads(line)
        if "plik" not in r:
            extra |= r
        elif r.get("rozgrzewka"):
            extra["pierwsze"] = r["czas"]
        else:
            g, name = r["plik"].split("/")[-2:]
            if "kawalki" in r:
                r["tekst"] = " ".join(w["text"] for piece in r["kawalki"] for w in piece)
            if "zdarzenia" in r:
                r["widac"] = words(r["zdarzenia"])
                r["tekst"] = r["widac"][-1][1]
            rows[f"{g}/{name[:-4]}"] = r
    # Kontrola: wszystkie nagrania zestawu są w wynikach.
    want = sum(1 for _ in open(os.path.join(P, "dane", group + ".lst")))
    if len(rows) != want:
        print(f"!! {engine}.{group}: {len(rows)} z {want}")
    return rows, extra


def counts(rows):
    out = []
    for k, r in rows.items():
        ref, hyp = norm(REFS[k]["ref"]), norm(r["tekst"])
        m = jiwer.process_words(ref, hyp)
        c = jiwer.process_characters(ref, hyp)
        out.append((m.substitutions + m.deletions + m.insertions, len(ref.split()), c.substitutions + c.deletions + c.insertions, len(ref), not hyp, m.substitutions + m.deletions + m.insertions == 0))
    return np.array(out, dtype=float)


def interval(c, rng=np.random.default_rng(1)):
    i = rng.integers(0, len(c), (4000, len(c)))
    w = c[i, 0].sum(1) / c[i, 1].sum(1)
    return np.percentile(w, [2.5, 97.5]) * 100


def terms(rows):
    exact = near = total = 0
    for k, r in rows.items():
        hyp = f" {norm(r['tekst'])} "
        for right, others in REFS[k].get("terms", []):
            total += 1
            ok = f" {norm(right)} " in hyp
            exact += ok
            near += ok or any(f" {norm(o)} " in hyp for o in others.split("|"))
    return exact, near, total


def ms(x):
    return f"{np.median(x) * 1000:.0f} / {np.percentile(x, 95) * 1000:.0f}"


if "--bledy" in sys.argv:
    group = sys.argv[sys.argv.index("--bledy") + 1]
    got = {e: load(e, group) for e in ENGINES}
    for k in next(v for v in got.values() if v)[0]:
        print("\n" + REFS[k]["ref"], f"[{k}]")
        for e, v in got.items():
            if v:
                print(f"   {e:17}{v[0][k]['tekst'].strip()}")
    sys.exit()

print("Błędne słowa % [95%], błędne znaki %, puste wyniki, zdania bez błędu")
for group in ["fleurs", "cv", "cv_szum", "pol", "pol_szum", "pol_cicho"]:
    print(f"-- {group}")
    for e in ENGINES:
        if (v := load(e, group)) is None:
            continue
        c = counts(v[0])
        lo, hi = interval(c)
        ex, near, total = terms(v[0])
        tech = f", terminy dokładnie {ex}/{total}, zrozumiale {near}/{total}" if total else ""
        print(f"{e:17} {c[:, 0].sum() / c[:, 1].sum() * 100:5.1f} [{lo:.1f}–{hi:.1f}]  {c[:, 2].sum() / c[:, 3].sum() * 100:5.1f}  puste {c[:, 4].sum():.0f}/{len(c)}  bez błędu {c[:, 5].sum():.0f}/{len(c)}{tech}")

print("\nBez mowy: co silnik napisał")
for e in ENGINES:
    if v := load(e, "bez_mowy"):
        print(f"{e:17}", [r["tekst"].strip() for r in v[0].values()])

print("\nPo puszczeniu klawisza, cała wypowiedź 2–10 s, ms (mediana / p95); CPU s na s dźwięku; start, pamięć")
for e in ENGINES:
    rows, extra = {}, {}
    for g in ("fleurs", "cv"):
        if v := load(e, g):
            rows |= v[0]
            extra = {k: max(x, extra.get(k, 0)) for k, x in v[1].items()}
    r = [r for r in rows.values() if 2 <= r["sek"] <= 10]
    if r:
        lat = [x.get("po_mowie", x["czas"]) for x in r]
        print(f"{e:17} n={len(r)}  {ms(lat)}  cpu {sum(x['cpu'] for x in r) / sum(x['sek'] for x in r):.2f}  {extra}")

print("\nNa żywo (zestaw zywo): pierwsze słowa od początku mowy, pierwsze słowo już ostateczne, koniec mowy → tekst; ms (mediana / p95); CPU")
for e in ["tiny-zywo", "whisper-zywo", "parakeet-zywo"]:
    if (v := load(e, "zywo")) is None:
        continue
    first, stays, end = [], [], []
    for k, r in v[0].items():
        last = norm(r["tekst"]).split()
        said = REFS[k]["onset"]
        first.append(next((t for t, s in r["widac"] if norm(s)), np.nan) - said)
        stays.append(next((t for t, s in r["widac"] if last and norm(s).split()[:1] == last[:1]), np.nan) - said)
        end.append(r["po_mowie"])
    print(f"{e:17} n={len(end)}  {ms(first)}  |  {ms(stays)}  |  {ms(end)}  cpu {sum(r['cpu'] for r in v[0].values()) / sum(r['sek'] for r in v[0].values()):.2f}  {v[1]}")
