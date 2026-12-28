"""Przygotowuje nagrania do próby: 16 kHz mono, obróbka jak `prepare_stt_audio` w apps/desktop/src-tauri/src/voice/mic.rs.

Użycie: python -I przygotuj.py <folder próby>
Czyta dane/fleurs i dane/cv, polecenia robi z głosów syntetycznych (say -o oraz Piper, tylko do pliku).
Zapisuje dane/wav/<zestaw>/*.wav, listy dane/<zestaw>.lst i wzorce dane/wzorce.json.
"""
import json
import os
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import soundfile as sf
from scipy.signal import lfilter

RATE = 16000
ROOT = os.path.abspath(sys.argv[1])
DATA = os.path.join(ROOT, "dane")
MAX_S = 14.0  # Desk tnie wypowiedź po 14 s (vad.rs, MAX_SECS)

# (jak zapisane, jak wymawia to Polak, [(termin, inne zrozumiałe zapisy)])
COMMANDS = [
    ("Zrób commit na branchu.", "Zrób komit na branczu.", [("commit", "komit"), ("branchu", "branczu")]),
    ("Odpal Codexa w worktree.", "Odpal kodeksa w łorktri.", [("codexa", "kodeksa|codeksa|kodexa"), ("worktree", "work tree|worktri|łorktri|work three")]),
    ("Zrób push na main.", "Zrób pusz na mejn.", [("push", "pusz"), ("main", "mejn|mein")]),
    ("Otwórz nowy terminal.", None, []),
    ("Zmerguj ten branch do maina.", "Zmerdżuj ten brancz do mejna.", [("zmerguj", "zmerdżuj|zmerge'uj|zmergeuj"), ("branch", "brancz"), ("maina", "mejna|meina|main'a")]),
    ("Uruchom testy w Vitest.", "Uruchom testy w witest.", [("vitest", "witest|vi test|v test")]),
    ("Pokaż diff z ostatniego commita.", "Pokaż dif z ostatniego komita.", [("diff", "dif"), ("commita", "komita|commit'a")]),
    ("Zrób rebase na main.", "Zrób ribejs na mejn.", [("rebase", "ribejs|re base|rebejs"), ("main", "mejn|mein")]),
    ("Otwórz pull requesta na GitHubie.", "Otwórz pul rekłesta na githabie.", [("pull requesta", "pul requesta|pull request'a|pulrequesta|pullrequesta|pul rekwesta|pul rekłesta"), ("githubie", "githabie|git hubie|github'ie")]),
    ("Przełącz Claude'a na model Opus.", "Przełącz kloda na model opus.", [("claude'a", "claudea|clauda|kloda|cloda|claude"), ("opus", "opus")]),
    ("Sprawdź logi z deploya.", "Sprawdź logi z diploja.", [("deploya", "deploy'a|deploja|diploja|deploy")]),
    ("Zrestartuj serwer dev.", "Zrestartuj serwer dew.", [("dev", "dew|def")]),
    ("Dodaj endpoint do API.", "Dodaj endpojnt do api.", [("endpoint", "endpojnt|end point"), ("api", "api")]),
    ("Napraw błąd w TypeScripcie.", "Napraw błąd w tajpskrypcie.", [("typescripcie", "typeskrypcie|tajpskrypcie|type scripcie|typescript'cie|type skrypcie")]),
    ("Zrób code review tego pliku.", "Zrób kod riwju tego pliku.", [("code review", "kod review|kod riwju|code riview")]),
    ("Wyślij to do Gemini.", "Wyślij to do dżeminaj.", [("gemini", "dżeminaj|geminai|jemini|gemin ai")]),
    ("Zainstaluj paczkę przez npm.", "Zainstaluj paczkę przez en pe em.", [("npm", "enpeem|n p m|en pe em")]),
    ("Zatrzymaj tego bota.", None, []),
    ("Pokaż limity konta.", None, []),
    ("Zamknij wszystkie sesje.", None, []),
    ("Odpal build na Linuksie.", "Odpal bild na linuksie.", [("build", "bild"), ("linuksie", "linuxie")]),
    ("Wgraj nową wersję na TestFlight.", "Wgraj nową wersję na testflajt.", [("testflight", "test flight|testflajt|test flajt")]),
    ("Cofnij ostatni commit i zrób nowy branch.", "Cofnij ostatni komit i zrób nowy brancz.", [("commit", "komit"), ("branch", "brancz")]),
    ("Zmień prompt dla agenta.", None, [("prompt", "prompt")]),
    ("Otwórz plik README w edytorze.", "Otwórz plik ridmi w edytorze.", [("readme", "ridmi|read me")]),
    ("Dodaj workflow do GitHub Actions.", "Dodaj łorkfloł do githab akszyns.", [("workflow", "work flow|łorkfloł|workflou"), ("github actions", "githab actions|git hub actions|githab akszyns|github akcjons")]),
    ("Włącz dark mode w ustawieniach.", "Włącz dark mołd w ustawieniach.", [("dark mode", "darkmode|dark mołd|dark mod")]),
    ("Pokaż koszt tokenów z dzisiaj.", None, []),
]


