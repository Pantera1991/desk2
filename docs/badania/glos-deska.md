# ZONOS3-Mini jako domyślny lokalny głos Deska (macOS, Windows, Linux)

Badanie z 28.12.2026, Desk 2.0.19. Porównanie zawężone do **3 silników**: **ZONOS3-Mini** (kandydat na domyślny głos), **Reverb-TTS** (obecny głos na Macu, punkt odniesienia) i **Supertonic 3** (jeden zapasowy). Pomiary na MacBooku Pro (Apple M5 Pro, 18 rdzeni, 64 GB RAM, `nice 10`, po jednym modelu naraz) oraz na Linuksie x86_64 bez karty graficznej w Google Colab (8 rdzeni CPU: Intel Xeon 2,20 GHz i AMD EPYC 7B12). W aplikacji nic nie zmieniono — wbudowanie dopiero po odsłuchu przez właściciela.

## W skrócie i sprawdzenie progów

**ZONOS3-Mini (natywny silnik C++/ggml + wagi GGUF + zaprojektowane syntetyczne polskie głosy po 896 B) spełnia wszystkie trzy progi właściciela** — z jednym ważnym zastrzeżeniem dotyczącym krótkich 2-słownych fraz i wyższego zużycia RAM (1,5–1,9 GB).

| Próg właściciela | Wynik ZONOS3-Mini | Czy spełnia? | Uwagi |
|---|---|---|---|
| **Pierwszy dźwięk ≤ ok. 0,3 s na tym Macu** | **Metal GPU (domyślny na Macu):** krótkie **161 ms** (p95 244 ms), średnie **31 ms** (p95 36 ms), długie **61 ms**.<br>**Czyste CPU (4 wątki):** średnie **186 ms**, długie **220 ms** (krótkie z LACI: 638 ms; bez LACI: 43 ms). | **Tak** | Na Apple Silicon działa na Metal GPU (14–161 ms). Stałe krótkie hasła klikania warto trzymać w cache WAV → **0 ms** na każdym systemie. |
| **Liczenie szybsze niż mowa (RTF < 1,0) bez karty graficznej** | **Linux x86_64 bez GPU (AMD EPYC, 4 wątki):** krótkie **RTF 0,91** (TTFA 598 ms), średnie **RTF 0,52** (TTFA 729 ms), długie **RTF 0,49** (TTFA 781 ms). | **Tak** | Strumieniuje od pierwszej ramki. Na bardzo słabym/starym PC z małą ilością RAM bezpiecznym zapasem jest **Supertonic 3** (383 MB, 0,6 GB RAM, RTF 0,25–0,37 na Xeon 2,2 GHz). |
| **Zrozumiałość nie gorsza niż Reverb** | **Wszystkie 60 zdań (TinyASR):** ZONOS3-Mini (polski głos `Marek`) **7,7% WER** (CER 3,6%) vs Reverb **20,0%** (Whisper: 11,8% dla bazowego ZONOS3 vs 20,3% Reverb).<br>**42 zdania bez cyfr/dat:** ZONOS3-Mini `Marek` **8,7%** vs Reverb **8,5%** (remis). | **Tak** | Na liczbach, datach, godzinach, kwotach i skrótach ZONOS3-Mini bije Reverba ponad 2,5-krotnie dzięki wbudowanemu normalizatorowi `zyphra-textnorm`. |

**Odsłuch dla właściciela (gotowy do oceny):**
- Artefakt Deska: **`Ślepy odsłuch: ZONOS3-Mini vs Supertonic 3 vs Reverb (2M+2Ż)`** (4,17 MB, wersja 2 — Głos A–C z przyciskiem „Pokaż nazwy”, po 2 głosy męskie i 2 żeńskie dla ZONOS3-Mini i Supertonic 3, wersja czysta i przez telefon 16 kHz IMA ADPCM, nic nie gra samo).
- Kopia na dysku: `/Volumes/agents/build/glosy-proba/probki-3.html`.

---

## 1. ZONOS3-Mini: sposób uruchamiania, licencja, rozmiar i polskie głosy

### 1.1. Który sposób uruchamiania nadaje się do Deska?

| Sposób uruchomienia | Platformy | Czy bez Pythona i bez GPU? | Czy nadaje się do Deska? |
|---|---|---|---|
| **Natywny C++/ggml (`zonos3-server` / `zonos3-cli`, wagi GGUF)** | macOS (arm64/x86_64), Windows (x86_64/arm64), Linux (x86_64/arm64) | **Tak** (jedna binarka ~26 MB + wagi GGUF; Metal na Macu, CPU na Win/Lin, opcjonalnie Vulkan/CUDA) | **TAK — jedyny właściwy dla Deska.** Dokładnie ten sam wzór co dzisiejszy `reverb-tts-helper`. |
| MLX (`servers/mlx`) | Tylko Apple Silicon + Python | Nie (tylko Mac, wymaga Pythona) | Nie. |
| SGLang / Transformers (PyTorch) | Głównie Linux + NVIDIA GPU + Python | Nie (wymaga Pythona i ~9 GB wag) | Nie. |
| ONNX / WebGPU | Brak oficjalnego eksportu ONNX CPU; `web/` tylko dla WebGPU w przeglądarce | Nie (brak w natywnym Ruście/CPU) | Nie. |

