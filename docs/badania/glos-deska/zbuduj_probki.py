"""Buduje pojedynczą, samodzielną stronę HTML z próbkami do ślepego odsłuchu dla właściciela.

Cechy:
  - 8 identycznych zdań dla każdego silnika (i po 2 głosy: męski/żeński tam, gdzie istnieją)
  - Nazwy silników ukryte jako Głos A, B, C… z przyciskiem „Pokaż nazwy”
  - Przełącznik wersji „Czysty dźwięk” / „Przez telefon (16 kHz ADPCM)” dla każdej próbki
  - Cały dźwięk wbudowany w stronę (data:audio/mpeg;base64,...), zero sieci, nic nie gra samo
  - Pełna treść wyrenderowana statycznie w HTML (czytelny podgląd bez JS)

Użycie:
  python -I zbuduj_probki.py <folder_proby> <zdania60.json> <wyjscie.html>
"""
import base64
import html
import json
import os
import random
import subprocess
import sys
import tempfile

# Kolejność przed losowym przetasowaniem (stałe ziarno dla powtarzalności)
ENGINE_META = [
    ("piper-gosia", "Piper PL (Gosia / Darkman)", "MIT / CC0 (espeak-ng GPL-3.0)", "żeński (Gosia)", "męski (Darkman)"),
    ("supertonic3", "Supertonic 3 (ONNX)", "MIT + OpenRAIL-M", "męski (M1)", "żeński (F1)"),
    ("moss-nano", "MOSS-TTS-Nano-100M (ONNX)", "Apache-2.0", "męski (Adam, EN)", "żeński (Ava, EN)"),
    ("zonos3-mini", "ZONOS3-Mini (GGUF)", "MIT + Apache-2.0", "męski (Wolfgang)", "żeński (Liesel)"),
    ("chatterbox-q4", "Chatterbox Multilingual (ONNX Q4)", "MIT", "jedyny wbudowany (EN)", None),
    ("reverb", "Reverb-TTS (GGUF)", "CC BY-NC 4.0 (minus: niekomercyjna) · ok. 1 GB (minus)", "męski (pl_male_standard)", "żeński (pl_female_standard)"),
]


def wav_to_mp3_b64(wav_path: str, bitrate: str, sr: int | None = None) -> str:
    with tempfile.NamedTemporaryFile(suffix=".mp3", delete=False) as tf:
        mp3_path = tf.name
    try:
        cmd = ["ffmpeg", "-y", "-v", "error", "-i", wav_path, "-ac", "1"]
        if sr:
            cmd += ["-ar", str(sr)]
        cmd += ["-c:a", "libmp3lame", "-b:a", bitrate, mp3_path]
        subprocess.run(cmd, check=True, timeout=30)
        data = open(mp3_path, "rb").read()
        return "data:audio/mpeg;base64," + base64.b64encode(data).decode("ascii")
    finally:
        if os.path.exists(mp3_path):
            os.remove(mp3_path)


