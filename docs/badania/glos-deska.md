# Jeden lokalny głos dla Deska (macOS, Windows, Linux)

Próba z 28.12.2026, Desk 2.0.19. Pomiary lokalne na MacBooku Pro (Apple M5 Pro, 18 rdzeni, 64 GB RAM, 4 wątki CPU, `nice 10`, po jednym modelu naraz) oraz na Linuksie x86_64 bez karty graficznej w Google Colab (8 rdzeni CPU: Intel Xeon 2,20 GHz i AMD EPYC 7B12). W aplikacji nic nie zmieniono.

## W skrócie

- **Czy Reverb działa na Windowsie i Linuksie?** **Technicznie da się go tam zbudować i uruchomić, ale zwykły komputer bez karty graficznej nie nadąży z rozmową.** Dokładnie nasz niezmieniony kod `reverb-helper` skompilował się na Linuksie w Colab bez jednej poprawki i wygenerował poprawny polski WAV, **ale bez GPU liczy 2,5–5,7× wolniej niż czas rzeczywisty**: „Klikam Zapisz.” trwa **5,7 s**, średnie zdanie **10,4 s**, długie **25,9 s** (tak samo na 4 i na 8 wątkach), a pamięć to **4,2 GB RAM**. Na Macu ratuje go szybki GPU Metal. Dodatkowo minusami Reverba są **licencja CC BY-NC 4.0** (zakaz użycia w firmie), **rozmiar ok. 1 GB** (i 4,2 GB RAM) oraz brak normalizacji liczb i dat.
- **Jeden głos lokalny dla wszystkich trzech systemów (bez GPU):** rekomendacja główna to **Supertonic 3 (ONNX Runtime)** z prostym polskim normalizatorem tekstu (liczby, daty, godziny, skróty). Jest lekki (**383 MB** do pobrania, ~0,6 GB RAM), działa bez GPU na Windowsie, Linuksie i Macu **3–8× szybciej niż czas rzeczywisty**, ma 10 gotowych głosów (męskie i żeńskie), najlepiej znosi polskie diakrytyki i szum telefoniczny, a integracja w Ruście opiera się wyłącznie na ONNX Runtime (zero `espeak-ng`, zero GPL).
  - *Warunek:* wagi są na **BigScience OpenRAIL-M** — wolno używać w darmowej aplikacji MIT i w firmie, ale trzeba pokazać użytkownikowi licencję i warunki użycia z Załącznika A.
- **Alternatywa 100% bez ograniczeń użycia (czyste MIT + Apache-2.0):** **ZONOS3-Mini (GGUF `backbone-ptq + zac-keep2`)**. Jako jedyny z czołówki **strumieniuje dźwięk w trakcie generowania** (pierwszy dźwięk po 0,3–0,4 s na Macu i 0,6–0,8 s na Linuksie bez GPU, RTF 0,49–0,91) i ma wbudowany świetny polski normalizator liczb, dat i skrótów (`zyphra-textnorm`, MIT). Koszt: 1,12 GB pobierania, 1,6–2,0 GB RAM, kompilacja C++/ggml na 3 systemy oraz brak rodzimego polskiego głosu wśród 27 wbudowanych (lekki akcent i słabsze pojedyncze 1–2-słowne hasła).
- **Ślepy odsłuch dla właściciela:** Reverb startuje w odsłuchu na równi z innymi jako jeden z 5 głosów (**Głos A–E**). Strona HTML jest zapisana jako artefakt Deska (`Ślepy odsłuch głosów lokalnych (8 zdań)`) oraz w `/Volumes/agents/build/glosy-proba/probki.html` i `probki-hq.html`.
- **Kto odpadł w próbach:**
  - **MOSS-TTS-Nano-100M (ONNX):** tragiczny polski (56–70% błędnych słów, halucynacje i zapętlanie) oraz wolniejszy niż czas rzeczywisty na CPU x86_64 (RTF 1,57–1,87).
  - **Chatterbox Multilingual (ONNX Q4):** krytyczny błąd oficjalnego eksportu ONNX — wywala się na 11 polskich literach (`ą, ć, ę, ń, ś, ź, ż`), bo tablica embeddingów ma 2352 pozycje, a polskie znaki mają indeksy 2360–2370; do tego 5,8 s na 2 słowa na M5 Pro.
  - **gradium/phonon-40m-pl:** odpada licencyjnie (**CC BY-NC 4.0**, zakaz w firmie) i jest za bramką rejestracji na Hugging Face (`gated: auto`, bramki nie omijano).
  - **Piper PL (`gosia` / `darkman`):** błyskawiczny (22 ms Mac / 75 ms Linux, 64 MB), ale brzmi wyraźnie bardziej syntetycznie, kaleczy angielskie terminy techniczne i ciągnie za sobą `espeak-ng` na GPL-3.0+. Warto zostawić go wyłącznie jako opcjonalny, ultralekki zapas (wydzielony do osobnego pomocnika GPL).

---

## 1. Czy obecny Reverb działa na Windowsie i Linuksie?

Sprawdzono cały łańcuch budowania i uruchamiania Reverba w Desku (`apps/desktop/scripts/reverb-helper.mjs`, `apps/desktop/src-tauri/reverb-helper/*`, `voice/tts.rs`, `voice/reverb_session.rs`, `voice/playback.rs`, `tauri.macos.conf.json`), a potem **faktycznie zbudowano i zmierzono** pomocnika na Linuksie (Google Colab, 8 rdzeni Intel Xeon, bez GPU).

### 1.1. Co jest przenośne, a co tylko dla macOS