- **Licencja (sprawdzona w źródłach 28.12.2026):**
  - Kod (`Zyphra/ZONOS3-Mini`, `ggml`, `zyphra-textnorm`): **MIT**.
  - Wagi i wbudowane głosy (`Zyphra/ZONOS3-Mini` na HF): **Apache-2.0**.
  - **Wolno w darmowym Desku MIT, także w firmie**, bez żadnych ograniczeń użycia (OpenRAIL) i bez GPL (`espeak-ng` nie jest używany ani linkowany).
- **Minimalny zestaw plików do pobrania u użytkownika (razem 1,12 GB):**
  - `gguf/backbone-ptq-edit.gguf` — **663 MB** (model Q4_0/Q8_0 **z tokenami pauzy i startu** wymaganymi przez `short_text="auto"`),
  - `gguf/zac-keep2.gguf` — **452 MB** (szybki przyczynowy dekoder audio 44,1 kHz),
  - `assets/laci_heads/zonos3_mini_heads_pl.json` — **7,5 KB** (dołączony w zasobach aplikacji, MIT — potrzebny do ucinania krótkich polskich zdań),
  - 4 polskie profile głosów `.npy` — **4 × 896 B = 3,5 KB** (dołączone w zasobach aplikacji!).
  - *Nie trzeba pobierać:* `zac.gguf` (2,2 GB), `spk-encoder.gguf` (45 MB), `zac-encoder.gguf` (4 GB), `ssl-teacher.gguf` (1,5 GB), `steer.gguf` (0,2 MB) ani 27 zagranicznych plików audio.
- **Oddawanie dźwięku na bieżąco (streaming):** **Tak.** ZONOS3-Mini dekoduje kawałki 44,1 kHz mono PCM przyrostowo od pierwszej ramki (`--stream-decode-default prefix`, `stream: true` na `/v2/generate`), więc długie zdanie zaczyna grać po 30–60 ms (Mac Metal) / ~200 ms (Mac CPU) / ~750 ms (Linux CPU), zanim model skończy je generować.

### 1.2. Skąd wziąć 4 stałe polskie głosy bez klonowania prawdziwej osoby?

Repozytorium `Zyphra/ZONOS3-Mini` daje 27 gotowych głosów (Apache-2.0), ale **żaden nie jest nagrany po polsku** (są angielskie, niemieckie, włoskie, hiszpańskie itd.). Gdy użyliśmy surowego niemieckiego `Wolfgang`, na polskim było słychać lekki obcy akcent (WER 10,5%).

**Rozwiązanie bez klonowania żadnej prawdziwej osoby (100% Apache-2.0, wolno rozpowszechniać w Desku):**
1. ZONOS3-Mini ma oficjalny moduł projektowania głosu (`gguf/steer.gguf`, 200 KB, Apache-2.0) z wbudowanym kierunkiem **`accents_l1.pol`** (polski akcent) oraz suwakami `identity.gender`, `identity.age`, `pitch.pitch`.
2. Jednorazowo w fazie przygotowania zasobów wygenerowaliśmy **4 w 100% syntetyczne 15-sekundowe polskie nagrania** (przesuwając bazowe embeddingi z Apache-2.0 kierunkiem `accents_l1.pol=1.5` i parametrami płci/wieku/barwy), a następnie zakodowaliśmy je własnym koderem `spk-encoder-cli` do 4 stałych 192-wymiarowych wektorów float32 (`.npy`):
   - **Męski 1 — `Marek.npy`** (896 B): spokojny, neutralny męski głos (F0 ~112 Hz),
   - **Męski 2 — `Piotr.npy`** (896 B): niższy, głębszy męski głos (F0 ~109 Hz),
   - **Żeński 1 — `Anna.npy`** (896 B): wyraźny, neutralny żeński głos (F0 ~197 Hz),
   - **Żeński 2 — `Kasia.npy`** (896 B): cieplejszy, nieco niższy żeński głos (F0 ~184 Hz).
3. W aplikacji **użytkownik nie uruchamia już ani `steer.gguf`, ani `spk-encoder.gguf`** — serwer ładuje wyłącznie te 4 pliki po 896 bajtów (`--tts-default-voices-dir`, `speaker_mode: "embedding"`).
4. **Skutek uboczny na plus:** przejście z surowych kodów audio (`raw`) na `speaker_mode: "embedding"` (1 token zamiast kilkudziesięciu ramek prefiksu!) **przyspieszyło pierwszy dźwięk na CPU ok. 4×** oraz **obniżyło błędy po polsku z 10,5% do 7,7% WER** (TinyASR, 60 zdań)!

---

## 2. Spójność głosu i krótkie zdania („Klikam Zapisz.”, „Tak.”, „Gotowe.”)

### 2.1. Czy głos jest ten sam za każdym razem i między zdaniami?

Sprawdzono wszystkie 4 zaprojektowane polskie głosy w trzech próbach (`sprawdz_zonos3.py`): (a) 2 wywołania z tym samym ziarnem `seed=42`, (b) 5 powtórzeń tego samego zdania z różnymi ziarnami (`seed = 10, 20, 30, 40, 50`), (c) 5 różnych zdań pod rząd z różnymi ziarnami.