def make_phone_wav(src_wav: str, dst_wav: str) -> None:
    """Przepuszcza WAV przez dokładnie ten sam kodek 16 kHz IMA ADPCM co remote_audio.rs."""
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

    available = []
    for eng, label, lic, v_main, v_alt in ENGINE_META:
        adir = os.path.join(root, "audio", eng)
        if not os.path.isdir(adir):
            continue
        if not all(os.path.exists(os.path.join(adir, f"{it['id']}.wav")) for it in samples):
            continue
        has_alt = bool(v_alt) and all(os.path.exists(os.path.join(adir, f"alt_{it['id']}.wav")) for it in samples)
        available.append({
            "eng": eng, "label": label, "lic": lic,
            "v_main": v_main, "v_alt": v_alt if has_alt else None,
        })

    # Deterministyczne przetasowanie do ślepego odsłuchu
    rng = random.Random(20261228)
    rng.shuffle(available)
    letters = "ABCDEFGHIJKLMN"
    for idx, entry in enumerate(available):
        entry["code"] = f"Głos {letters[idx]}"

    # Kodowanie próbek do MP3 base64
    audio_map = {}  # (code, voice_slot, sid, mode) -> data_uri
    with tempfile.TemporaryDirectory(prefix="probki-tel-") as tmp:
        for entry in available:
            eng = entry["eng"]
            code = entry["code"]
            for it in samples:
                sid = it["id"]
                # Główny głos
                main_clean = os.path.join(root, "audio", eng, f"{sid}.wav")
                main_tel = os.path.join(root, "audio16k", eng, "telefon", f"{sid}.wav")
                if not os.path.exists(main_tel):
                    main_tel = os.path.join(tmp, f"{eng}_{sid}_tel.wav")
                    make_phone_wav(main_clean, main_tel)
                audio_map[(code, "main", sid, "clean")] = wav_to_mp3_b64(main_clean, "24k", 22050)
                audio_map[(code, "main", sid, "phone")] = wav_to_mp3_b64(main_tel, "16k", 16000)

                # Drugi głos (męski/żeński)
                if entry["v_alt"]:
                    alt_clean = os.path.join(root, "audio", eng, f"alt_{sid}.wav")
                    alt_tel = os.path.join(tmp, f"{eng}_alt_{sid}_tel.wav")
                    make_phone_wav(alt_clean, alt_tel)
                    audio_map[(code, "alt", sid, "clean")] = wav_to_mp3_b64(alt_clean, "24k", 22050)
                    audio_map[(code, "alt", sid, "phone")] = wav_to_mp3_b64(alt_tel, "16k", 16000)

    # Budowa statycznego HTML (zdanie po zdaniu — najłatwiej porównywać A/B)
    cards_html = []
    for idx, it in enumerate(samples, 1):
        sid = it["id"]
        cats = ", ".join(it["kategorie"])
        rows = []
        for entry in available:
            code = entry["code"]
            real_info = f"{entry['label']} · {entry['lic']}"
            v_main = entry["v_main"]
            u_clean = audio_map[(code, "main", sid, "clean")]
            u_phone = audio_map[(code, "main", sid, "phone")]
            alt_block = ""
            if entry["v_alt"]:
                ua_clean = audio_map[(code, "alt", sid, "clean")]
                ua_phone = audio_map[(code, "alt", sid, "phone")]
                alt_block = f"""
                <div class="voice-sub">
                  <span class="vtag">{html.escape(entry['v_alt'])}</span>
                  <audio controls preload="none" data-clean="{ua_clean}" data-phone="{ua_phone}" src="{ua_clean}"></audio>
                </div>"""
            rows.append(f"""
            <div class="voice-row">
              <div class="voice-head">
                <span class="vcode">{html.escape(code)}</span>
                <span class="vreal hidden">{html.escape(real_info)}</span>
              </div>
              <div class="voice-players">
                <div class="voice-sub">
                  <span class="vtag">{html.escape(v_main)}</span>
                  <audio controls preload="none" data-clean="{u_clean}" data-phone="{u_phone}" src="{u_clean}"></audio>
                </div>{alt_block}
              </div>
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
        f"<tr><td><strong>{html.escape(e['code'])}</strong></td><td>{html.escape(e['label'])}</td><td>{html.escape(e['lic'])}</td><td>{html.escape(e['v_main'])}{(' / ' + html.escape(e['v_alt'])) if e['v_alt'] else ''}</td></tr>"
        for e in available
    )

    page = f"""<!doctype html>
<html lang="pl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Ślepy odsłuch głosów lokalnych dla Deska</title>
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
  .wrap {{ max-width: 980px; margin: 0 auto; }}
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
    border-top: 1px solid var(--line); padding: 11px 0;
    display: grid; grid-template-columns: 180px 1fr; gap: 12px; align-items: center;
  }}
  .voice-row:first-child {{ border-top: 0; padding-top: 0; }}
  .vcode {{ font-weight: 700; font-size: 15px; display: block; }}
  .vreal {{ font-size: 12px; color: var(--warn); font-weight: 600; display: block; margin-top: 2px; }}
  .voice-players {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 10px; }}
  .voice-sub {{ display: flex; flex-direction: column; gap: 4px; }}
  .vtag {{ font-size: 12px; color: var(--muted); }}
  audio {{ width: 100%; height: 36px; }}
  @media (max-width: 680px) {{
    .voice-row {{ grid-template-columns: 1fr; }}
    button.reveal {{ margin-left: 0; }}
  }}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>Ślepy odsłuch lokalnych głosów dla Deska</h1>
    <p class="sub">Te same 8 polskich zdań w każdym silniku. Najpierw posłuchaj bez podpowiedzi, potem odkryj nazwy. Nic nie gra automatycznie.</p>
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
      <thead><tr><th>Kod</th><th>Silnik</th><th>Licencja</th><th>Głosy w próbkach</th></tr></thead>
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
    document.querySelectorAll('.vreal').forEach(function(el) {{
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
    print(f"OK: {out_html} ({sz / (1024*1024):.2f} MB), silników: {len(available)}")
    for e in available:
        print(f"  {e['code']} = {e['label']}")


if __name__ == "__main__":
    main()