| Element | Status | Co konkretnie trzeba zmienić dla Linuksa i Windowsa |
|---|---|---|
| **Rdzeń modelu (`runtime.cpp`, `server.cpp`, `llama.cpp` + `mtmd` + `ggml`, wagi GGUF)** | **Przenośne (Linux i Windows)** | Czysty C++17 + CMake. `ggml` ma natywny backend CPU (AVX2/AVX-512 na x86_64, NEON na arm64) i opcjonalnie Vulkan/CUDA. Flagi `-ngl 99` i `config.use_gpu = true` w `runtime.cpp` same bezpiecznie spadają na CPU, gdy brak GPU. Na Linuksie kod skompilował się **bez żadnej zmiany**. |
| **Odtwarzanie audio w Desku (`voice/playback.rs`, `voice/reverb_session.rs`)** | **Przenośne** | Desk w normalnej pracy używa `--serve` (JSONL po `stdin`/`stdout` + pliki WAV) i odtwarza je biblioteką **`cpal`** (działa na macOS CoreAudio, Windows WASAPI, Linux ALSA/Pulse/PipeWire). Zamykanie procesu w `tts.rs` ma już gałąź Windows (`taskkill.exe`), a `resolve_reverb_helper` szuka już `.exe`. |
| **`reverb-helper/main.cpp`** | **3 miejsca POSIX/macOS** | 1) `#include <spawn.h>`, `<sys/wait.h>`, `<unistd.h>` (na Linuksie działa, **na Windowsie MSVC się nie skompiluje**). 2) Funkcja `play()` woła na sztywno **`/usr/bin/afplay`** przez `posix_spawn` — w trybie `--serve` (używanym przez Desk) w ogóle nie jest wywoływana; wystarczy zamknąć w `#ifdef __APPLE__`. 3) `mkdtemp()` (POSIX — brak w MSVC; również nieużywane w trybie `--serve`). 4) Napis `--version` ma na sztywno `Metal`. |
| **`reverb-helper/CMakeLists.txt`** | **1 flaga macOS** | `GGML_METAL_EMBED_LIBRARY ON` jest specyficzne dla macOS (na Linuksie CMake ją zignorował; dla porządku warto dać w `if(APPLE)`). |
| **`scripts/reverb-helper.mjs`** | **Blokada macOS** | Linia 62 (`if (process.platform !== "darwin") return;`) blokuje budowanie poza macOS. Brakuje triple dla Linuksa i Windowsa (`x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu`, `x86_64-pc-windows-msvc`), rozszerzenia `.exe`, ścieżki `Release/reverb-tts-helper.exe` dla MSVC i pominięcia `-DCMAKE_OSX_DEPLOYMENT_TARGET=13.0`. |
| **`voice/tts.rs` i `tauri.macos.conf.json`** | **Blokada macOS** | 3× `cfg!(target_os = "macos")` w `tts.rs` (linie 371, 531, 1295) oznaczają Reverb jako nieobsługiwany poza macOS. `externalBin: ["binaries/reverb-tts-helper"]` i `reverb-third-party.txt` są dopisane tylko w `tauri.macos.conf.json`, a nie w `tauri.conf.json` / konfiguracjach Linux i Windows. |

### 1.2. Pomiar naszego `reverb-tts-helper` na Linuksie bez GPU (Colab, 8 rdzeni Intel Xeon 2,20 GHz, AVX2)

Zbudowano dokładnie przypiętą wersję `llama.cpp` (`18e1bd7e…`, SHA-256 zweryfikowane) z naszym niezmienionym `apps/desktop/src-tauri/reverb-helper/` (4 wątki) oraz wariant z 8 wątkami (`-t 8`, `n_threads = 8`), pobrano te same wagi GGUF (`Reverb-TTS-Q8_0.gguf` + `mmproj-Reverb-TTS-F16.gguf`) i zmierzono 12 zdań (po 4 krótkie, średnie i długie, z dzieleniem na zdania jak w Desku).

| Wariant na Linuksie (bez GPU) | Start + 1. słowo | RAM start / szczyt | Krótkie (1–4 sł.): TTFA / koniec | Średnie: TTFA / koniec | Długie (2 zd.): TTFA / koniec | RTF (kr. / śr. / dł.) | CPU s / 1 s audio |
|---|---:|---:|---:|---:|---:|---:|---:|
| **Reverb — 4 wątki** (kod z Deska) | 8,47 s | 4097 / 4199 MB | **5740 / 6033** ms | **10366 / 11123** ms | **10495 / 15836** → **25867 / 27663** ms | **5,59 / 2,70 / 2,51** | 9,7–21,0 |
| **Reverb — 8 wątków** (całe 8 rdzeni) | 6,93 s | 4098 / 4207 MB | **5910 / 7495** ms | **10276 / 10863** ms | **11287 / 15487** → **25708 / 27614** ms | **5,70 / 2,64 / 2,52** | 18,7–40,6 |

**Odpowiedź wprost: zwykły komputer bez karty graficznej NIE nadąży z rozmową na Reverbie.**
- Na krótkie „Klikam Zapisz.” (1,05 s dźwięku) czeka się **5,5–7,0 s** (na Macu z Metalem: 0,19 s — **30× szybciej**).
- Na pierwsze zdanie zwykłej odpowiedzi czeka się **10–16 s**, a każda sekunda mowy liczy się **2,5–2,7 s**, więc przy kilku zdaniach robią się kilkunastosekundowe przerwy ciszy.
- Zwiększenie wątków z 4 do 8 **niczego nie przyspieszyło** — wąskim gardłem jest ciężki dekoder audio FP16 (`mmproj-Reverb-TTS-F16.gguf`, 651 MB) i przepustowość pamięci CPU.
- Nawet na szybszym domowym procesorze bez GPU (ok. 2× szybszym od Xeona 2,2 GHz) oznacza to wciąż **~3 s opóźnienia na 2 słowa**, **~5 s na pierwsze zdanie** i **RTF > 1,2** — nadal za wolno do rozmowy na żywo i klikania. Na Windowsie/Linuksie Reverb miałby sens tylko przy włączonej akceleracji GPU (CUDA/Vulkan), co nie spełnia warunku działania na zwykłych komputerach bez karty graficznej.