| Głos | Determinizm (`seed=42`) | 5× to samo zdanie: F0 (Hz) ± odch. | 5× to samo zdanie: podobieństwo MFCC | 5 różnych zdań: F0 ± odch. | 5 różnych zdań: podobieństwo MFCC |
|---|---|---|---|---|---|
| **Marek (M1)** | **Tak (bitowo identyczny)** | 112 Hz ± **3,7 Hz** | **0,9885** (min 0,969) | 112 Hz ± **5,0 Hz** | **0,9802** (min 0,965) |
| **Piotr (M2)** | **Tak (bitowo identyczny)** | 111 Hz ± **1,6 Hz** | **0,9888** (min 0,972) | 107 Hz ± **5,2 Hz** | **0,9828** (min 0,966) |
| **Anna (Ż1)** | **Tak (bitowo identyczny)** | 196 Hz ± **10,0 Hz** | **0,9948** (min 0,993) | 199 Hz ± **9,3 Hz** | **0,9819** (min 0,950) |
| **Kasia (Ż2)** | **Tak (bitowo identyczny)** | 181 Hz ± **11,2 Hz** | **0,9964** (min 0,995) | 186 Hz ± **6,9 Hz** | **0,9833** (min 0,949) |

*(Dla skali: podobieństwo MFCC między różnymi głosami męskimi `Marek–Piotr` wynosi 0,935, a między męskim i żeńskim ok. 0,953.)*

**Wniosek:** głos **nie przeskakuje między mówcami** ani przy różnych ziarnach, ani między kolejnymi zdaniami. Przy stałym ziarnie (`seed=42`) jest w 100% powtarzalny.

### 2.2. Krótkie zdania („Klikam Zapisz.”, „Tak.”, „Gotowe.”) — ważne odkrycie!

W pierwszych próbach bez LACI (albo gdy włączyliśmy jednocześnie `start_immediately: true`, **co po cichu wyłącza LACI `short_text: "auto"` w `generate.cpp`!**) model potykał się na 1–2-słownych frazach — ucinał „Gotowe.” albo powtarzał „Klikam Zapisz. Klikam Zapisz.” i dopowiadał bełkot.

**Po poprawnym włączeniu `short_text: "auto"` + `zonos3_mini_heads_pl.json` i BEZ flagi `start_immediately: true`** sprawdzono 10 krótkich komend na wszystkich 4 głosach (`Marek`, `Piotr`, `Anna`, `Kasia`) i przepisano przez TinyASR:

- **Fraza 1–2 słowa objęta LACI (`Tak.`, `Nie.`, `Gotowe.`, `Klikam Zapisz.`, `Słucham.`, `Chwileczkę.`, `Przerwane.`, `Zapisane.`):**
  - `Marek`: 7/8 dokładnych (`Chwileczkę.` jako „Szwileczkę.”), 0 ucięć, 0 powtórzeń, czasy 0,73–1,53 s.
  - `Piotr`: **8/8** zrozumiałych, 0 ucięć, 0 powtórzeń, czasy 0,60–1,47 s.
  - `Anna`: 7/8 dokładnych (`Zapisane.` 1,27 s — TinyASR oddał pusto), 0 ucięć, 0 powtórzeń.
  - `Kasia`: **8/8** dokładnych, 0 ucięć, 0 powtórzeń, czasy 0,60–1,87 s.
- **Ważny przypadek brzegowy (`Sprawdzam logi.`):** ma 15 znaków i nie mieści się w domyślnym progu `max_ratio: [2, 5]` w `short_text.json`, więc LACI nie zadziałało (TTFA 17–30 ms zamiast ~100 ms) i 3 z 4 głosów powtórzyły frazę („Sprawdzam logi. Sprawdzam logi.”, 3,3–4,1 s).
- **Wniosek dla Deska:**
  1. W `zonos3-server` zawsze używać **`short_text: "auto"`** z `zonos3_mini_heads_pl.json` i **nigdy** nie łączyć go z `start_immediately: true` przy krótkich zdaniach (1–3 słowa).
  2. Stałe potwierdzenia klikania („Klikam Zapisz.”, „Tak.”, „Nie.”, „Gotowe.”, „Sprawdzam.”, „Czekam na zgodę.”, „Zatrzymane.”, „Błąd.”) **przygotować raz i trzymać w cache WAV** — daje to **0 ms opóźnienia** i 100% gwarancję braku powtórzeń.
  3. Przy wbudowaniu pomocnika warto lekko podnieść próg `max_ratio` (albo `max_words: 3`) w `short_text.json`, żeby 2–3-słowne komunikaty jak „Sprawdzam logi.” też korzystały z cięcia LACI.

---

## 3. Porównanie finałowej trójki: ZONOS3-Mini vs Supertonic 3 vs Reverb-TTS

### 3.1. Szybkość, pamięć, rozmiar i licencja

