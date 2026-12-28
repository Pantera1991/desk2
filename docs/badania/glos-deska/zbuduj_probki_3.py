"""Buduje skoncentrowaną, samodzielną stronę HTML do ślepego odsłuchu 3 silników:
  - ZONOS3-Mini (2 głosy męskie + 2 żeńskie, zaprojektowane syntetycznie, bez klonowania ludzi)
  - Supertonic 3 (2 głosy męskie + 2 żeńskie, gotowe style M1/M2/F1/F2)
  - Reverb-TTS (punkt odniesienia, 1 głos męski pl_male_standard)

Nazwy silników ukryte jako Głos A, B, C z przyciskiem „Pokaż nazwy”, wersja czysta i „Przez telefon (16 kHz ADPCM)”.
Dźwięk wbudowany jako data:audio/mpeg;base64, nic nie gra samo.

Użycie:
  python -I zbuduj_probki_3.py <folder_proby> <zdania60.json> <wyjscie.html>
"""
import base64
import html
import json
import os
import random
import subprocess
import sys
import tempfile


def wav_to_mp3_b64(wav_path: str, bitrate: str, sr: int) -> str:
    with tempfile.NamedTemporaryFile(suffix=".mp3", delete=False) as tf:
        mp3_path = tf.name
    try:
        subprocess.run(
            ["ffmpeg", "-y", "-v", "error", "-i", wav_path, "-ac", "1", "-ar", str(sr), "-c:a", "libmp3lame", "-b:a", bitrate, mp3_path],
            check=True,
            timeout=30,
        )
        data = open(mp3_path, "rb").read()
        return "data:audio/mpeg;base64," + base64.b64encode(data).decode("ascii")
    finally:
        if os.path.exists(mp3_path):
            os.remove(mp3_path)


def make_phone_wav(src_wav: str, dst_wav: str) -> None:
    import soundfile as sf
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import telefon_i_szum as ts

    x16 = ts.read_16k_mono(src_wav)
    tel = ts.adpcm_roundtrip(x16)
    sf.write(dst_wav, tel, ts.RATE, subtype="PCM_16")


