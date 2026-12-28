# Jeden lokalny głos dla Deska (macOS, Windows, Linux)

Próba z 28.12.2026, Desk 2.0.19. Pomiary lokalne na MacBooku Pro (Apple M5 Pro, 18 rdzeni, 64 GB RAM, 4 wątki CPU, `nice 10`, po jednym modelu naraz) oraz na Linuksie x86_64 bez karty graficznej w Google Colab (Intel Xeon 2,20 GHz i AMD EPYC 7B12, 4 wątki CPU). W aplikacji nic nie zmieniono.

## W skrócie

- **Jeden głos lokalny dla wszystkich trzech systemów:** rekomendacja główna to **Supertonic 3 (ONNX Runtime)** z prostym polskim normalizatorem tekstu (liczby, daty, godziny, skróty). Jest lekki (383 MB do pobrania, ~0,6 GB RAM), działa bez GPU na Windowsie, Linuksie i Macu 3–8× szybciej niż czas rzeczywisty, ma 10 gotowych głosów (męskie i żeńskie), najlepiej znosi polskie diakrytyki i szum telefoniczny, a integracja w Ruście opiera się wyłącznie na ONNX Runtime (zero `espeak-ng`, zero GPL).
- **Warunek dla Supertonic 3:** wagi są na **BigScience OpenRAIL-M** — wolno używać w darmowej aplikacji MIT i w firmie, ale trzeba pokazać użytkownikowi licencję i warunki użycia z Załącznika A.
- **Alternatywa 100% bez ograniczeń użycia (czyste MIT + Apache-2.0):** **ZONOS3-Mini (GGUF `backbone-ptq + zac-keep2`)**. Jako jedyny z czołówki **strumieniuje dźwięk w trakcie generowania** (pierwszy dźwięk po 0,3–0,4 s na Macu i 0,6–0,8 s na Linuksie bez GPU) i ma wbudowany świetny polski normalizator liczb, dat i skrótów (`zyphra-textnorm`, MIT). Koszt: 1,12 GB pobierania, 1,6–2,0 GB RAM, kompilacja C++/ggml na 3 systemy oraz brak rodzimego polskiego głosu wśród 27 wbudowanych (lekki akcent i słabsze pojedyncze 1–2-słowne hasła).
- **Ostateczny wybór między Supertonic 3 (`Głos A`) a ZONOS3-Mini (`Głos E`) powinien zapaść po ślepym odsłuchu właściciela** na przygotowanej stronie HTML (`Ślepy odsłuch głosów lokalnych (8 zdań)` w artefakcie Deska oraz w `/Volumes/agents/build/glosy-proba/probki.html` i `probki-hq.html`).
- **Kto odpadł w próbach:**
  - **MOSS-TTS-Nano-100M (ONNX):** tragiczny polski (56–70% błędnych słów, halucynacje i zapętlanie) oraz wolniejszy niż czas rzeczywisty na CPU x86_64 (RTF 1,57–1,87).
  - **Chatterbox Multilingual (ONNX Q4):** krytyczny błąd oficjalnego eksportu ONNX — wywala się na 11 polskich literach (`ą, ć, ę, ń, ś, ź, ż`), bo tablica embeddingów ma 2352 pozycje, a polskie znaki mają indeksy 2360–2370; do tego 5,8 s na 2 słowa (RTF 4,5× wolniej niż czas rzeczywisty na M5 Pro).
  - **gradium/phonon-40m-pl:** odpada licencyjnie (**CC BY-NC 4.0**, zakaz w firmie) i jest za bramką rejestracji na Hugging Face (`gated: auto`, bramki nie omijano).
  - **Reverb-TTS (obecny w Desku):** odpada licencyjnie (**CC BY-NC 4.0**), działa tylko na Macu Apple Silicon, zajmuje 4,2 GB RAM i bez normalizacji fatalnie czyta cyfry, daty i godziny (WER 20%).
  - **Piper PL (`gosia` / `darkman`):** błyskawiczny (22 ms Mac / 75 ms Linux, 64 MB), ale brzmi wyraźnie bardziej syntetycznie, kaleczy angielskie terminy techniczne i ciągnie za sobą `espeak-ng` na GPL-3.0+. Warto zostawić go wyłącznie jako opcjonalny, ultralekki zapas (wydzielony do osobnego pomocnika GPL).

---

## 1. Licencje (sprawdzone w źródłach pierwotnych 28.12.2026)

Pytanie: czy wolno w darmowej aplikacji na **MIT**, także używanej **w firmie**, i jakie są ograniczenia? To nie jest porada prawna — zestawienie opiera się wprost na plikach `LICENSE`, kartach modeli na Hugging Face i repozytoriach GitHub.