| Silnik | Licencja (kod / wagi) | Pobieranie | RAM (szczyt) | Strumień? | Mac M5 Pro: TTFA (kr. / śr. / dł.) | Linux x86_64 bez GPU (4 wątki): TTFA / RTF | Minusy |
|---|---|---|---|---|---|---|---|
| **ZONOS3-Mini** (kandydat domyślny) | **MIT / Apache-2.0** | 1,12 GB | 1,6–1,9 GB | **Tak** | **Metal:** **161 / 31 / 61** ms<br>**CPU 4t:** 638\* / **186 / 220** ms | **EPYC:** 598 / 729 / 781 ms<br>**RTF 0,91 / 0,52 / 0,49** | Większy rozmiar (1,12 GB) i RAM (~1,7 GB); wymaga LACI dla krótkich zdań i kompilacji C++/ggml w CI. |
| **Supertonic 3** (zapasowy) | **MIT / OpenRAIL-M** | **383 MB** | **0,63 GB** | Nie (po zdaniach) | **CPU 4t:** **245 / 717 / 1519** ms† | **Xeon 2,2 GHz:** 589 / 1742 / 3831 ms<br>**RTF 0,37 / 0,25 / 0,27** | Licencja **OpenRAIL-M** (Załącznik A do przekazania użytkownikowi), zarchiwizowane repo, wymaga małego polskiego normalizatora dat/skrótów. |
| **Reverb-TTS** (punkt odniesienia) | MIT / **CC BY-NC 4.0** | 1,00 GB | **4,25 GB** | Nie (po zdaniach) | **Metal:** **194 / 474 / 468** ms | **Xeon 2,2 GHz:** **5740 / 10366 / 10495** ms<br>**RTF 5,59 / 2,70 / 2,51** (na 8 wątkach tak samo!) | **CC BY-NC 4.0** (tylko użytek niekomercyjny), **~1 GB** i **4,2 GB RAM**, **bez GPU nie nadąża**, bez normalizacji kaleczy liczby i daty. |

*\* Dla krótkich zdań ZONOS3-Mini na CPU LACI czeka na pauzę przed wypełniaczem (~638 ms); bez LACI TTFA to 43 ms, a dla stałych haseł z cache WAV — 0 ms.*
*† W Supertonic 3 przy podziale na pojedyncze zdania TTFA długiej odpowiedzi to czas 1. zdania (~0,5–0,7 s na Macu).*

### 3.2. Czy obecny Reverb działa na Windowsie i Linuksie?

Sprawdzono kod `apps/desktop/scripts/reverb-helper.mjs`, `apps/desktop/src-tauri/reverb-helper/*`, `voice/tts.rs`, `voice/playback.rs` i `tauri.macos.conf.json`, a następnie **zbudowano i zmierzono** nasz `reverb-tts-helper` na Linuksie (Colab, 8 rdzeni Intel Xeon 2,20 GHz, AVX2, bez GPU):
- **Przenośność:** rdzeń (`runtime.cpp`, `server.cpp`, `llama.cpp`, wagi GGUF, odtwarzanie przez `cpal` w trybie `--serve`) jest przenośny — na Linuksie skompilował się **bez jednej poprawki**; na Windowsie wymagałoby to zdjęcia 3 wywołań POSIX/macOS w `main.cpp` (`<spawn.h>/<sys/wait.h>/<unistd.h>`, `/usr/bin/afplay`, `mkdtemp`) oraz bramek macOS w `reverb-helper.mjs`, `tts.rs` (3× `cfg!(target_os = "macos")`) i `tauri.macos.conf.json`.
- **Wydajność bez GPU:** **zwykły komputer bez karty graficznej NIE nadąży z rozmową.** Na „Klikam Zapisz.” czeka się **5,7–5,9 s**, na pierwsze zdanie odpowiedzi **10,3–11,3 s**, a 1 s mowy liczy się **2,5–2,7 s** (RTF 2,5–5,7; 8 wątków nic nie poprawia wobec 4, bo dławi się dekoder audio FP16 `mmproj-Reverb-TTS-F16.gguf`, 651 MB). Dlatego Reverb powinien zostać wyłącznie jako opcja na Macu Apple Silicon z wyraźnym oznaczeniem **„tylko do użytku niekomercyjnego”**.

### 3.3. Zrozumiałość po polsku (60 zdań: czysto, telefon 16 kHz IMA ADPCM, szum 10 dB)

| Silnik | Czysto — Whisper | Czysto — TinyASR | 42 zdania bez cyfr (TinyASR) | Telefon 16 kHz ADPCM (W / T) | Telefon + szum 10 dB (W / T) |
|---|---|---|---|---|---|
| **ZONOS3-Mini (`Marek`, polskie LACI)** | — *(patrz niżej)* | **7,7%** (CER 3,6%, 28/60 ok) | **8,7%** | — | — |
| **ZONOS3-Mini (`Wolfgang`, bazowy)** | **11,8%** [8,7–15,8] | **10,5%** [7,5–14,0] | 11,6% | **11,6%** / **10,2%** | 15,2% / 13,3% |
| **Supertonic 3 (`M1`)** | **12,7%** [9,3–16,5] | **11,2%** [8,0–14,7] | **7,8%** | 13,2% / 11,3% | 16,6% / **12,1%** |
| **Reverb-TTS (`pl_male_standard`)** | 20,3% [15,0–25,9] | 20,0% [14,7–25,4] | **8,5%** | 20,9% / 19,5% | 20,8% / 19,7% |