---

## 2. Licencje (sprawdzone w źródłach pierwotnych 28.12.2026)

Pytanie: czy wolno w darmowej aplikacji na **MIT**, także używanej **w firmie**, i jakie są ograniczenia? To nie jest porada prawna — zestawienie opiera się wprost na plikach `LICENSE`, kartach modeli na Hugging Face i repozytoriach GitHub.

| Kandydat | Kod (runtime) | Wagi modelu | Gotowe głosy | Wolno w darmowym Desku MIT i w firmie? | Główne ograniczenia, minusy i uwagi | Decyzja |
|---|---|---|---|---|---|---|
| **Zyphra/ZONOS3-Mini** ([HF](https://huggingface.co/Zyphra/ZONOS3-Mini), [GH](https://github.com/Zyphra/ZONOS3-Mini)) | **MIT** (`zonos3.cpp`, `ggml`, `zyphra-textnorm`) | **Apache-2.0** | 27 głosów w repo (**Apache-2.0 / MIT**), brak polskiego | **Tak, bez zastrzeżeń** | Zachować noty MIT/Apache-2.0. Minus: duży rozmiar (1,12 GB) i brak rodzimego polskiego presetu. | **Mierzony** |
| **Supertone/supertonic-3** ([HF](https://huggingface.co/Supertone/supertonic-3), [GH archiwum](https://github.com/supertone-oss-archive/supertonic)) | **MIT** (Rust, C++, JS, Python) | **BigScience OpenRAIL-M** (`LICENSE` na HF) | 10 stylów (`M1–M5`, `F1–F5`, **OpenRAIL-M**) | **Tak, warunkowo** | Komercyjne i firmowe użycie dozwolone (pkt 1.i, 2–3), **ale** pkt 4.a i 5 wymagają przekazania licencji i egzekwowania Załącznika A (zakaz podszywania się, porad medycznych, decyzji prawnych, wymóg oznaczenia głosu AI). Repo zarchiwizowane (`supertone-oss-archive`, przypięty commit `aafc6e32…`). | **Mierzony** |
| **Reverb-TTS** ([HF GGUF](https://huggingface.co/ggml-org/Reverb-TTS-GGUF)) | **MIT** (`llama.cpp`) | **CC BY-NC 4.0** + Higgs Audio 2 | `pl_male_standard` (**CC BY-NC 4.0**) | **Nie w firmie (minus: CC BY-NC 4.0)** | **Minusy:** zakaz użycia komercyjnego/w firmie bez zgody, duży rozmiar (**ok. 1,00 GB** pobrania i **4,2 GB RAM**), bez GPU nie nadąża (RTF 2,5–5,7). Startuje w porównaniu i odsłuchu na równi z innymi. | **Mierzony na Macu i Linuksie** |
| **OpenMOSS/MOSS-TTS-Nano-100M** ([HF ONNX](https://huggingface.co/OpenMOSS-Team/MOSS-TTS-Nano-100M-ONNX), [GH](https://github.com/OpenMOSS/MOSS-TTS-Nano)) | **Apache-2.0** (`LICENSE` na GH) | YAML: **Apache-2.0** | 18 głosów (CN/EN/JP, brak PL) | **Tak, z luką formalną** | W repo wag na HF brak pliku `LICENSE`, a w README zostało zdanie *„before root LICENSE is published, treat as not yet licensed”*. | **Mierzony (odpadł jakością i CPU)** |
| **ResembleAI/chatterbox** ([HF](https://huggingface.co/ResembleAI/chatterbox), [ONNX](https://huggingface.co/onnx-community/chatterbox-multilingual-ONNX)) | **MIT** (`chatterbox` i `perth`) | **MIT** | 1 głos (`default_voice.wav`, EN) | **Tak, z uwagą o głosie** | README: *„Prompts are sourced from freely available data on the internet”* — niejasne prawa do `default_voice.wav`. | **Mierzony (padł na PL)** |
| **Piper PL (`gosia` / `darkman`)** ([HF](https://huggingface.co/rhasspy/piper-voices)) | **MIT / Apache-2.0**, ale **`espeak-ng` to GPL-3.0+** | **MIT** | `OHF-Voice/voice-datasets`: **CC0** | **Wagi tak; `espeak-ng` wymaga osobnego procesu** | Jak wykryto w `docs/badania/tinyasr.md`, dzisiejszy Desk statycznie linkuje `espeak-ng` (GPL-3.0+) przez `sherpa-rs`. Dla czystego MIT trzeba wynieść Pipera do osobnego pomocnika GPL lub zastąpić fonemizer. | **Mierzony** |
| **gradium/phonon-40m-pl** ([HF](https://huggingface.co/gradium/phonon-40m-pl)) | MIT/Apache | **CC BY-NC 4.0** | `default-voice.safetensors` (**CC BY-NC 4.0**) | **Nie** (tylko `phonon-31m-en` ma Apache-2.0) | Dodatkowo repozytorium na HF jest za bramką (`gated: auto`, HTTP 401 bez ręcznej akceptacji na koncie) — bramki nie obchodzono, więc brak pomiaru lokalnego. | **Odpadł (nie mierzony)** |

---

## 3. Szybkość, strumieniowanie, pamięć i rozmiar

### 3.1. MacBook Pro (Apple M5 Pro, 4 wątki, `nice 10`, po jednym modelu naraz)

Czasy od gotowego tekstu do **pierwszego dźwięku (TTFA)** i do **końca wypowiedzi** w milisekundach: **mediana / 95. percentyl** na 60 polskich zdaniach (15 krótkich 1–4 słowa, 30 średnich, 15 długich) po 1 zdaniu rozgrzewki. Reverb działa tu na swoim domyślnym backendzie **Metal (GPU) + CPU**; wszystkie pozostałe wyłącznie na CPU (4 wątki).

| Silnik | Strumień? | Pobieranie | Start | RAM start / szczyt | Krótkie (1–4 sł.): TTFA / koniec | Średnie: TTFA / koniec | Długie: TTFA / koniec | RTF (śr./dł.) | CPU s / 1 s audio | Minusy licencji / rozmiaru |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **Piper PL (`gosia`)** | Nie | **64 MB** | **0,26 s** | **226 / 526 MB** | **22 / 27** ms | **98 / 142** ms | **129 / 223** → **218 / 240** ms | **0,02** | **0,08** | `espeak-ng` GPL-3.0+ |
| **Supertonic 3 (ONNX)** | Nie (po zdaniach) | **383 MB** | **0,53 s** | **497 / 626 MB** | **245 / 267** ms | **717 / 849** ms | **1519 / 1703** ms\* | **0,12** | **0,46** | OpenRAIL-M (Załącznik A) |
| **Reverb-TTS (GGUF, Metal)** | Nie (po zdaniach) | 1,00 GB | 1,11 s | 4196 / 4247 MB | **194 / 205** ms | **474 / 852** → **516 / 931** ms | **468 / 769** → **893 / 1233** ms | 0,13 / 0,09 | 0,03 (GPU) | **CC BY-NC 4.0**, **~1 GB** (4,2 GB RAM), wolny bez GPU |
| **ZONOS3-Mini (GGUF)** | **Tak** | 1,12 GB | 1,52 s | 1728 / 1963 MB | **312 / 1383** → **578 / 2178** ms | **396 / 915** → **1791 / 3071** ms | **267 / 513** → **1639 / 2427** ms | 0,28 / 0,13 | 0,97 / 0,52 | ~1,1 GB (1,8 GB RAM), brak głosu PL |
| **MOSS-TTS-Nano (ONNX)** | **Tak** | 728 MB | 2,93 s | 1269 / 1562 MB | **66 / 83** → 811 / 2587 ms | **108 / 173** → 2512 / 5668 ms | **113 / 164** → 4698 / 7216 ms | 0,51 / 0,34 | 2,52 / 2,21 | Brak pliku `LICENSE` w repo HF |
| **Chatterbox Q4 (ONNX)** | Nie | 1,55 GB | 9,93 s | — | **5809 ms** („Klikam Zapisz.”) | *crash na PL* | *crash na PL* | ~4,5 | — | ~1,55 GB, niejasne źródło `default_voice.wav` |

*\* W Supertonic 3 skrypt podał oba zdania długiego wpisu naraz (mieściły się w limicie 300 znaków `chunk_text`). Przy dzieleniu na pojedyncze zdania jak w Desku (`remote_audio/talk.rs`), TTFA długiej odpowiedzi to czas 1. zdania — ok. **0,5–0,7 s**.*
*Podczas serii ZONOS3-Mini i Reverb obciążenie systemu od innych sesji na Macu wzrosło do ~22–25 (na 18 rdzeni), co podbiło p95 krótkich zdań ZONOS3-Mini (w spokojnym teście dymnym krótkie zdanie miało TTFA 244 ms i koniec 391 ms).*

### 3.2. Linux x86_64 bez karty graficznej (Google Colab, 8 rdzeni CPU)

Pomiar wykonany zdalnie przez `~/.local/bin/colab-test` na publicznych danych (`zdania60.json`).

| Silnik | CPU (Linux x86_64) | Wątki | Start | RAM szczyt | Krótkie: TTFA / koniec | Średnie: TTFA / koniec | Długie: TTFA / koniec | RTF (kr. / śr. / dł.) | Nadąży bez GPU? |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| **Piper PL (`gosia`)** | Intel Xeon 2,2 GHz | 4 | 1,28 s | 540 MB | **75 / 84** ms | **295 / 333** ms | **690 / 831** ms | **0,05 / 0,04 / 0,06** | **Tak (z ogromnym zapasem)** |
| **Supertonic 3 (ONNX)** | Intel Xeon 2,2 GHz | 4 | **1,10 s** | **651 MB** | **589 / 689** ms | **1742 / 2089** ms | **3831 / 4096** ms\* | **0,37 / 0,25 / 0,27** | **Tak (3–4× szybciej niż live)** |
| **ZONOS3-Mini (GGUF)** | AMD EPYC 7B12 | 4 | 1,30 s | 1607 MB | **598 / 608** → 1292 / 1490 ms | **729 / 896** → 4490 / 5139 ms | **781 / 858** → 6228 / 8417 ms | **0,91 / 0,52 / 0,49** | **Tak (strumień ~0,6–0,8 s)** |
| **MOSS-TTS-Nano (ONNX)** | Intel Xeon 2,2 GHz | 4 | 4,68 s | 1748 MB | **347 / 392** → 5756 / 19665 ms | **307 / 379** → 11959 / 15687 ms | **350 / 476** → 27835 / 32446 ms | **1,87 / 1,57 / 1,58** | **Nie (zacina się)** |
| **Reverb-TTS (GGUF)** | Intel Xeon 2,2 GHz | 4 | 8,47 s† | 4199 MB | **5740 / 6033** ms | **10366 / 11123** ms | **10495 / 15836** → **25867** ms | **5,59 / 2,70 / 2,51** | **Nie (2,5–5,6× za wolny)** |
| **Reverb-TTS (GGUF)** | Intel Xeon 2,2 GHz | 8 | 6,93 s† | 4207 MB | **5910 / 7495** ms | **10276 / 10863** ms | **11287 / 15487** → **25708** ms | **5,70 / 2,64 / 2,52** | **Nie (8 wątków nie pomaga)** |
| **Chatterbox Q4 (ONNX)** | Intel Xeon 2,2 GHz | 4 | — | — | *crash na `ę` (`idx=2360`)* | — | — | — | **Nie (crash na PL)** |

*† Dla Reverba podano czas pierwszego wywołania (leniwe wczytanie wag + synteza słowa „Gotowe.”).*

---

## 4. Zrozumiałość po polsku (czysto, przez telefon i w szumie)

Wszystkie 60 zdań (liczby, godziny, daty, kwoty, skróty, nazwy własne, `commit`, `branch`, `Claude`, `Codex`, polskie diakrytyki `ą ę ł ż ź ć ń ó ś`, pytania i krótkie komunikaty klikania) wygenerowano każdym silnikiem i przepisano **dwoma** silnikami rozpoznawania mowy (jak w `docs/badania/tinyasr.md`):
- **Whisper Large v3 Turbo INT8** (pliki z Deska),
- **TinyASR `pl-cs-sk`** z listą słów technicznych Deska.

Następnie te same 60 nagrań przepuszczono przez:
1. **Przez telefon:** resampling do 16 kHz mono + dokładny kodek **20 ms IMA ADPCM** z `apps/desktop/src-tauri/src/remote_audio.rs` (320 próbek/ramkę, ciągły `step_index`),
2. **Telefon + szum:** wersja ADPCM + szum różowy 10 dB poniżej poziomu mowy.

### 4.1. Błędne słowa WER % [95% przedział ufności] (mniej = lepiej)

| Silnik | Czysto — Whisper | Czysto — TinyASR | Telefon (16 kHz ADPCM) — Whisper | Telefon — TinyASR | Telefon + szum 10 dB — Whisper | Telefon + szum — TinyASR |
|---|---|---|---|---|---|---|
| **Piper PL (`gosia`)** | **11,0%** [8,2–14,4] (CER 3,7%, ok 20/60) | 11,6% [8,7–14,8] (ok 28/60) | **11,4%** [8,6–14,6] | 12,3% [9,1–15,7] | **13,0%** [10,3–16,4] | 15,5% [11,8–19,5] |
| **ZONOS3-Mini** | **11,8%** [8,7–15,8] (CER 5,5%, ok 19/60) | **10,5%** [7,5–14,0] (ok 23/60, 2 puste) | **11,6%** [8,6–15,4] | **10,2%** [7,4–13,4] (1 puste) | 15,2% [11,1–20,5] | 13,3% [9,5–18,1] (4 puste) |
| **Supertonic 3** | **12,7%** [9,3–16,5] (CER 6,7%, **ok 27/60**) | **11,2%** [8,0–14,7] (**ok 29/60**, 0 pustych) | 13,2% [9,8–17,4] | **11,3%** [7,8–15,1] (**ok 30/60**) | 16,6% [11,8–23,4] | **12,1%** [9,0–15,3] (**ok 27/60**) |
| **Reverb-TTS** | 20,3% [15,0–25,9] (CER 14,3%, ok 24/60) | 20,0% [14,7–25,4] (ok 28/60) | 20,9% [15,6–26,5] | 19,5% [14,5–25,0] | 20,8% [15,4–26,5] | 19,7% [14,4–25,1] |
| **MOSS-TTS-Nano** | 55,8% [43,3–72,0] (ok 0/60) | 64,0% [52,4–75,3] (28 pustych) | 59,0% [44,2–77,7] | 66,4% [55,4–77,2] (30 pustych) | 69,5% [53,5–90,0] | 69,3% [58,2–79,6] (34 puste) |

*Ważna uwaga metodologiczna:* w krótkich 1–2-słownych nagraniach (~0,8–1,8 s) Whisper z `tail_paddings=1000` potrafi dopisać echo (np. „Gotowe. Gotowe.”), mimo że sam plik WAV zawiera dokładnie jedno wypowiedzenie (sprawdzone po obwiedni energii audio i potwierdzone przez TinyASR). Dlatego wynik Supertonic 3 na Whisperze (12,7%) jest sztucznie zawyżony o ok. 2 pp na krótkich komendach — w TinyASR Supertonic 3 ma **0 pustych wyników** i **najwięcej idealnych zdań** (29/60 czysto, 30/60 przez telefon). Z kolei wysoki ogólny WER **Reverb-TTS** (20%) bierze się niemal wyłącznie z nieczytania cyfr, dat i godzin — na zdaniach bez cyfr Reverb jest w ścisłej czołówce (patrz tabela niżej).

### 4.2. Rozbicie błędów według kategorii (Whisper, czyste)

| Kategoria | Piper PL | Supertonic 3 | ZONOS3-Mini | Reverb-TTS | MOSS-Nano |
|---|---:|---:|---:|---:|---:|
| Diakrytyki (`ą ę ł ż ź ć ń`) | 7,8% | **4,8%** | 6,6% | 7,8% | 28,1% |
| Nazwy własne | 6,6% | **5,0%** | 7,4% | 11,6% | 35,5% |
| Pytania | 7,0% | 9,6% | 7,0% | **3,5%** | 33,9% |
| Terminy techniczne (`commit`, `branch`, `Claude`, `Codex`) | 14,3% | 17,9% | 18,3% | **13,8%** | 38,8% |
| Liczby | **9,7%** | 13,2% | 13,1% | 31,6% | 52,8% |
| Godziny (`14:30`, `7:05`) | **5,0%** | 14,0% | 10,0% | 43,0% | 106,0% |
| Daty (`28.12.2026`, `3 maja`) | **5,0%** | 13,0% | **7,0%** | 45,0% | 106,0% |
| Kwoty (`149,99 zł`, `2450 PLN`) | **5,7%** | 16,5% | **8,6%** | 37,9% | 102,9% |
| Skróty (`np.`, `tzn.`, `ok.`, `itd.`, `godz.`) | 13,3% | 13,8% | **9,0%** | 22,3% | 46,6% |

Przejście przez kodek telefoniczny **16 kHz IMA ADPCM** praktycznie nie pogarsza zrozumiałości żadnego z czterech głównych silników (różnica 0,1–0,7 pp). Dopiero dodanie silnego szumu (10 dB) różnicuje głosy: w TinyASR najlepiej trzyma się **Supertonic 3** (12,1%), przed ZONOS3-Mini (13,3%) i Piperem (15,5%).

### 4.3. Zdania, które brzmią źle (ucięcia, powtórzenia, akcent, czytanie liter)

- **Supertonic 3:**
  - *Czytanie liter i nierozwinięte skróty / daty* (brak polskiej normalizacji tekstu):
    - `s01`: `28.12.2026` → przeczytane jako zlepek cyfr (*„22.00 w 26.00”* / *„226”*),
    - `s04`: `149,99 zł`, `tzn.` → *„149992… Tecennane”*,
    - `s07`: `np.`, `ok.`, `itd.` → czytane literami jako *„NMPT… OKY… i DD”*,
    - `s14`: `ul.`, `godz.` → *„ul… o GODS”*,
    - `s27`: `16 kHz`, `20 ms` → *„16KHAS… 20 mys”*,
    - `s30`: `22:45` → *„22 zbi 5”*,
    - `d03`: `31.12.2026`, `3890,50 zł` → *„30.12.26… 3.80.90.50 zł”*.
  - *Słowa angielskie w polskim zdaniu:* `k15` (`Scalam branch.` → *„Skalem branż”*), `s09` (`Claude`, `commit`, `branch` → *„Cloud… Komet… branż”*, choć TinyASR rozpoznał `Claude` i `commit` poprawnie), `s10` (`worktree` → *„Work3”*).
  - *Brak ucięć i brak zapętleń:* 0 uciętych nagrań, 0 realnych powtórzeń (echo w Whisperze na `k02, k06, k10, k13, s12` nie istnieje w pliku WAV).
- **Reverb-TTS:**
  - *Kompletny rozpad na cyfrach, godzinach, datach i kwotach* (bez normalizacji tekstu czyta cyfry obcojęzycznym bełkotem): `s01` (*„tot w cor gotretat… wodzi ad dozdo dodo szaks”*), `s02` (*„Sefen Feef… Ochmien Feef z peronu For”*), `s03` (*„von 5 to stycznia”*), `s04` (*„otworć now, nonieczne złoty… Cn.”*), `s05` (*„do Corsonfinvietont.pln”*), `s06` (*„ond nowne fin dziad euro”*), `s11` (*„wersji Dohon on Note”*), `s13` (*„Foro Finchot MB”*), `s14` (*„otoastem… ogoc. On utch dwoczad”*), `s20` (*„trecie siew ten… nodeplikach… onwocioachtę”*), `s27` (*„on siak z kHz… podwotaw mymses”*), `s30` (*„Trech Maja od wodu Forchefif”*), `d03` (*„ondch enie fitw… treć ond om… tros osiąc no dzienta fincia”*).
  - *Wielki plus:* na polskim tekście bez cyfr, pytaniach (3,5% WER!) i słowach angielskich (`s08`, `s10`, `s22`, `k01`–`k14`) brzmi naturalnie i bardzo wyraźnie. (Normalizator liczb w Desku usunąłby tę wadę, ale nie naprawi prędkości bez GPU ani CC BY-NC.)
- **ZONOS3-Mini (głos wbudowany `Wolfgang`):**
  - *Ucięcia / zły akcent na bardzo krótkich hasłach (1–2 słowa):* `k02` (`Gotowe.` → ucięte *„Goto”*, TinyASR: pusto), `k04` (`Sprawdzam logi.` → *„Sprób zamlugi”*), `k08` (`Chwileczkę.` → 0,60 s *„Kwalek” / „Quilon”*), `k09` (`Przerwane.` → *„Przeźniewanie”*, TinyASR: pusto), `k12` (`Testy przeszły.` → *„Testi prężę schwy”*).
  - *Mieszanka polsko-angielska:* `k15` (`Scalam branch.` → *„Skull and branch”*), `s09` (`Claude sprawdził…` → *„Kłóż spróżu… kódex skaliju branż”*), `s10` (`Otwórz nowy branch…` → *„Otwos novi branch… i psigotwi”*), `s13` (`pamięci RAM` → *„pamięci AMA”*).
  - *Wielki plus:* **zero wpadek na datach, godzinach, kwotach i skrótach** (`28.12.2026` → „28 grudnia 2026 roku”, `tzn.` → „to znaczy”, `np.` → „na przykład”, `ul.`, `godz.`, `16 kHz`, `20 ms` — wszystko wzorowo dzięki `zyphra-textnorm`).
- **Piper PL (`gosia`):**
  - *Słabsza artykulacja krótkich słów:* `k01` (`Klikam Zapisz.` → Whisper *„Po i kam zapisz”*), `k09` (`Przerwane.` → *„Czerwane / Czerwone”*), `k10` (`Włączam podgląd.` → *„Włączam pod błąd”*).
  - *Angielskie terminy techniczne:* `s08` (`JSON`, `API` → *„i son… apaj”*), `s09` (`Claude`, `branch` → *„Klaudę… brany”*), `s10` (`branch`, `worktree` → *„brany w WorkT”*), `s11` (`Codex` → *„Sodex”*), `s12` (`TypeScripcie` → *„typestficie”*), `k15` (`Scalam branch.` → *„Calam branych”*), `s14` (`godz.` → *„Ogowc”*). Liczby, daty i kwoty czyta poprawnie (dzięki `espeak-ng`).
- **MOSS-TTS-Nano-100M (odpadł):** 38 z 60 zdań z poważnymi błędami — halucynacje, zapętlenia (`k05` 6,56 s, `k08` 6,64 s „To. To. To…”, `s06` 10× „pfff”, `d03` 54× „20”), przechodzenie na angielski (`k09` → *„Freeze or whine?”*, `d11` `O godz.` → *„Oh God!”*).
- **Chatterbox Multilingual ONNX (odpadł):** błąd krytyczny `ONNXRuntimeError: Gather idx=2360..2370 out of bounds [-2352, 2351]` na wszystkich 11 polskich znakach diakrytycznych.

---

## 5. Działanie na Windowsie i Linuksie bez karty graficznej

| Silnik | Biblioteka uruchomieniowa | x86_64 (Win/Lin) | arm64 (Win/Lin/Mac) | Co trzeba dołączyć do paczki Deska | Uwagi wdrożeniowe |
|---|---|---|---|---|---|
| **Supertonic 3** | **ONNX Runtime** (`ort` w Ruście lub `onnxruntime.dll` / `libonnxruntime.so`) | **Tak** (Colab Xeon: RTF 0,25–0,37) | **Tak** (gotowe paczki ORT na Win/Lin/Mac arm64) | Biblioteka ONNX Runtime (Desk już używa ORT przez `sherpa-onnx`, można współdzielić lub spakować mały pomocnik Rust `ort` ~20 MB) + model pobierany u użytkownika (**383 MB**). | **Najprostsze wdrożenie.** Oficjalny kod w Ruście (`supertone-oss-archive/supertonic/rust`), zero `espeak-ng`, zero GPL, zero Pythona. Wymaga dopisania ~150 linii polskiego normalizatora tekstu w Ruście. |
| **ZONOS3-Mini** | **ggml (C++) + `zyphra-textnorm` (Rust staticlib)** | **Tak** (Colab EPYC: RTF 0,49–0,91) | **Tak** (macOS arm64 zmierzone; Lin/Win arm64 wspierane) | Osobny pomocnik `zonos3-server` (~26 MB na 6 kombinacji OS×arch, budowany w CI) + model pobierany u użytkownika (**1,12 GB**). | Działa bez Pythona i bez GPU. Wymaga utrzymania cross-platformowego buildu CMake+C+++Rust w CI i ~1,6–2,0 GB RAM u użytkownika. |
| **Reverb-TTS** | **`llama.cpp` + `mtmd` (C++)** | **Kompiluje się, ale za wolny bez GPU** (Colab Xeon: RTF 2,5–5,7) | **Mac Metal: szybki**; Lin/Win arm64 bez GPU: za wolny | Pomocnik `reverb-tts-helper` (po usunięciu 3 wywołań POSIX/macOS w `main.cpp` i odblokowaniu w `reverb-helper.mjs`/`tts.rs`/`tauri.conf.json`) + wagi (**1,00 GB**, **4,2 GB RAM**). | Bez karty graficznej nie nadąża z rozmową (5,7 s na 2 słowa, 10,4 s na zdanie). Na Windowsie/Linuksie miałby sens tylko z GPU (CUDA/Vulkan), nadal z minusem licencji CC BY-NC 4.0 i rozmiaru ~1 GB. |
| **Piper PL** | **ONNX Runtime + `espeak-ng`** | **Tak** (Colab Xeon: RTF 0,04–0,06) | **Tak** | Osobny pomocnik GPL-3.0 (`espeak-ng`) + dane `espeak-ng-data` + model (**64 MB**). | Najlżejszy dla słabych maszyn, ale wymaga odseparowania `espeak-ng` od głównej binarki MIT Deska. |

---

## 6. Próbki do ślepego odsłuchu dla właściciela

Przygotowano pojedynczą, samodzielną stronę HTML bez sieci i bez autoodtwarzania, w której **Reverb startuje na równi z pozostałymi czterema silnikami** pod ukrytymi nazwami **Głos A–E** (po kliknięciu **„Pokaż nazwy”** widać silnik, licencję i minusy, w tym `CC BY-NC 4.0` i `ok. 1 GB` przy Reverbie):
- **Artefakt Deska:** `Ślepy odsłuch głosów lokalnych (8 zdań)` (4,49 MB, dźwięk wbudowany jako `data:audio/mpeg;base64,…`).
- **Kopie na dysku:** `/Volumes/agents/build/glosy-proba/probki.html` (4,49 MB) oraz `/Volumes/agents/build/glosy-proba/probki-hq.html` (7,20 MB, wyższy bitrate MP3).

Zawiera **te same 8 zdań** dla wszystkich 5 silników, po dwa głosy (męski i żeński) tam, gdzie są dostępne, oraz przełącznik **„Czysty dźwięk / Przez telefon (16 kHz ADPCM)”**.

---

## 7. Rekomendacja

### 7.1. Jeden głos lokalny dla macOS, Windowsa i Linuksa

1. **Rekomendacja główna: Supertonic 3 (ONNX Runtime CPU) + prosty polski normalizator tekstu w Desku.**
   - Najlepszy bilans dla Deska na wszystkich trzech systemach bez karty graficznej: tylko **383 MB** do pobrania i ~0,6 GB RAM, 3–8× szybciej niż czas rzeczywisty na CPU, 10 wbudowanych głosów (męskie i żeńskie), najczystsze polskie diakrytyki i najlepsza odporność na szum telefoniczny, brak `espeak-ng`/GPL i najprostsza integracja w Ruście.
   - Do zrobienia przy wdrożeniu: (a) dopisać mały normalizator tekstu dla polskiego (daty `DD.MM.RRRR`, godziny `GG:MM`, kwoty `zł/PLN`, skróty `np., tzn., ok., itd., ul., godz., kHz, ms`), (b) przypiąć commit `supertone-oss-archive/supertonic-3` i sumy SHA-256, (c) pokazać użytkownikowi licencję OpenRAIL-M i klauzule z Załącznika A przed pobraniem.
2. **Jeśli właściciel po odsłuchu woli `Głos E` lub chce 100% czyste Apache-2.0/MIT bez warunków OpenRAIL-M:** wybrać **ZONOS3-Mini (GGUF `backbone-ptq + zac-keep2`)** jako osobny pomocnik `zonos3-tts-helper`. Ma świetną obsługę liczb/dat/skrótów z pudełka i prawdziwy streaming, kosztem większego rozmiaru (1,12 GB, ~1,8 GB RAM) i drobnego akcentu na pojedynczych słowach.
3. **Co z Reverb-TTS?** Skoro właściciel lubi jego brzmienie, **nie warto przenosić go na Windows/Linux CPU**, bo bez karty graficznej nie nadąży z rozmową (5,7 s na 2 słowa, 10,4 s na zdanie, 4,2 GB RAM), a do tego ma **CC BY-NC 4.0** (zakaz w firmie) i **~1 GB** wagi. Na Macu Apple Silicon do użytku prywatnego właściciel może go tymczasowo zachować jako opcję ręczną (po dodaniu tego samego polskiego normalizatora liczb), ale **jednym domyślnym głosem na wszystkie trzy systemy** powinien być Supertonic 3 albo ZONOS3-Mini.
4. **Piper PL (`gosia` / `darkman`)** zachować wyłącznie jako opcjonalny, ultralekki tryb dla słabych komputerów — po przeniesieniu `espeak-ng` do osobnego pomocnika GPL.

### 7.2. Kto ma mówić w poszczególnych trybach Deska

| Sytuacja w Desku | Kto mówi (pierwszy wybór) | Zapas / bez limitu | Zasada szybkości i zachowania |
|---|---|---|---|
| **Rozmowa na żywo** (telefon lub komputer) | **ChatGPT przez Codexa (WebRTC)** — gdy konto gotowe, wolny limit i zgoda właściciela | **Jeden lokalny głos** (Supertonic 3 / ZONOS3-Mini) | Czytanie **zdaniami na bieżąco** (jak dziś w `remote_audio/talk.rs`): pierwsze gotowe zdanie leci natychmiast (~0,3–0,7 s), kolejne liczy się w tle. Automatyczne zejście po wyczerpaniu limitu bez zrywania rozmowy. |
| **Dzwonienie (dzwonią agenci)** | **Lokalny głos** na powitanie + **Codex WebRTC** na dalszą rozmowę | **Jeden lokalny głos** przez całą rozmowę | Powitanie i powód dzwonienia („Dzwoni agent z projektu…”) generowane **zanim użytkownik odbierze** — po kliknięciu „Odbierz” słychać głos od razu (0 ms). |
| **Klikanie na żywo** (sterowanie ekranem) | **Cisza** dla oczywistych kroków; **lokalny głos** tylko dla ważnych momentów | Brak sieci (nigdy Codex) | **1.** Przy oczywistych, widocznych czynnościach (zwykłe kliknięcie, przewijanie, pisanie) **cisza** — ekran i pasek statusu wystarczą. **2.** Stałe krótkie potwierdzenia („Gotowe.”, „Zapisane.”, „Czekam na zgodę.”, „Zatrzymane.”, „Błąd.”) **przygotowane wcześniej w pamięci podręcznej (WAV)** → start **0 ms**. **3.** Dynamiczny komunikat lokalnym głosem tylko przy akcji wymagającej uwagi/zgody lub błędzie. |
| **„Mów do Desk”** | **Jeden lokalny głos** (z cache dla stałych krótkich haseł typu „Słucham.”, „Sprawdzam.”) | Ten sam lokalny głos (zawsze offline) | Zero zależności od limitu Codexa i sieci, spójny głos na Macu, Windowsie i Linuksie, czytanie od pierwszego gotowego zdania. |
| **Odczytywanie odpowiedzi** (czat, raporty, podsumowania) | **Jeden lokalny głos** | Ten sam lokalny głos | Dzielenie po zdaniach z przygotowaniem 1 następnego zdania w tle (Supertonic 3) albo streaming (ZONOS3-Mini) + polska normalizacja liczb, dat, kwot i skrótów. |

---

## 8. Jak powtórzyć badanie

Skrypty i zestaw 60 zdań leżą w `docs/badania/glos-deska/`. Modele, nagrania i wyniki tymczasowe są poza repozytorium, w `/Volumes/agents/build/glosy-proba` (`$P`, razem ~3,6 GB modeli).

```bash
SC=docs/badania/glos-deska
P=/Volumes/agents/build/glosy-proba

# 1. Pomiar na Macu (4 wątki, nice 10, po jednym silniku naraz)
for eng in piper-gosia supertonic3 moss-nano zonos3-mini reverb; do
  nice -n 10 "$P/venv/bin/python" -I "$SC/zmierz_silnik.py" "$eng" "$P" "$SC/zdania60.json"
done

# 2. Wersja 16 kHz czysta, telefon (IMA ADPCM z remote_audio.rs) i telefon + szum 10 dB
nice -n 10 "$P/venv/bin/python" -I "$SC/telefon_i_szum.py" "$P" piper-gosia supertonic3 moss-nano zonos3-mini reverb

# 3. Przepisanie przez Whisper Turbo i TinyASR (wymaga sond z /Volumes/agents/build/tinyasr-proba)
bash "$SC/ocen_stt.sh" "$P" piper-gosia supertonic3 moss-nano zonos3-mini reverb

# 4. Zliczenie metryk i lista problematycznych zdań
"$P/venv/bin/python" -I "$SC/policz.py" "$P" "$SC/zdania60.json" --json "$P/wyniki/podsumowanie.json"
"$P/venv/bin/python" -I "$SC/policz.py" "$P" "$SC/zdania60.json" --bledy supertonic3

# 5. Strona HTML do ślepego odsłuchu
"$P/venv/bin/python" -I "$SC/zbuduj_probki.py" "$P" "$SC/zdania60.json" "$P/probki.html"

# 6. Pomiary na Linuksie x86_64 w Google Colab (wyłącznie publiczne dane):
#    colab_linux.py (Piper, Supertonic 3, MOSS, Chatterbox)
#    bench_zonos3_linux.py (ZONOS3-Mini)
#    bench_reverb_linux.py (Reverb-TTS 4 wątki i 8 wątków)
```