| Kandydat | Kod (runtime) | Wagi modelu | Gotowe głosy | Wolno w darmowym Desku MIT i w firmie? | Główne ograniczenia i uwagi | Decyzja |
|---|---|---|---|---|---|---|
| **Zyphra/ZONOS3-Mini** ([HF](https://huggingface.co/Zyphra/ZONOS3-Mini), [GH](https://github.com/Zyphra/ZONOS3-Mini)) | **MIT** (`zonos3.cpp`, `ggml`, `zyphra-textnorm`) | **Apache-2.0** | 27 głosów w tym samym repo (**Apache-2.0 / MIT**), brak polskiego | **Tak, bez zastrzeżeń** | Zachować noty MIT/Apache-2.0 w `THIRD_PARTY_NOTICES.md`. Opcjonalny `phonemize` (espeak-ng GPL) nie jest potrzebny. | **Mierzony** |
| **Supertone/supertonic-3** ([HF](https://huggingface.co/Supertone/supertonic-3), [GH archiwum](https://github.com/supertone-oss-archive/supertonic)) | **MIT** (przykłady Rust, C++, JS, Python) | **BigScience OpenRAIL-M** (`LICENSE` na HF) | 10 stylów (`M1–M5`, `F1–F5`) w repo (**OpenRAIL-M**) | **Tak, warunkowo** | Komercyjne i firmowe użycie jest dozwolone (pkt 1.i, 2–3), **ale** pkt 4.a i 5 wymagają przekazania użytkownikowi licencji i egzekwowania Załącznika A (zakaz podszywania się, zakaz porad medycznych i zautomatyzowanych decyzji prawnych, wymóg jasnego oznaczenia głosu maszynowego). Repozytorium zarchiwizowane (`supertone-oss-archive`, przypięty commit `aafc6e32…`). | **Mierzony** |
| **OpenMOSS/MOSS-TTS-Nano-100M** ([HF ONNX](https://huggingface.co/OpenMOSS-Team/MOSS-TTS-Nano-100M-ONNX), [GH](https://github.com/OpenMOSS/MOSS-TTS-Nano)) | **Apache-2.0** (`LICENSE` w root GH) | YAML: **Apache-2.0** (uwaga poniżej) | 18 wbudowanych głosów (CN/EN/JP, brak PL) w manifeście | **Tak, z luką formalną** | W `README.md` na HF zostało stare zdanie *„before root LICENSE is published, treat as not yet licensed”*, a w repo wag na HF brakuje pliku `LICENSE` (jest na GitHubie i w YAML na HF). Wśród głosów jest „Trump” — pominięty. | **Mierzony** |
| **ResembleAI/chatterbox** ([HF](https://huggingface.co/ResembleAI/chatterbox), [ONNX](https://huggingface.co/onnx-community/chatterbox-multilingual-ONNX)) | **MIT** (`chatterbox` i `perth`) | **MIT** | 1 głos (`default_voice.wav`, EN) | **Tak, z uwagą o głosie** | README podaje: *„Prompts are sourced from freely available data on the internet”* — brak jasnego źródła praw do `default_voice.wav`. | **Mierzony (padł na PL)** |
| **Piper PL (`gosia` / `darkman`)** ([HF](https://huggingface.co/rhasspy/piper-voices)) | **MIT / Apache-2.0**, ale **`espeak-ng` to GPL-3.0+** | **MIT** | Zbiór `OHF-Voice/voice-datasets`: **CC0** | **Wagi tak; `espeak-ng` wymaga osobnego procesu** | Jak wykryto w `docs/badania/tinyasr.md`, dzisiejszy Desk statycznie linkuje `espeak-ng` (GPL-3.0+) przez `sherpa-rs`. Dla czystego MIT trzeba wynieść Pipera do osobnego pomocnika GPL lub zastąpić fonemizer. | **Mierzony (odniesienie)** |
| **Reverb-TTS** ([HF GGUF](https://huggingface.co/ggml-org/Reverb-TTS-GGUF)) | **MIT** (`llama.cpp`) | **CC BY-NC 4.0** + Higgs Audio 2 | `pl_male_standard` (**CC BY-NC 4.0**) | **Nie** (zakaz użycia komercyjnego / w firmie) | Dodatkowo w Desku działa tylko na macOS Apple Silicon. | **Tylko odniesienie** |
| **gradium/phonon-40m-pl** ([HF](https://huggingface.co/gradium/phonon-40m-pl)) | MIT/Apache (osobne runtimy) | **CC BY-NC 4.0** | `default-voice.safetensors` (**CC BY-NC 4.0**) | **Nie** (tylko `phonon-31m-en` ma Apache-2.0) | Dodatkowo repozytorium na HF jest za bramką (`gated: auto`, HTTP 401 bez ręcznej akceptacji na koncie) — bramki nie obchodzono, więc brak pomiaru lokalnego. | **Odpadł (nie mierzony)** |

---

## 2. Szybkość, strumieniowanie, pamięć i rozmiar

### 2.1. MacBook Pro (Apple M5 Pro, 4 wątki CPU, `nice 10`, po jednym modelu naraz)

Czasy od gotowego tekstu do **pierwszego dźwięku (TTFA)** i do **końca wypowiedzi** w milisekundach: **mediana / 95. percentyl**. Pomiar na 60 polskich zdaniach (15 krótkich 1–4 słowa, 30 średnich, 15 długich) po 1 zdaniu rozgrzewki. Reverb działa przez wbudowany pomocnik Deska (Metal + CPU); wszystkie pozostałe wyłącznie na CPU (4 wątki).

| Silnik | Strumień? | Pobieranie | Start | RAM start / szczyt | Krótkie (1–4 sł.): TTFA / koniec | Średnie: TTFA / koniec | Długie: TTFA / koniec | RTF (śr./dł.) | CPU s / 1 s audio |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Piper PL (`gosia`)** | Nie | **64 MB** | **0,26 s** | **226 / 526 MB** | **22 / 27** ms | **98 / 142** ms | **129 / 223** → **218 / 240** ms | **0,02** | **0,08** |
| **Supertonic 3 (ONNX)** | Nie (po zdaniach) | **383 MB** | **0,53 s** | **497 / 626 MB** | **245 / 267** ms | **717 / 849** ms | **1519 / 1703** ms\* | **0,12** | **0,46** |
| **ZONOS3-Mini (GGUF)** | **Tak** | 1,12 GB | 1,52 s | 1728 / 1963 MB | **312 / 1383** → **578 / 2178** ms | **396 / 915** → **1791 / 3071** ms | **267 / 513** → **1639 / 2427** ms | 0,28 / 0,13 | 0,97 / 0,52 |
| **MOSS-TTS-Nano (ONNX)** | **Tak** | 728 MB | 2,93 s | 1269 / 1562 MB | **66 / 83** → 811 / 2587 ms | **108 / 173** → 2512 / 5668 ms | **113 / 164** → 4698 / 7216 ms | 0,51 / 0,34 | 2,52 / 2,21 |
| **Chatterbox Q4 (ONNX)** | Nie | 1,55 GB | 9,93 s | — | **5809 ms** (1 próba „Klikam Zapisz.”) | *crash na PL* | *crash na PL* | ~4,5 | — |
| *Reverb-TTS (odniesienie, Metal)* | Nie (po zdaniach) | 1,00 GB | 1,11 s | 4196 / 4247 MB | **194 / 205** ms | **474 / 852** → **516 / 931** ms | **468 / 769** → **893 / 1233** ms | 0,13 / 0,09 | 0,03 (GPU) |

*\* Uwaga do długich zdań w Supertonic 3: skrypt testowy wysłał oba zdania z długiego wpisu naraz (bo mieściły się w limicie 300 znaków `chunk_text`). Przy dzieleniu na pojedyncze zdania jak w Desku (`remote_audio/talk.rs` i `reverb_session.rs`), czas do pierwszego dźwięku długiej odpowiedzi spada do czasu 1. zdania — ok. **0,5–0,7 s**.*
*Uwaga do obciążenia: podczas serii ZONOS3-Mini i Reverb obciążenie systemu od innych sesji na Macu wzrosło do ~22–25 (na 18 rdzeni), co podbiło p95 TTFA krótkich zdań ZONOS3-Mini (w spokojnym teście dymnym krótkie zdanie miało TTFA 244 ms i koniec 391 ms).*

### 2.2. Linux x86_64 bez karty graficznej (Google Colab, 4 wątki CPU)

Pomiar wykonany zdalnie przez `~/.local/bin/colab-test` na publicznych danych (`zdania60.json`, 18 zdań: po 6 krótkich, średnich i długich). Piper, Supertonic 3 i MOSS na **Intel Xeon @ 2,20 GHz**; ZONOS3-Mini skompilowany z GCC 13 + OpenMP na **AMD EPYC 7B12** (oba wyłącznie CPU, 4 wątki).

| Silnik | CPU (Linux x86_64) | Start | RAM szczyt | Krótkie: TTFA / koniec | Średnie: TTFA / koniec | Długie: TTFA / koniec | RTF (kr./śr./dł.) | CPU s / 1 s audio |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| **Piper PL (`gosia`)** | Intel Xeon 2,2 GHz | 1,28 s | 540 MB | **75 / 84** ms | **295 / 333** ms | **690 / 831** ms | **0,05 / 0,04 / 0,06** | 0,19 |
| **Supertonic 3 (ONNX)** | Intel Xeon 2,2 GHz | **1,10 s** | **651 MB** | **589 / 689** ms | **1742 / 2089** ms | **3831 / 4096** ms\* | **0,37 / 0,25 / 0,27** | 1,06–1,84 |
| **ZONOS3-Mini (GGUF)** | AMD EPYC 7B12 | 1,30 s | 1607 MB | **598 / 608** → 1292 / 1490 ms | **729 / 896** → 4490 / 5139 ms | **781 / 858** → 6228 / 8417 ms | **0,91 / 0,52 / 0,49** | 2,36–3,83 |
| **MOSS-TTS-Nano (ONNX)** | Intel Xeon 2,2 GHz | 4,68 s | 1748 MB | **347 / 392** → 5756 / 19665 ms | **307 / 379** → 11959 / 15687 ms | **350 / 476** → 27835 / 32446 ms | **1,87 / 1,57 / 1,58** (wolniej niż live!) | 11,6–12,9 |
| **Chatterbox Q4 (ONNX)** | Intel Xeon 2,2 GHz | — | — | *crash na `ę` (`idx=2360` poza `[0, 2351]`)* | — | — | — | — |

Wniosek z Linuksa: **MOSS-TTS-Nano odpada na CPU x86_64** — mimo strumieniowania nie nadąża generować dźwięku na bieżąco (RTF > 1,5) i zacinałby odtwarzanie. **Supertonic 3** i **ZONOS3-Mini** (oraz **Piper**) działają płynnie szybciej niż czas rzeczywisty nawet na serwerowym CPU bez GPU.

---

## 3. Zrozumiałość po polsku (czysto, przez telefon i w szumie)

Wszystkie 60 zdań (liczby, godziny, daty, kwoty, skróty, nazwy własne, `commit`, `branch`, `Claude`, `Codex`, polskie diakrytyki `ą ę ł ż ź ć ń ó ś`, pytania i krótkie komunikaty klikania) wygenerowano każdym silnikiem i przepisano **dwoma** silnikami rozpoznawania mowy (jak w `docs/badania/tinyasr.md`):
- **Whisper Large v3 Turbo INT8** (pliki z Deska),
- **TinyASR `pl-cs-sk`** z listą słów technicznych Deska.

Następnie te same 60 nagrań przepuszczono przez:
1. **Przez telefon:** resampling do 16 kHz mono + dokładny kodek **20 ms IMA ADPCM** z `apps/desktop/src-tauri/src/remote_audio.rs` (320 próbek/ramkę, ciągły `step_index`),
2. **Telefon + szum:** wersja ADPCM + szum różowy 10 dB poniżej poziomu mowy.

### 3.1. Błędne słowa WER % [95% przedział ufności] (mniej = lepiej)

| Silnik | Czysto — Whisper | Czysto — TinyASR | Telefon (16 kHz ADPCM) — Whisper | Telefon — TinyASR | Telefon + szum 10 dB — Whisper | Telefon + szum — TinyASR |
|---|---|---|---|---|---|---|
| **Piper PL (`gosia`)** | **11,0%** [8,2–14,4] (CER 3,7%, ok 20/60) | 11,6% [8,7–14,8] (ok 28/60) | **11,4%** [8,6–14,6] | 12,3% [9,1–15,7] | **13,0%** [10,3–16,4] | 15,5% [11,8–19,5] |
| **ZONOS3-Mini** | **11,8%** [8,7–15,8] (CER 5,5%, ok 19/60) | **10,5%** [7,5–14,0] (ok 23/60, 2 puste) | **11,6%** [8,6–15,4] | **10,2%** [7,4–13,4] (1 puste) | 15,2% [11,1–20,5] | 13,3% [9,5–18,1] (4 puste) |
| **Supertonic 3** | **12,7%** [9,3–16,5] (CER 6,7%, **ok 27/60**) | **11,2%** [8,0–14,7] (**ok 29/60**, 0 pustych) | 13,2% [9,8–17,4] | **11,3%** [7,8–15,1] (**ok 30/60**) | 16,6% [11,8–23,4] | **12,1%** [9,0–15,3] (**ok 27/60**) |
| *Reverb-TTS (odniesienie)* | 20,3% [15,0–25,9] (CER 14,3%, ok 24/60) | 20,0% [14,7–25,4] (ok 28/60) | 20,9% [15,6–26,5] | 19,5% [14,5–25,0] | 20,8% [15,4–26,5] | 19,7% [14,4–25,1] |
| **MOSS-TTS-Nano** | 55,8% [43,3–72,0] (ok 0/60) | 64,0% [52,4–75,3] (28 pustych) | 59,0% [44,2–77,7] | 66,4% [55,4–77,2] (30 pustych) | 69,5% [53,5–90,0] | 69,3% [58,2–79,6] (34 puste) |

*Ważna uwaga metodologiczna:* w krótkich 1–2-słownych nagraniach (~0,8–1,8 s) Whisper z `tail_paddings=1000` potrafi dopisać echo (np. „Gotowe. Gotowe.”), mimo że sam plik WAV zawiera dokładnie jedno wypowiedzenie (sprawdzone po obwiedni energii audio i potwierdzone przez TinyASR). Dlatego wynik Supertonic 3 na Whisperze (12,7%) jest sztucznie zawyżony o ok. 2 punkty procentowe na krótkich komendach — w TinyASR Supertonic 3 ma **0 pustych wyników** i **najwięcej idealnych zdań** (29/60 czysto, 30/60 przez telefon).

### 3.2. Rozbicie błędów według kategorii (Whisper, czyste)

| Kategoria | Piper PL | Supertonic 3 | ZONOS3-Mini | MOSS-Nano | Reverb-TTS |
|---|---:|---:|---:|---:|---:|
| Diakrytyki (`ą ę ł ż ź ć ń`) | 7,8% | **4,8%** | 6,6% | 28,1% | 7,8% |
| Nazwy własne | 6,6% | **5,0%** | 7,4% | 35,5% | 11,6% |
| Pytania | 7,0% | 9,6% | 7,0% | 33,9% | **3,5%** |
| Liczby | **9,7%** | 13,2% | 13,1% | 52,8% | 31,6% |
| Godziny (`14:30`, `7:05`) | **5,0%** | 14,0% | 10,0% | 106,0% | 43,0% |
| Daty (`28.12.2026`, `3 maja`) | **5,0%** | 13,0% | **7,0%** | 106,0% | 45,0% |
| Kwoty (`149,99 zł`, `2450 PLN`) | **5,7%** | 16,5% | **8,6%** | 102,9% | 37,9% |
| Skróty (`np.`, `tzn.`, `ok.`, `itd.`, `godz.`) | 13,3% | 13,8% | **9,0%** | 46,6% | 22,3% |
| Terminy techniczne (`commit`, `branch`, `Claude`, `Codex`) | 14,3% | 17,9% | 18,3% | 38,8% | **13,8%** |

Przejście przez kodek telefoniczny **16 kHz IMA ADPCM** praktycznie nie pogarsza zrozumiałości żadnego z trzech najlepszych silników (różnica 0,1–0,7 pp). Dopiero dodanie silnego szumu (10 dB) różnicuje głosy: w TinyASR najlepiej trzyma się **Supertonic 3** (12,1%), przed ZONOS3-Mini (13,3%) i Piperem (15,5%).

### 3.3. Zdania, które brzmią źle (ucięcia, powtórzenia, akcent, czytanie liter)

Poniżej konkretne wpadki wyłapane wspólnie przez Whisper, TinyASR i kontrolę czasu trwania nagrania:

- **Supertonic 3:**
  - *Czytanie liter i nierozwinięte skróty / daty:* brak polskiej normalizacji powoduje błędy na:
    - `s01`: `28.12.2026` → przeczytane jako zlepek cyfr (*„22.00 w 26.00”* / *„226”*),
    - `s04`: `149,99 zł`, `tzn.` → *„149992… Tecennane”*,
    - `s07`: `np.`, `ok.`, `itd.` → czytane literami jako *„NMPT… OKY… i DD”*,
    - `s14`: `ul.`, `godz.` → *„ul… o GODS”*,
    - `s27`: `16 kHz`, `20 ms` → *„16KHAS… 20 mys”*,
    - `s30`: `22:45` → *„22 zbi 5”*,
    - `d03`: `31.12.2026`, `3890,50 zł` → *„30.12.26… 3.80.90.50 zł”*.
  - *Słowa angielskie w polskim zdaniu:* `k15` (`Scalam branch.` → *„Skalem branż”*), `s09` (`Claude`, `commit`, `branch` → *„Cloud… Komet… branż”*, choć TinyASR rozpoznał `Claude` i `commit` poprawnie), `s10` (`worktree` → *„Work3”*).
  - *Brak ucięć i brak zapętleń:* 0 uciętych nagrań, 0 realnych powtórzeń (echo w Whisperze na `k02, k06, k10, k13, s12` nie istnieje w pliku WAV).
- **ZONOS3-Mini (głos wbudowany `Wolfgang`):**
  - *Ucięcia / zły akcent na bardzo krótkich hasłach (1–2 słowa):*
    - `k02`: `Gotowe.` → ucięte *„Goto”* (TinyASR: pusto),
    - `k04`: `Sprawdzam logi.` → zniekształcone *„Sprób zamlugi”*,
    - `k08`: `Chwileczkę.` → krótkie 0,60 s *„Kwalek” / „Quilon”*,
    - `k09`: `Przerwane.` → zniekształcone *„Przeźniewanie”* (TinyASR: pusto),
    - `k12`: `Testy przeszły.` → obcy akcent *„Testi prężę schwy”*.
  - *Mieszanka polsko-angielska:* `k15` (`Scalam branch.` → *„Skull and branch”*), `s09` (`Claude sprawdził…` → *„Kłóż spróżu… kódex skaliju branż”*), `s10` (`Otwórz nowy branch…` → *„Otwos novi branch… i psigotwi”*), `s13` (`pamięci RAM` → *„pamięci AMA”*).
  - *Wielki plus:* **zero wpadek na datach, godzinach, kwotach i skrótach** (`28.12.2026` → „28 grudnia 2026 roku”, `tzn.` → „to znaczy”, `np.` → „na przykład”, `ul.`, `godz.`, `16 kHz`, `20 ms` — wszystko wzorowo dzięki `zyphra-textnorm`).
- **Piper PL (`gosia`):**
  - *Słabsza artykulacja krótkich słów (połykanie początku wyrazu):* `k01` (`Klikam Zapisz.` → Whisper *„Po i kam zapisz”*), `k09` (`Przerwane.` → *„Czerwane / Czerwone”*), `k10` (`Włączam podgląd.` → *„Włączam pod błąd”*).
  - *Angielskie terminy techniczne czytane po polsku / zniekształcone:* `s08` (`JSON`, `API` → *„i son… apaj”*), `s09` (`Claude`, `branch` → *„Klaudę… brany”*), `s10` (`branch`, `worktree` → *„brany w WorkT”*), `s11` (`Codex` → *„Sodex”*), `s12` (`TypeScripcie` → *„typestficie”*), `k15` (`Scalam branch.` → *„Calam branych”*).
  - *Skróty:* `s14` (`godz.` → *„Ogowc”*). Liczby, daty i kwoty czyta poprawnie (dzięki `espeak-ng`).
- **Reverb-TTS (obecny w Desku — punkt odniesienia):**
  - *Kompletny rozpad na cyfrach, godzinach, datach i kwotach* (czyta je z niezrozumiałym, obcojęzycznym bełkotem, bo nie ma normalizacji): `s01` (*„tot w cor gotretat… wodzi ad dozdo dodo szaks”*), `s02` (*„Sefen Feef… Ochmien Feef z peronu For”*), `s03` (*„von 5 to stycznia”*), `s04` (*„otworć now, nonieczne złoty… Cn.”*), `s05` (*„do Corsonfinvietont.pln”*), `s06` (*„ond nowne fin dziad euro”*), `s11` (*„wersji Dohon on Note”*), `s13` (*„Foro Finchot MB”*), `s14` (*„otoastem… ogoc. On utch dwoczad”*), `s20` (*„trecie siew ten… nodeplikach… onwocioachtę”*), `s27` (*„on siak z kHz… podwotaw mymses”*), `s30` (*„Trech Maja od wodu Forchefif”*), `d03` (*„ondch enie fitw… treć ond om… tros osiąc no dzienta fincia”*).
  - Na czystym polskim tekście bez cyfr i na słowach angielskich (`s08`, `s10`, `s22`) brzmi bardzo dobrze.
- **MOSS-TTS-Nano-100M (odpadł):**
  - 38 z 60 zdań z poważnymi błędami: ciężkie halucynacje, zapętlenia (`k05` 6,56 s, `k08` 6,64 s „To. To. To…”, `s06` 10× „pfff”, `d03` 54× „20”), przechodzenie na angielski (`k09` `Przerwane.` → *„Freeze or whine?”*, `d11` `O godz.` → *„Oh God!”*) i bełkot przy liczbach i skrótach.
- **Chatterbox Multilingual ONNX (odpadł):**
  - Błąd krytyczny `ONNXRuntimeError: Gather idx=2360..2370 out of bounds [-2352, 2351]` na wszystkich 11 polskich znakach diakrytycznych w oficjalnym eksporcie `onnx-community/chatterbox-multilingual-ONNX`.

---

## 4. Działanie na Windowsie i Linuksie bez karty graficznej

| Silnik | Biblioteka uruchomieniowa | x86_64 (Win/Lin) | arm64 (Win/Lin/Mac) | Co trzeba dołączyć do paczki Deska | Uwagi wdrożeniowe |
|---|---|---|---|---|---|
| **Supertonic 3** | **ONNX Runtime** (`ort` w Ruście lub `onnxruntime.dll` / `libonnxruntime.so`) | **Tak** (zmierzone w Colab na Xeon CPU: RTF 0,25–0,37) | **Tak** (gotowe paczki ORT na Windows arm64, Linux aarch64, macOS arm64) | Biblioteka ONNX Runtime (Desk już używa ORT przez `sherpa-onnx`, można współdzielić lub spakować mały pomocnik Rust `ort` ~20 MB) + model pobierany u użytkownika (**383 MB**, 4 pliki `.onnx` + 2 `.json` + wybrane style `M1/F1.json`). | **Najprostsze wdrożenie.** Oficjalny kod w Ruście (`supertone-oss-archive/supertonic/rust`), zero `espeak-ng`, zero Pythona, zero C++. Wymaga dopisania ~150 linii polskiego normalizatora tekstu w Ruście. |
| **ZONOS3-Mini** | **ggml (C++) + `zyphra-textnorm` (Rust staticlib)** | **Tak** (zmierzone w Colab na EPYC CPU: RTF 0,49–0,91) | **Tak** (macOS arm64 zmierzone; Linux/Windows arm64 wspierane przez ggml i Rust) | Osobny pomocnik `zonos3-server` (lub lżejszy wrapper CLI ~26 MB na każdą z 6 kombinacji OS×arch, budowany w CI na wzór `reverb-tts-helper`) + model pobierany u użytkownika (**1,12 GB**: `backbone-ptq.gguf` 663 MB + `zac-keep2.gguf` 452 MB + 2 gotowe głosy `.embedding.npy`). | Działa bez Pythona i bez GPU. Wymaga utrzymania cross-platformowego buildu CMake+C+++Rust w CI (Windows MSVC + Linux GCC + macOS Clang) i ok. 1,6–2,0 GB RAM u użytkownika. |
| **Piper PL** | **ONNX Runtime + `espeak-ng`** | **Tak** (Colab Xeon: RTF 0,04–0,06) | **Tak** | Osobny pomocnik (na GPL-3.0 ze względu na `espeak-ng`) + dane `espeak-ng-data` + model (**64 MB**). | Najlżejszy dla słabych maszyn, ale wymaga odseparowania `espeak-ng` od głównej binarki MIT Deska. |
| **MOSS-TTS-Nano** | ONNX Runtime | Za wolny (RTF > 1,5) | Tak (Mac M5: RTF 0,34–0,51) | — | Odpada (jakość PL + prędkość x86_64). |
| **Chatterbox ONNX** | ONNX Runtime | Crash na PL + za wolny | Crash na PL + RTF ~4,5 | — | Odpada. |

---

## 5. Próbki do ślepego odsłuchu dla właściciela

Przygotowano pojedynczą, samodzielną stronę HTML bez sieci i bez autoodtwarzania:
- **Artefakt Deska:** `Ślepy odsłuch głosów lokalnych (8 zdań)` (4,49 MB, dźwięk wbudowany jako `data:audio/mpeg;base64,…`).
- **Kopie na dysku (gdyby potrzebna była wersja w wyższym bitrate):**
  - `/Volumes/agents/build/glosy-proba/probki.html` (4,49 MB — ta sama co w artefakcie),
  - `/Volumes/agents/build/glosy-proba/probki-hq.html` (7,20 MB — wyższy bitrate MP3).

Zawiera **te same 8 zdań** (kliknięcia, daty i godziny, kwoty i skróty, `commit/branch/Claude/Codex`, polskie diakrytyki i nazwy własne, pytanie, długa odpowiedź agenta) dla 5 silników pod ukrytymi nazwami **Głos A–E**, z przyciskiem **„Pokaż nazwy”**, dwoma głosami (męski i żeński) wszędzie tam, gdzie są dostępne, oraz przełącznikiem **„Czysty dźwięk / Przez telefon (16 kHz ADPCM)”**.

---

## 6. Rekomendacja

### 6.1. Jeden głos lokalny dla macOS, Windowsa i Linuksa

1. **Rekomendacja główna: Supertonic 3 (ONNX Runtime CPU) + prosty polski normalizator tekstu w Desku.**
   - Najlepszy bilans dla Deska: tylko 383 MB do pobrania i ~0,6 GB RAM, 3–8× szybciej niż czas rzeczywisty na CPU bez GPU na wszystkich trzech systemach, 10 wbudowanych głosów (męskie i żeńskie), najczystsze polskie diakrytyki i najlepsza odporność na szum telefoniczny, brak `espeak-ng`/GPL i najprostsza integracja w Ruście.
   - Do zrobienia przy wdrożeniu: (a) dopisać mały normalizator tekstu dla polskiego (daty `DD.MM.RRRR`, godziny `GG:MM`, kwoty `zł/PLN`, skróty `np., tzn., ok., itd., ul., godz., kHz, ms` i wybrane wyrazy jak `Claude`/`branch`), (b) przypiąć commit archiwum `supertone-oss-archive/supertonic-3` i sumy SHA-256, (c) pokazać użytkownikowi licencję OpenRAIL-M i klauzule z Załącznika A przed pobraniem (jak dziś przy Reverbie).
2. **Jeśli właściciel po odsłuchu woli `Głos E` lub chce mieć 100% czyste Apache-2.0/MIT bez żadnych warunków OpenRAIL-M:** wybrać **ZONOS3-Mini (GGUF `backbone-ptq + zac-keep2`)** jako osobny pomocnik `zonos3-tts-helper`. Ma najlepszą obsługę liczb/dat/skrótów z pudełka i prawdziwy streaming, kosztem większego rozmiaru (1,12 GB, ~1,8 GB RAM) i drobnego akcentu na pojedynczych słowach.
3. **Piper PL (`gosia` / `darkman`)** zachować wyłącznie jako opcjonalny, ultralekki tryb dla słabych komputerów — po przeniesieniu `espeak-ng` do osobnego pomocnika GPL.
4. **Reverb-TTS** wycofać z domyślnej ścieżki (CC BY-NC 4.0, 4,2 GB RAM, tylko macOS, błędy na liczbach).

### 6.2. Kto ma mówić w poszczególnych trybach Deska

| Sytuacja w Desku | Kto mówi (pierwszy wybór) | Zapas / bez limitu | Zasada szybkości i zachowania |
|---|---|---|---|
| **Rozmowa na żywo** (telefon lub komputer) | **ChatGPT przez Codexa (WebRTC)** — gdy konto gotowe, wolny limit i zgoda właściciela | **Jeden lokalny głos** (Supertonic 3 / ZONOS3-Mini) | Czytanie **zdaniami na bieżąco** (jak dziś w `remote_audio/talk.rs`): pierwsze gotowe zdanie leci natychmiast (~0,3–0,7 s), kolejne liczy się w tle. Automatyczne zejście po wyczerpaniu limitu bez zrywania rozmowy. |
| **Dzwonienie (dzwonią agenci)** | **Lokalny głos** na powitanie + **Codex WebRTC** na dalszą rozmowę | **Jeden lokalny głos** przez całą rozmowę | Powitanie i powód dzwonienia („Dzwoni agent z projektu…”) generowane **zanim użytkownik odbierze** — po kliknięciu „Odbierz” słychać głos od razu (0 ms). |
| **Klikanie na żywo** (sterowanie ekranem) | **Cisza** dla oczywistych kroków; **lokalny głos** tylko dla ważnych momentów | Brak sieci (nigdy Codex) | **1.** Przy oczywistych, widocznych czynnościach (zwykłe kliknięcie, przewijanie, pisanie) **cisza** — ekran i pasek statusu wystarczą. **2.** Stałe krótkie potwierdzenia („Gotowe.”, „Zapisane.”, „Czekam na zgodę.”, „Zatrzymane.”, „Błąd.”) **przygotowane wcześniej w pamięci podręcznej (WAV)** → start **0 ms**. **3.** Dynamiczny komunikat lokalnym głosem tylko przy akcji wymagającej uwagi/zgody lub błędzie. |
| **„Mów do Desk”** | **Jeden lokalny głos** (z cache dla stałych krótkich haseł typu „Słucham.”, „Sprawdzam.”) | Ten sam lokalny głos (zawsze offline) | Zero zależności od limitu Codexa i sieci, spójny głos na Macu, Windowsie i Linuksie, czytanie od pierwszego gotowego zdania. |
| **Odczytywanie odpowiedzi** (czat, raporty, podsumowania) | **Jeden lokalny głos** | Ten sam lokalny głos | Dzielenie po zdaniach z przygotowaniem 1 następnego zdania w tle (Supertonic 3) albo streaming (ZONOS3-Mini) + polska normalizacja liczb, dat, kwot i skrótów. |

---

## 7. Jak powtórzyć badanie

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

# 6. Pomiar na Linuksie x86_64 w Google Colab (wyłącznie publiczne dane: colab_linux.py + bench_zonos3_linux.py + zdania60.json)
```