- **ZONOS3-Mini** wzorowo czyta liczby, godziny (`14:30`), daty (`28.12.2026` → „28 grudnia 2026 roku”), kwoty (`149,99 zł`) i skróty (`np.`, `tzn.`, `ok.`, `itd.`, `ul.`, `godz.`, `16 kHz`, `20 ms`). Z zaprojektowanym polskim głosem `Marek` jego błędy spadają do **7,7%** i na zdaniach bez cyfr dorównuje Reverb-TTS (8,7% vs 8,5%).
- **Supertonic 3** jest bardzo równy na polskim tekście bez cyfr (7,8% TinyASR) i najlepszy w szumie (12,1%), ale bez dodatkowego normalizatora potyka się na skrótach (`tzn.` → „Tecennane”, `np.` → „NMPT”) i datach (`28.12.2026`).
- **Reverb-TTS** świetnie brzmi na zwykłych zdaniach bez liczb (pytania 3,5% WER!), ale bez normalizacji całkowicie rozpada się na cyfrach, godzinach i datach (WER 32–45%).

---

## 4. Kto ma mówić w Desku (rekomendacja końcowa)

- **Domyślny głos lokalny (macOS, Windows, Linux):** **ZONOS3-Mini** (2 głosy męskie: Marek, Piotr + 2 żeńskie: Anna, Kasia — do wyboru po odsłuchu).
- **Zapas dla słabszych maszyn / małej ilości RAM (albo wybór główny, jeśli właściciel w odsłuchu woli `Głos A`):** **Supertonic 3 (ONNX)** + mały polski normalizator liczb i skrótów.
- **Reverb-TTS:** pozostaje w ustawieniach jako opcjonalny głos na Macu Apple Silicon z jawnym podpisem **„tylko do użytku niekomercyjnego”** (CC BY-NC 4.0).

| Sytuacja w Desku | Kto mówi | Zasada działania |
|---|---|---|
| **Rozmowa na żywo** | **ChatGPT przez Codexa (WebRTC)** → bez limitu / bez zgody na OpenAI: **ZONOS3-Mini** | ZONOS3-Mini strumieniuje 44,1 kHz (resamplowane w locie do 16 kHz ADPCM w `remote_audio/talk.rs`) — dźwięk leci od razu po 0,03–0,7 s. |
| **Dzwonienie (dzwonią agenci)** | Powitanie: **ZONOS3-Mini** (gotowe przed odebraniem, 0 ms) → rozmowa: **Codex WebRTC** lub **ZONOS3-Mini** | Zero czekania po kliknięciu „Odbierz”. |
| **Klikanie na żywo** | **Cisza** przy oczywistych krokach; **cache WAV** dla stałych krótkich potwierdzeń (0 ms); **ZONOS3-Mini** dla ważnych komunikatów | Oczywiste kliknięcia/przewijanie bez głosu. Stałe potwierdzenia („Gotowe.”, „Zapisane.”, „Czekam na zgodę.”, „Błąd.”) wygenerowane raz i odtwarzane z pamięci w 0 ms. |
| **„Mów do Desk” i odczytywanie odpowiedzi** | **ZONOS3-Mini** (zawsze lokalnie, bez limitu Codexa) | Spójny głos na Macu, Windowsie i Linuksie; strumieniowanie od pierwszego kawałka bez czekania na cały akapit. |

---

## 5. Plan wbudowania ZONOS3-Mini w Deska (do wykonania po odsłuchu)

Żadnych zmian w aplikacji nie wprowadzono. Po wyborze głosu przez właściciela wdrożenie zamyka się w 7 krokach:

1. **Pomocnik natywny i budowanie w CI (`apps/desktop/scripts/zonos3-helper.mjs`, `apps/desktop/src-tauri/zonos3-helper/`):**
   - Wzorem `apps/desktop/scripts/reverb-helper.mjs` skrypt pobiera przypięty commit `Zyphra/ZONOS3-Mini` (z podmodułami `ggml` i `zyphra-textnorm`) z weryfikacją SHA-256 i buduje `zonos3-server` (lub lekki cienki wrapper `zonos3-tts-helper` na `zonos3-server-core` mówiący po `stdin`/`stdout` JSONL lub lokalnym porcie z tokenem `ZONOS3_ACCESS_TOKEN`, bez Pythona i bez sieci).
   - Mac arm64/x86_64: Metal + CPU (`-DGGML_METAL_EMBED_LIBRARY=ON`); Windows x86_64/arm64 (MSVC) i Linux x86_64/arm64 (GCC): czyste CPU (`--cpu --zac-cpu`).
   - Dodać krok budowania i pamięć podręczną w `.github/workflows/ci.yml` oraz `.github/workflows/release.yml`, a wpis `externalBin: ["binaries/zonos3-tts-helper"]` + zasoby (`zonos3_mini_heads_pl.json`, 4 pliki głosów `.npy` po 896 B, plik licencji `zonos3-third-party.txt` z MIT + Apache-2.0) w `apps/desktop/src-tauri/tauri.conf.json` (wspólne dla wszystkich 3 systemów) oraz wpis w `THIRD_PARTY_NOTICES.md`.
2. **Pobieranie wag modelu (`apps/desktop/src-tauri/src/voice/zonos3_model.rs` lub rozbudowa `voice/tts.rs` + `voice/reverb_download.rs`):**
   - Nowy `Zonos3Model` z katalogiem `voice/zonos3-mini-gguf-v1`, przypiętym commitem HF `8843977b1f3340c2bd8d7082692809ad5189e33c` i 2 plikami z weryfikacją SHA-256 i wznawianiem `Range`/`If-Range` (ten sam mechanizm `.part` z `reverb_download.rs`):
     - `gguf/backbone-ptq-edit.gguf` (663,5 MB),
     - `gguf/zac-keep2.gguf` (452,3 MB).
   - Podpiąć `voice_model_status`, `voice_model_download("zonos3")` i `voice_model_cancel("zonos3")` w `apps/desktop/src-tauri/src/voice/mod.rs` i `lib.rs`.