# Hasło nasłuchu i krótkie polecenie po nim (wake.rs wymaga hasła na początku).
WAKE = ["Hej Desk, otwórz konta.", "Hej Desk, nowy projekt.", "Hej Desk, zablokuj.", "Hej Desk, pokaż limity.", "Hej Desk, otwórz ustawienia.", "Hej Desk, wyślij."]


def prepare(x):
    """Górnoprzepustowy ~80 Hz i łagodne wzmocnienie, jak w Desku."""
    y = lfilter([0.97, -0.97], [1, -0.97], x - x[0])
    peak = np.abs(y).max()
    if 0.015 < peak < 0.65:
        y = np.clip(y * min(0.72 / peak, 4.0), -1, 1)
    return y.astype(np.float32)


def trim(x, before=0.5, after=0.2):
    """0,5 s przed mową (jak PRE_ROLL) i 0,2 s po niej: tyle zostaje, zanim człowiek puści klawisz."""
    n = RATE // 50
    rms = np.sqrt((x[: len(x) // n * n].reshape(-1, n) ** 2).mean(1))
    loud = np.flatnonzero(rms > rms.max() * 0.03)
    start, end = loud[0] * n, (loud[-1] + 1) * n
    # Mikrofon zawsze ma ciszę przed mową i po niej, plik z syntezy nie: brakujące dopełniamy.
    x = np.pad(x, (int(before * RATE), int(after * RATE)))
    return x[start : end + int((before + after) * RATE)], before


def pink(n, rng):
    f = np.fft.rfft(rng.standard_normal(n))
    f[1:] /= np.sqrt(np.arange(1, len(f)))
    y = np.fft.irfft(f, n)
    return y / np.sqrt((y**2).mean())


def read(path):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-ac", "1", "-ar", str(RATE), "-f", "f32le", "-"], capture_output=True, check=True, timeout=30).stdout
    return np.frombuffer(raw, dtype=np.float32).astype(np.float64)


def synthesize(job):
    voice, i, text = job
    out = os.path.join(DATA, "synteza", f"{voice}_{i:02d}.wav")
    if not os.path.exists(out):
        if voice == "zosia":
            cmd = ["say", "-v", "Zosia", "-o", out, "--data-format=LEI16@22050", text]
        else:
            m = os.path.expanduser("~/Library/Application Support/desk/voice/vits-piper-pl_PL-gosia-medium")
            cmd = [os.environ["SHERPA_TTS"], f"--vits-model={m}/pl_PL-gosia-medium.onnx", f"--vits-tokens={m}/tokens.txt", f"--vits-data-dir={m}/espeak-ng-data", f"--output-filename={out}", text]
        subprocess.run(cmd, check=True, capture_output=True, timeout=60)
    return voice, i, read(out)


def main():
    rng = np.random.default_rng(7)
    refs, lists = {}, {}

    def save(group, name, x, ref, onset, **more):
        folder = os.path.join(DATA, "wav", group)
        os.makedirs(folder, exist_ok=True)
        path = os.path.join(folder, name + ".wav")
        sf.write(path, prepare(x), RATE, subtype="PCM_16")
        refs[f"{group}/{name}"] = {"ref": ref, "onset": onset, "sec": len(x) / RATE, **more}
        lists.setdefault(group, []).append(path)

    tsv = {}
    for line in open(os.path.join(DATA, "fleurs", "test.tsv"), encoding="utf-8"):
        _, name, raw, *_ = line.split("\t")
        tsv[name] = raw
    folder = os.path.join(DATA, "fleurs", "test")
    # Bez liczb zapisanych cyframi: tam różnica jest w zapisie, nie w słyszeniu. Każde zdanie raz.
    seen, names = set(), []
    for name in sorted(os.listdir(folder)):
        if name in tsv and not re.search(r"\d", tsv[name]) and tsv[name] not in seen:
            seen.add(tsv[name])
            names.append(name)
    with ThreadPoolExecutor(6) as pool:
        for name, x in zip(names, pool.map(lambda n: read(os.path.join(folder, n)) if os.path.getsize(os.path.join(folder, n)) > 40000 else None, names)):
            if x is None or len(lists.get("fleurs", [])) == 50:
                continue
            x, onset = trim(x)
            if 2 <= len(x) / RATE <= MAX_S:
                save("fleurs", name[:-4], x, tsv[name], onset)

        rows = [r["row"] | {"id": "cv_%04d" % r["row_idx"]} for r in json.load(open(os.path.join(DATA, "cv", "rows.json")))["rows"]]
        rows = [r for r in rows if not re.search(r"\d", r["sentence"])]
        for r, x in zip(rows, pool.map(lambda r: read(os.path.join(DATA, "cv", r["id"] + ".audio")), rows)):
            if len(lists.get("cv", [])) == 50:
                break
            x, onset = trim(x)
            if not 1 <= len(x) / RATE <= MAX_S:
                continue
            save("cv", r["id"], x, r["sentence"], onset)
            level = np.sqrt((x**2).mean())
            save("cv_szum", r["id"], x + pink(len(x), rng) * level * 10 ** (-10 / 20), r["sentence"], onset)

        os.makedirs(os.path.join(DATA, "synteza"), exist_ok=True)
        jobs = [(v, i, said or written) for v in ("zosia", "gosia") for i, (written, said, _) in enumerate(COMMANDS)]
        for voice, i, x in pool.map(synthesize, jobs):
            x, onset = trim(x)
            name, (written, _, terms) = f"{voice}_{i:02d}", COMMANDS[i]
            level = np.sqrt((x**2).mean())
            save("pol", name, x, written, onset, terms=terms)
            save("pol_szum", name, x + pink(len(x), rng) * level * 10 ** (-10 / 20), written, onset, terms=terms)
            # Cichy głos i szum pokoju, jak w próbie `trial_voice_of_a_call` w stt.rs.
            save("pol_cicho", name, x / np.abs(x).max() * 0.03 + (rng.random(len(x)) - 0.5) * 0.004, written, onset, terms=terms)

    for i in range(6):  # nikt nic nie mówi: silnik ma milczeć
        x = pink(RATE * 4, rng) * [0.002, 0.01, 0.05][i % 3]
        save("bez_mowy", f"szum_{i}", x, "", 0.0)

    for voice in ("zosia", "gosia"):
        for i, text in enumerate(WAKE):
            x, onset = trim(synthesize((voice, 50 + i, text))[2])
            save("haslo", f"{voice}_{i}", x, text, onset)

    for group, paths in lists.items():
        with open(os.path.join(DATA, group + ".lst"), "w") as f:
            f.write("\n".join(paths) + "\n")
        print(group, len(paths), "nagrań,", round(sum(refs[f"{group}/{os.path.basename(p)[:-4]}"]["sec"] for p in paths)), "s")
    # Na żywo: 10 zdań FLEURS i 10 Common Voice po 2–10 s.
    live = [p for g in ("fleurs", "cv") for p in [p for p in lists[g] if 2 <= refs[f"{g}/{os.path.basename(p)[:-4]}"]["sec"] <= 10][:10]]
    with open(os.path.join(DATA, "zywo.lst"), "w") as f:
        f.write("\n".join(live) + "\n")
    json.dump(refs, open(os.path.join(DATA, "wzorce.json"), "w"), ensure_ascii=False, indent=1)


main()