def main():
    root = os.path.abspath(sys.argv[1])
    items = json.load(open(os.path.abspath(sys.argv[2]), encoding="utf-8"))
    out_html = os.path.abspath(sys.argv[3])
    samples = [it for it in items if it.get("sample8")]

    engines = [
        {
            "id": "zonos3-pl",
            "label": "ZONOS3-Mini (GGUF, zaprojektowane polskie głosy)",
            "lic": "MIT (kod) + Apache-2.0 (wagi i głosy) · 1,12 GB · działa na CPU bez GPU",
            "voices": [
                ("Męski 1", "Marek (syntetyczny PL)", lambda sid: os.path.join(root, "audio", "zonos3-pl", "Marek", f"{sid}.wav")),
                ("Męski 2", "Piotr (syntetyczny PL)", lambda sid: os.path.join(root, "audio", "zonos3-pl", "Piotr", f"{sid}.wav")),
                ("Żeński 1", "Anna (syntetyczny PL)", lambda sid: os.path.join(root, "audio", "zonos3-pl", "Anna", f"{sid}.wav")),
                ("Żeński 2", "Kasia (syntetyczny PL)", lambda sid: os.path.join(root, "audio", "zonos3-pl", "Kasia", f"{sid}.wav")),
            ],
        },
        {
            "id": "supertonic3",
            "label": "Supertonic 3 (ONNX, zapasowy)",
            "lic": "MIT (kod) + OpenRAIL-M (wagi, Załącznik A) · 383 MB · szybki na CPU",
            "voices": [
                ("Męski 1", "M1 (gotowy styl)", lambda sid: os.path.join(root, "audio", "supertonic3", f"{sid}.wav")),
                ("Męski 2", "M2 (gotowy styl)", lambda sid: os.path.join(root, "audio", "supertonic3-extra", "M2", f"{sid}.wav")),
                ("Żeński 1", "F1 (gotowy styl)", lambda sid: os.path.join(root, "audio", "supertonic3", f"alt_{sid}.wav")),
                ("Żeński 2", "F2 (gotowy styl)", lambda sid: os.path.join(root, "audio", "supertonic3-extra", "F2", f"{sid}.wav")),
            ],
        },
        {
            "id": "reverb",
            "label": "Reverb-TTS (obecny na Macu, punkt odniesienia)",
            "lic": "CC BY-NC 4.0 (minus: tylko do użytku niekomercyjnego) · ok. 1 GB (4,2 GB RAM) · bez GPU za wolny",
            "voices": [
                ("Męski 1", "pl_male_standard (jedyny w GGUF)", lambda sid: os.path.join(root, "audio", "reverb", f"{sid}.wav")),
            ],
        },
    ]

    # Deterministyczne przetasowanie do ślepego odsłuchu
    rng = random.Random(2026122802)
    rng.shuffle(engines)
    for idx, eng in enumerate(engines):
        eng["code"] = f"Głos {'ABC'[idx]}"

    audio_map = {}
    with tempfile.TemporaryDirectory(prefix="probki3-tel-") as tmp:
        for eng in engines:
            for vidx, (v_blind, _v_real, path_fn) in enumerate(eng["voices"]):
                for it in samples:
                    sid = it["id"]
                    clean_wav = path_fn(sid)
                    if not os.path.exists(clean_wav):
                        raise FileNotFoundError(f"Brak pliku: {clean_wav}")
                    tel_wav = os.path.join(tmp, f"{eng['id']}_{vidx}_{sid}_tel.wav")
                    make_phone_wav(clean_wav, tel_wav)
                    audio_map[(eng["code"], vidx, sid, "clean")] = wav_to_mp3_b64(clean_wav, "24k", 22050)
                    audio_map[(eng["code"], vidx, sid, "phone")] = wav_to_mp3_b64(tel_wav, "16k", 16000)

    cards_html = []
    for idx, it in enumerate(samples, 1):
        sid = it["id"]
        cats = ", ".join(it["kategorie"])
        rows = []
        for eng in engines:
            code = eng["code"]
            real_info = f"{eng['label']} · {eng['lic']}"
            players = []
            for vidx, (v_blind, v_real, _) in enumerate(eng["voices"]):
                uc = audio_map[(code, vidx, sid, "clean")]
                up = audio_map[(code, vidx, sid, "phone")]
                players.append(f"""
                <div class="voice-sub">
                  <span class="vtag">{html.escape(v_blind)} <span class="vreal-inline hidden">({html.escape(v_real)})</span></span>
                  <audio controls preload="none" data-clean="{uc}" data-phone="{up}" src="{uc}"></audio>
                </div>""")
            rows.append(f"""
            <div class="voice-row">
              <div class="voice-head">
                <span class="vcode">{html.escape(code)}</span>
                <span class="vreal hidden">{html.escape(real_info)}</span>
              </div>
              <div class="voice-players">{''.join(players)}</div>
            </div>""")
        cards_html.append(f"""
        <section class="card">
          <div class="card-head">
            <span class="badge">Zdanie {idx}/8 · {html.escape(it['grupa'])} · {html.escape(cats)}</span>
            <h2>„{html.escape(it['tekst'])}”</h2>
          </div>
          <div class="voices">{''.join(rows)}</div>
        </section>""")

    legend_rows = "".join(
        f"<tr><td><strong>{html.escape(e['code'])}</strong></td><td>{html.escape(e['label'])}</td><td>{html.escape(e['lic'])}</td><td>{', '.join(html.escape(v[1]) for v in e['voices'])}</td></tr>"
        for e in engines
    )

    page = f"""<!doctype html>
<html lang="pl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Ślepy odsłuch: ZONOS3-Mini vs Supertonic 3 vs Reverb</title>
<style>
  :root {{
    --bg: #f6f5f2; --card: #ffffff; --ink: #1b1b1d; --muted: #5b5d66;
    --line: #e4e2dc; --accent: #1f5eff; --accent-bg: #eef3ff; --warn: #9a5b00;
  }}
  * {{ box-sizing: border-box; }}
  body {{
    margin: 0; padding: 24px 16px 48px; background: var(--bg); color: var(--ink);
    font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }}
  .wrap {{ max-width: 1020px; margin: 0 auto; }}
  header {{
    background: var(--card); border: 1px solid var(--line); border-radius: 14px;
    padding: 20px 22px; margin-bottom: 18px; position: sticky; top: 10px; z-index: 10;
    box-shadow: 0 6px 20px rgba(0,0,0,.05);
  }}
  h1 {{ margin: 0 0 6px; font-size: 20px; }}
  .sub {{ margin: 0 0 14px; color: var(--muted); font-size: 14px; }}
  .toolbar {{ display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }}
  button {{
    border: 1px solid var(--line); background: #fff; color: var(--ink);
    padding: 8px 14px; border-radius: 9px; font: inherit; font-weight: 600; cursor: pointer;
  }}
  button.active {{ background: var(--accent); color: #fff; border-color: var(--accent); }}
  button.reveal {{ margin-left: auto; background: #1b1b1d; color: #fff; border-color: #1b1b1d; }}
  .mode-note {{ font-size: 13px; color: var(--muted); }}
  .legend {{
    background: var(--card); border: 1px solid var(--line); border-radius: 12px;
    padding: 16px 18px; margin-bottom: 18px;
  }}
  .legend table {{ width: 100%; border-collapse: collapse; font-size: 14px; }}
  .legend th, .legend td {{ text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--line); }}
  .hidden {{ display: none !important; }}
  .card {{
    background: var(--card); border: 1px solid var(--line); border-radius: 14px;
    padding: 18px 20px; margin-bottom: 16px;
  }}
  .badge {{
    display: inline-block; font-size: 12px; font-weight: 600; color: var(--accent);
    background: var(--accent-bg); padding: 3px 9px; border-radius: 999px; margin-bottom: 6px;
  }}
  .card h2 {{ margin: 0 0 14px; font-size: 17px; font-weight: 600; }}
  .voice-row {{
    border-top: 1px solid var(--line); padding: 12px 0;
    display: grid; grid-template-columns: 185px 1fr; gap: 12px; align-items: start;
  }}
  .voice-row:first-child {{ border-top: 0; padding-top: 0; }}
  .vcode {{ font-weight: 700; font-size: 15px; display: block; }}
  .vreal {{ font-size: 12px; color: var(--warn); font-weight: 600; display: block; margin-top: 3px; line-height: 1.35; }}
  .vreal-inline {{ color: var(--warn); font-weight: 600; }}
  .voice-players {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }}
  .voice-sub {{ display: flex; flex-direction: column; gap: 4px; }}
  .vtag {{ font-size: 12px; color: var(--muted); }}
  audio {{ width: 100%; height: 34px; }}
  @media (max-width: 680px) {{
    .voice-row {{ grid-template-columns: 1fr; }}
    button.reveal {{ margin-left: 0; }}
  }}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>Ślepy odsłuch: 3 finałowe silniki (2 męskie + 2 żeńskie)</h1>
    <p class="sub">Te same 8 polskich zdań. Najpierw posłuchaj jako Głos A, B, C, potem kliknij „Pokaż nazwy”. Nic nie gra samo.</p>
    <div class="toolbar">
      <button id="btn-clean" class="active" type="button">Czysty dźwięk</button>
      <button id="btn-phone" type="button">Przez telefon (16 kHz ADPCM)</button>
      <span id="mode-note" class="mode-note">Teraz: oryginalny dźwięk z silnika</span>
      <button id="btn-reveal" class="reveal" type="button">Pokaż nazwy</button>
    </div>
  </header>

  <section id="legend" class="legend hidden">
    <h2 style="margin:0 0 10px;font-size:16px">Rozwiązanie: kto jest kim</h2>
    <table>
      <thead><tr><th>Kod</th><th>Silnik</th><th>Licencja i rozmiar</th><th>Głosy (2M + 2Ż)</th></tr></thead>
      <tbody>{legend_rows}</tbody>
    </table>
  </section>

  {''.join(cards_html)}
</div>
<script>
(function() {{
  var mode = 'clean';
  var revealed = false;
  var audios = Array.prototype.slice.call(document.querySelectorAll('audio'));
  var btnClean = document.getElementById('btn-clean');
  var btnPhone = document.getElementById('btn-phone');
  var btnReveal = document.getElementById('btn-reveal');
  var modeNote = document.getElementById('mode-note');
  var legend = document.getElementById('legend');

  audios.forEach(function(a) {{
    a.addEventListener('play', function() {{
      audios.forEach(function(other) {{ if (other !== a && !other.paused) other.pause(); }});
    }});
  }});

  function setMode(next) {{
    if (mode === next) return;
    mode = next;
    btnClean.classList.toggle('active', mode === 'clean');
    btnPhone.classList.toggle('active', mode === 'phone');
    modeNote.textContent = mode === 'clean'
      ? 'Teraz: oryginalny dźwięk z silnika'
      : 'Teraz: wersja telefoniczna (16 kHz, kodek IMA ADPCM z Deska)';
    audios.forEach(function(a) {{
      a.pause();
      a.src = a.getAttribute(mode === 'clean' ? 'data-clean' : 'data-phone');
      a.load();
    }});
  }}

  btnClean.addEventListener('click', function() {{ setMode('clean'); }});
  btnPhone.addEventListener('click', function() {{ setMode('phone'); }});
  btnReveal.addEventListener('click', function() {{
    revealed = !revealed;
    btnReveal.textContent = revealed ? 'Ukryj nazwy' : 'Pokaż nazwy';
    legend.classList.toggle('hidden', !revealed);
    document.querySelectorAll('.vreal, .vreal-inline').forEach(function(el) {{
      el.classList.toggle('hidden', !revealed);
    }});
  }});
}})();
</script>
</body>
</html>"""

    os.makedirs(os.path.dirname(out_html), exist_ok=True)
    with open(out_html, "w", encoding="utf-8") as f:
        f.write(page)
    sz = os.path.getsize(out_html)
    print(f"OK: {out_html} ({sz / (1024*1024):.2f} MB), silników: {len(engines)}")
    for e in engines:
        print(f"  {e['code']} = {e['label']}")


if __name__ == "__main__":
    main()