3. **Sesja pomocnika i strumieniowanie PCM (`apps/desktop/src-tauri/src/voice/zonos3_session.rs`):**
   - Uruchamia `zonos3-tts-helper` na żądanie (`--batch 1 --zac-threads 4 --laci-heads pl=... --tts-default-voices-dir ... --stream-decode-default prefix`, na Macu `--gpu`, na Windowsie/Linuksie `--cpu --zac-cpu`), z automatycznym zwalnianiem po 5 min bezczynności i natychmiastowym przerwaniem na `voice_speak_stop` / barge-in.
   - Zawsze wysyła `language: "pl"`, `speaker_mode: "embedding"`, `short_text: "auto"`, `seed: 42`, **bez** `start_immediately: true` przy krótkich zdaniach (1–3 słowa).
   - Strumieniuje 44,1 kHz float32 PCM wprost do `voice/playback.rs` (`cpal`) — bez czekania na cały plik WAV i bez zapisywania nagrań na dysku.
   - Prosty cache WAV w katalogu roboczym dla ~10 stałych potwierdzeń klikania („Gotowe.”, „Zapisane.”, „Czekam na zgodę.”, „Zatrzymane.”, „Błąd.”, „Słucham.”) odświeżany przy zmianie wybranego głosu → 0 ms przy klikaniu.
4. **Podłączenie w backendzie TTS (`apps/desktop/src-tauri/src/voice/tts.rs`):**
   - Dodać wariant silnika `zonos3` (domyślny po pobraniu wag na macOS, Windows i Linux) oraz ustawienie wybranego silnika i głosu (`marek`, `piotr`, `anna`, `kasia`).
   - Priorytet domyślny: wybrany głos użytkownika → `zonos3` (jeśli pobrany) → `reverb` (tylko jeśli użytkownik jawnie go wybrał na Macu) → `piper-pl` / głos systemowy.
   - W `voice/live.rs` i `voice/claude_live.rs` zdjąć wymuszanie `prefer_piper = true`, gdy aktywny jest `zonos3`.
5. **Rozmowy telefoniczne (`apps/desktop/src-tauri/src/remote_audio/talk.rs` i `voice/tts.rs::synthesize_reverb_16k`):**
   - Zmienić nazwę / uogólnić `synthesize_reverb_16k` na `synthesize_local_16k`: dla ZONOS3-Mini strumień 44,1 kHz PCM jest resamplowany na bieżąco (`CallResampler`) do 16 kHz i natychmiast pakowany w 20 ms ramki IMA ADPCM w `Talk::read` — bez czekania na koniec całego zdania!
   - W `emit_incoming_call` (`voice/tts.rs`) zamiast wyłącznie `warm_remote_reverb()` rozgrzewać aktywny silnik lokalny i wstępnie wygenerować powitanie.
6. **Ustawienia i opisy w interfejsie (`apps/desktop/src/routes/glosModel.ts`, `apps/desktop/src/routes/dc/glos.tpl.html`, `glos.logic.ts`, `apps/desktop/src/routes/settings.tsx`, `apps/desktop/src/lib/voiceDefaults.ts`, `apps/desktop/src/components/ReverbDownloadPanel.tsx`, `VoiceEnginePanel.tsx`, `apps/desktop/src/i18n/pl.ts`, `en.ts`, `screens.en.ts`, `packages/protocol`):**
   - W `SPEECH` (`glosModel.ts`) dodać wpis `zonos3` jako polecany (`rec: true`, „ZONOS3-Mini · MIT / Apache-2.0 · 1,12 GB · macOS, Windows, Linux”) z wyborem jednego z 4 polskich głosów (Marek, Piotr, Anna, Kasia) i odsłuchem próbki.
   - Zostawić **`reverb`** na liście głosów i modeli (na macOS Apple Silicon), ale zastąpić prawniczy opis prostym, zawsze widocznym oznaczeniem niekomercyjnym — szczegółowa specyfikacja i gotowe teksty PL/EN w podpunkcie **5.1** poniżej.
   - Zaktualizować teksty `ENGINE_CHOICES` (`Lokalnie`), `TTS_MODE_OPTIONS` oraz panel pobierania (współdzielony z `ReverbDownloadPanel`).
7. **Weryfikacja po wbudowaniu:**
   - Testy jednostkowe protokołu pomocnika, anulowania w trakcie strumienia i fallbacku w `voice/tts.rs` i `remote_audio/talk.rs`, testy widoczności znacznika niekomercyjnego i jednorazowego komunikatu migracji (`ReverbDownloadPanel.test.tsx`, `VoiceEnginePanel.test.tsx`, `glosModel.test.ts`, `voiceDefaults.test.ts`), sprawdzenie zmian przez `desk.check_changed` oraz próba ręczna w Desk Dev na Macu i CI na Windows/Linux.

### 5.1. Oznaczenie Reverb-TTS: „Tylko do użytku niekomercyjnego” (dopisek do planu)

Dziś informacja o licencji Reverb-TTS pojawia się w `ReverbDownloadPanel.tsx`, `glosModel.ts`, `i18n/pl.ts`, `i18n/en.ts` i `i18n/screens.en.ts`, ale prawniczym językiem („Wagi CC BY-NC 4.0, wyłącznie do użytku niekomercyjnego…”) i ginie po pobraniu lub na liście wyboru głosu. Przy wbudowaniu ZONOS3-Mini zastępujemy ją prostym, zawsze widocznym komunikatem w obu językach.

#### Gotowe teksty (PL i EN)

| Element | Polski (`pl`) | Angielski (`en`) |
|---|---|---|
| **Znacznik (badge)** | `Tylko do użytku niekomercyjnego` | `Non-commercial use only` |
| **Proste zdanie pod spodem** | `Nie używaj tego głosu w pracy ani dla klientów. Do pracy wybierz ZONOS3-Mini.` | `Do not use this voice at work or for clients. For work, choose ZONOS3-Mini.` |
| **Odnośnik do licencji** | `Zobacz licencję (CC BY-NC 4.0)` → `https://creativecommons.org/licenses/by-nc/4.0/` *(oraz w panelu/notach: karta modelu `https://huggingface.co/software-mansion/Reverb-TTS`)* | `View license (CC BY-NC 4.0)` → `https://creativecommons.org/licenses/by-nc/4.0/` *(plus model card `https://huggingface.co/software-mansion/Reverb-TTS`)* |
| **Jednorazowy komunikat po aktualizacji (tytuł)** | `Używasz głosu Reverb-TTS (tylko do użytku niekomercyjnego)` | `You are using the Reverb-TTS voice (non-commercial use only)` |
| **Treść komunikatu** | `Reverb-TTS zostaje włączony tak jak dotąd. Nie używaj tego głosu w pracy ani dla klientów. Do pracy wybierz ZONOS3-Mini.` | `Reverb-TTS stays on as before. Do not use this voice at work or for clients. For work, choose ZONOS3-Mini.` |
| **Przycisk główny** | `Przełącz na ZONOS3-Mini` | `Switch to ZONOS3-Mini` |
| **Przycisk drugorzędny** | `Zostaw Reverb (prywatnie)` | `Keep Reverb (personal use)` |

#### Gdzie to pokazać i jak ma działać

1. **Lista głosów i modeli — zawsze widoczne (przed pobraniem, po pobraniu i po wybraniu):**
   - **Ekran Głos (`apps/desktop/src/routes/glosModel.ts`, `apps/desktop/src/routes/dc/glos.tpl.html`, `glos.logic.ts`):** w `SpeechModelRow` dodać pole `nonCommercial: true` i `licenseUrl` dla wpisu `reverb`. Obok nazwy `Reverb-TTS` zawsze renderować wyraźny znacznik (np. `badge badge--amber`) **`Tylko do użytku niekomercyjnego`** — niezależnie od tego, czy model ma stan `idle`, `busy`, czy `done` (`✓ Pobrano`). Pod nazwą wyświetlać proste zdanie `Nie używaj tego głosu w pracy ani dla klientów. Do pracy wybierz ZONOS3-Mini.` oraz klikalny odnośnik `Zobacz licencję (CC BY-NC 4.0)` (otwierany w przeglądarce systemowej przez `openUrl`).
   - **Ustawienia → „4. Głos wyjściowy (TTS)” (`apps/desktop/src/routes/settings.tsx`, `apps/desktop/src/lib/voiceDefaults.ts`):** przy opcji `Reverb-TTS` w `TTS_MODE_OPTIONS` dodać znacznik `Tylko do użytku niekomercyjnego` widoczny na liście wyboru, a gdy `ttsMode === "reverb"` (także po pobraniu i wybraniu!), pod wyborem zawsze pokazywać proste zdanie z odnośnikiem do licencji zamiast obecnego opisu technicznego.
   - **Panel aktywnego silnika i pobierania (`apps/desktop/src/components/VoiceEnginePanel.tsx`, `ReverbDownloadPanel.tsx`, `apps/desktop/src/lib/voiceEngine.ts`):**
     - W `ReverbDownloadPanel.tsx` zastąpić prawniczy akapit `text.pl.license` / `text.en.license` znacznikiem + prostym zdaniem + odnośnikiem do licencji (z krótką dopiską o dekoderze Higgs Audio 2 w odnośniku/szczegółach) i pokazywać go również, gdy `isReady === true`.
     - W `VoiceEnginePanel.tsx`, gdy `status.engine === "reverb"`, wyświetlać znacznik **`Tylko do użytku niekomercyjnego`**, proste zdanie i odnośnik do licencji także wtedy, gdy model jest już pobrany i działa.
   - **Tłumaczenia (`apps/desktop/src/i18n/pl.ts`, `en.ts`, `screens.en.ts`, `tpl.pl.ts`, `tpl.en.ts`):** zaktualizować klucze `glos.speechIntro`, `glos.sm.reverb.note`, `glos.engineWeightsMissing` oraz wpis w `screens.en.ts`, żeby w całym Desku był jeden spójny, prosty język zamiast formułki o „wagach CC BY-NC 4.0”.
2. **Migracja osób, które już dziś mają wybrany Reverb-TTS:**
   - **Nie przełączamy głosu w tle:** jeśli użytkownik przed aktualizacją miał `desk2.voice.ttsMode === "reverb"` (albo `auto` z pobranym i aktywnym Reverbem na Macu), po aktualizacji **zostaje mu Reverb-TTS**.
   - **Jednorazowy baner po aktualizacji:** gdy aktywny głos to Reverb i w `localStorage` brak flagi `desk2.voice.reverbNonCommercialNoticeSeen` (wersjonowanej np. `"v1"`), Desk **raz** pokazuje baner (na górze ekranu Głos / w Ustawieniach głosu oraz w powiadomieniu po starcie, gdy głos lokalny jest włączony) z prostą informacją, odnośnikiem do licencji i przyciskiem **`Przełącz na ZONOS3-Mini`** (przełącza `ttsMode` na `zonos3`, rozpoczyna pobranie wag ZONOS3-Mini jeśli ich jeszcze nie ma i zapisuje flagę) oraz **`Zostaw Reverb (prywatnie)`** (tylko zapisuje flagę, zostawiając Reverb; stały znacznik na liście głosów pozostaje widoczny).
3. **Dokumentacja i strona do pobierania:**
   - **`README.md` i `README.pl.md`:** w sekcji `License` / `Licencja` dopisać krótką notkę o głosach lokalnych: domyślny głos **ZONOS3-Mini** (Apache-2.0 / MIT) można używać w pracy i dla klientów, natomiast opcjonalny głos **Reverb-TTS** jest **tylko do użytku niekomercyjnego** — *„Nie używaj tego głosu w pracy ani dla klientów. Do pracy wybierz ZONOS3-Mini.”* + odnośnik do `https://creativecommons.org/licenses/by-nc/4.0/` (i odpowiednik po angielsku w `README.md`).
   - **`THIRD_PARTY_NOTICES.md`:** na początku sekcji `## Local Reverb helper runtime` dodać tę samą prostą informację wprost (obok formalnej noty CC BY-NC 4.0 i linku do licencji) oraz nową sekcję dla `ZONOS3-Mini` (MIT kod / Apache-2.0 wagi).
   - **Strona do pobierania (`site/strings.mjs`, `site/build.mjs`):** sprawdzone — obecnie strona nie wymienia nazw silników ani listy głosów, więc na dziś nie wymaga zmian. Jeśli w przyszłości pojawi się na niej lista głosów lub modeli, przy Reverb-TTS musi znaleźć się dokładnie ten sam znacznik (`Tylko do użytku niekomercyjnego` / `Non-commercial use only`), proste zdanie i link do licencji.

---

## 6. Notatka o pozostałych kandydatach (pominiętych w finale)

Wcześniej sprawdzone i odrzucone:
- **MOSS-TTS-Nano-100M (ONNX, Apache-2.0, 728 MB):** fatalna jakość polskiego (WER 55,8% Whisper / 64,0% TinyASR czysto, 69,5% w szumie, częste zapętlanie i bełkot) oraz wolniejszy niż czas rzeczywisty na CPU x86_64 w Colab (RTF 1,57–1,87).
- **Chatterbox Multilingual (ONNX Q4, MIT, 1,55 GB):** oficjalny eksport `onnx-community/chatterbox-multilingual-ONNX` wywala się błędem `Gather idx=2360..2370 out of bounds [-2352, 2351]` na 11 polskich literach (`ą, ć, ę, ń, ś, ź, ż`), a na 2-słownym zdaniu bez diakrytyków trwa 5,8 s na M5 Pro (RTF ~4,5).
- **gradium/phonon-40m-pl (CC BY-NC 4.0):** zakaz użycia komercyjnego + model za bramką rejestracji na Hugging Face (`gated: auto`, bramki nie omijano).
- **Piper PL (`gosia`/`darkman`, 64 MB, CC0/MIT wagi, ale `espeak-ng` GPL-3.0+):** najszybszy (22 ms Mac / 75 ms Linux, WER 11,0–11,6%), lecz brzmi wyraźnie bardziej syntetycznie, kaleczy terminy angielskie (`branch`, `Claude`, `Codex`) i wymaga wydzielenia `espeak-ng` do osobnego pomocnika GPL.

---

## 7. Skrypty odtworzenia

Wszystkie skrypty leżą w `docs/badania/glos-deska/` (modele i nagrania poza repozytorium w `/Volumes/agents/build/glosy-proba`):
- `zdania60.json` — zestaw 60 polskich zdań testowych (15 krótkich, 30 średnich, 15 długich),
- `zmierz_silnik.py`, `sprawdz_zonos3.py` — pomiary na Macu (Metal i CPU 4t), spójność głosu i test 10 krótkich komend,
- `telefon_i_szum.py`, `ocen_stt.sh`, `policz.py` — kodek 16 kHz IMA ADPCM z `remote_audio.rs`, szum 10 dB, ocena Whisper Turbo + TinyASR,
- `colab_linux.py`, `bench_zonos3_linux.py`, `bench_reverb_linux.py` — pomiary na Linuksie x86_64 bez GPU w Google Colab,
- `zbuduj_probki_3.py` — generator strony HTML do ślepego odsłuchu finałowej trójki (`probki-3.html`).
