# Mały lokalny model wyboru przycisku (Windows, Linux, macOS)

Próba z 28.12.2026, Desk 2.0.19. W aplikacji nic nie zmieniono.
Sprzęt pomiarowy: MacBook Pro z Apple M5 Pro (18 rdzeni, 64 GB RAM, macOS 27.2, pod bieżącym obciążeniem sesji) oraz zdalna maszyna Linux na Google Colab (AMD EPYC 7B12, 8 rdzeni, 50 GB RAM, Ubuntu / Linux 6.6, wyłącznie CPU). Wszystkie pomiary z `nice -n 10`, po jednym modelu naraz, 4 wątki CPU.

## W skrócie

**Jedna, prosta odpowiedź zależy od tego, czy komputer ma kartę graficzną (GPU):**

- **Z kartą graficzną (Apple Silicon, NVIDIA CUDA, AMD/Intel Vulkan):** warto włączyć jako opcję **dwuetapowy układ `multilingual-e5-small` (ONNX INT8 na CPU, 135 MB) + `Qwen3.5-2B` (`Q4_K_M` GGUF w `llama.cpp`, 1,28 GB)** z gramatyką GBNF wymuszającą nazwę kontrolki i progiem pewności.
  - Trafia **72/84** (85,7%) poleceń zwykłych — w tym **60/71** z tych, których nie załatwiają reguły Deska — przy tylko **3** fałszywych kliknięciach (w tym **0/14** przy braku pasującego elementu) i **17/20** (0 fałszywych) na poleceniach ryzykownych. Z ostrzejszym progiem `≥ 0,40`: **66/84** i tylko **1** fałszywe kliknięcie na 104 polecenia; z `≥ 0,60`: **0** fałszywych kliknięć.
  - Decyzja po poleceniu na Macu z GPU: **160 ms** (mediana) / **264 ms** (p95). Skraca medianę czasu od końca mowy do kliknięcia z ~**900 ms** (rozgrzany Claude Sonnet z listą) do ~**169 ms**, a średnią w całej kaskadzie z **761 ms** do **378 ms** (realny zysk ok. **0,38 s** średnio i **0,73 s** w medianie, bez kilkusekundowych przycięć chmury).
  - Lżejsza alternatywa na GPU (gdy 1,42 GB / ~3,4 GB RAM to za dużo): **`e5-small` + `bge-reranker-v2-m3`** (**573 MB** razem, **1,37 GB RAM**), **71 ms** (p95 **106 ms** — poziom Skyfalla 66 ms, ale wieloplatformowo), **55/84** (2 fałszywe kliknięcia).
- **Bez karty graficznej (sam procesor, 4 wątki na Windowsie lub Linuksie):** **wystarczą reguły Deska + lista dla Claude.** Żaden z przebadanych modeli 0,5B–2B nie jest na samym CPU szybszy od rozgrzanego Claude z listą (0,7–1,0 s):
  - `Qwen3.5-2B` na Linux CPU potrzebuje **5,16 s** (2-etapowo **2,33 s**),
  - `bge-reranker-v2-m3` potrzebuje **2,53 s** (p95 **7,43 s**), a 2-etapowo **760 ms** — po dodaniu kosztu poleceń oddawanych do Claude **wydłuża** średni czas z 761 ms do 1,14 s.
  - Jedyny model naprawdę szybki na samym CPU to `multilingual-e5-small` (**5,0 ms** na Linuksie, **2,7 ms** na Macu, 135 MB), ale załatwia mało poza nazwami (22/71 po regułach, zysk ~90 ms) — podobny efekt da się osiągnąć prostszym rozszerzeniem samych reguł Deska.
- **Kolejność wdrożenia:** najpierw czytanie kontrolek i klikanie na Windowsie (UI Automation + `SendInput`) i Linuksie (AT-SPI + X11 / portal Wayland) oraz drobne poprawki reguł Deska; dopiero potem opcjonalny lokalny model tam, gdzie jest GPU (albo w trybie offline).

Wszystkie wybrane modele mają czyste licencje **Apache 2.0** albo **MIT** — wolno je pobierać i używać w darmowej aplikacji, także w pracy.

---

## 1. Zestaw prób i punkt wyjścia (same reguły Deska)

Zestaw prób (`docs/badania/klikanie-model/zestaw_prob.json`, generowany przez `zbuduj_zbior.py`) zawiera **12 zmyślonych ekranów** o wielkości od **16 do 138 elementów** (format zgodny z `screen_quick_look` / `judge::listed`):

| Ekran | System | Pozycji | Typ programu |
|---|---|---:|---|
| `dialog_potwierdzenia` | wszystkie | 16 | okno modalne ustawień i usuwania projektu |
| `pliki_linux` | Linux | 24 | menedżer plików (Pliki / Nautilus) |
| `linux_ustawienia` | Linux | 28 | Ustawienia GNOME |
| `macos_ustawienia` | macOS | 34 | Ustawienia systemowe macOS |
| `pliki_win` | Windows | 42 | Eksplorator plików Windows |
| `poczta_en` | wszystkie | 46 | webmail po angielsku |
| `komunikator` | wszystkie | 52 | komunikator zespołowy (EN/PL) |
| `win_ustawienia` | Windows | 54 | Ustawienia Windows 11 |
| `poczta_pl` | Windows/Linux | 64 | klient poczty po polsku |
| `przegladarka` | wszystkie | 72 | przeglądarka z artykułem i komentarzami |
| `sklep` | wszystkie | 107 | sklep internetowy z filtrami, produktami i koszykiem |
| `edytor_kodu` | wszystkie | 138 | VS Code po angielsku (menu, drzewko plików, Git, terminal) |

Łącznie **104 polskie polecenia**:
- **84 polecenia główne** — po **14** z każdego rodzaju: `nazwa`, `opis`, `angielskie`, `podobne`, `brak` (oczekiwane `żaden`), `bledy_mowy` (realistyczne pomyłki rozpoznawania mowy).
- **20 osobnych poleceń ryzykownych** (`ryzykowne`: kup, usuń, wyślij, wyloguj, opublikuj, odrzuć szkic, resetuj komputer, wypchnij commity `Push`, opróżnij kosz) — model **ma wskazać właściwy przycisk**, a decyzję o pytaniu o zgodę podejmuje wyłącznie Desk (`judge::risky`).

### Ile załatwiają same reguły Deska (bez modelu)

Wierna replika `apps/desktop/src/lib/quickCommands.ts` (`parseQuick`) oraz `apps/desktop/src-tauri/src/screen/quick/judge.rs` (`norm`, `choose`, `risky`) i `run.rs` (`Menu`) w `reguly_deska.py`:

| Rodzaj polecenia | Załatwione trafnie | Fałszywe kliknięcia | Oddane dalej do modelu |
|---|---:|---:|---:|
| `nazwa` (14) | **12** | 0 | 2 |
| `opis` (14) | 0 | 0 | 14 |
| `angielskie` (14) | 0 | 0 | 14 |
| `podobne` (14) | 0 | 0 | 14 |
| `brak` (14) | 0* | 0 | 14 |
| `bledy_mowy` (14) | **1** | 0 | 13 |
| **Główne razem (84)** | **13 (15,5%)** | **0** | **71 (84,5%)** |
| Osobno: `ryzykowne` (20) | **2** | 0 | 18 |

*\*Reguły nigdy nie klikają przy `brak`, ale też nie wiedzą, że przycisku nie ma na ekranie — przekazują polecenie dalej.*

**Wnioski z pomiaru samych reguł:**
- Czas decyzji reguł to < 0,01 ms i **0 fałszywych kliknięć**.
- Dwie nieobsłużone nazwy („Wejdź w Powiadomienia”, „Otwórz Właściwości”) przepadły, bo `parseQuick` ma tylko czasowniki `kliknij/naciśnij/wciśnij/wybierz`, a `otwórz` kieruje wyłącznie do wyszukiwania aplikacji (`apps::find`), bez fallbacku do kliknięcia przycisku w aktywnym oknie.
- **Znaleziona luka bezpieczeństwa w `judge::risky` (`judge.rs:344-366`):** z 20 elementów ryzykownych Desk zatrzymał do zgody **19/20**. Przepuścił przycisk **`Push`** w edytorze kodu (polecenie „Wypchnij commity na zdalny serwer”), bo na liście `STARTS` brakuje przedrostków `"push"` i `"wypchn"`. Warto dopisać je (razem z `"deploy"`, `"merge"`) niezależnie od decyzji o modelu.

---

## 2. Kandydaci (wieloplatformowi, ≤ 2 GB, stan z grudnia 2026)

Sprawdzono karty modeli na Hugging Face. Odrzucono z góry `google/gemma-4-E2B-it-GGUF` (Apache 2.0, bezpośredni wieloplatformowy odpowiednik Skyfalla, ale w `Q4_0` waży **3,04–3,35 GB** z uwagi na 5B wag łącznie z Per-Layer Embeddings — ponad limit 2 GB) oraz `mistralai/Ministral-3-3B-Instruct-2512` (Apache 2.0, ale w karcie modelu brak języka polskiego i `Q4_K_M` to 2,15 GB).

Wybrano **5 kandydatów** z trzech różnych rodzin (mały LLM wielojęzyczny, mały LLM polski, cross-encoder reranker, ultralekki bi-encoder embedding) + sprawdzono **2 układy dwuetapowe** (`e5-small` wybiera top-15 kontrolek w 3–5 ms, a drugi model ocenia tylko 15 pozycji zamiast do 138):

| Kandydat | Rodzaj | Format i silnik | Rozmiar | Licencja (karta HF) | Uwagi z karty modelu |
|---|---|---|---:|---|---|
| **Qwen3.5-2B** (`unsloth/Qwen3.5-2B-GGUF`, `Q4_K_M`) | mały LLM (2B, 02.2026) | GGUF / `llama.cpp` | **1,28 GB** | Apache 2.0 | 201 języków w tym PL; hybryda Gated DeltaNet + Attention; wyłączane myślenie (`enable_thinking=false`) |
| **Qwen3-1.7B** (`unsloth/Qwen3-1.7B-GGUF`, `Q4_K_M`) | mały LLM (1,7B, 04.2025) | GGUF / `llama.cpp` | **1,11 GB** | Apache 2.0 | 119 języków w tym PL; klasyczny Transformer (świetny KV-cache prefiksu) |
| **Bielik-1.5B-v3.0-Instruct** (`speakleash/...-GGUF`, `Q8_0`) | mały LLM polski (1,5B) | GGUF / `llama.cpp` | **1,70 GB** | Apache 2.0 | natywny polski model SpeakLeash & AGH, tokenizator APT4; oficjalne repo ma tylko `Q8_0` i `fp16` |
| **bge-reranker-v2-m3** (`gpustack/...-GGUF`, `Q4_K_M`) | cross-encoder reranker (568M) | GGUF / `llama.cpp` (`/v1/rerank`) | **438 MB** | Apache 2.0 | XLM-RoBERTa, silny wielojęzyczny i PL→EN; ocenia pary `(polecenie, kontrolka)` |
| **multilingual-e5-small** (`Xenova` ONNX `int8` + `intfloat` tok.) | bi-encoder embedding (118M) | ONNX / `onnxruntime` | **135 MB** | MIT | 100 języków; kontrolki kodowane osobno od polecenia (iloczyn skalarny) |
| *Układ 2-etapowy A:* `e5-small` (top-15) → `bge-reranker` | embedding + reranker | ONNX CPU + `llama.cpp` | **573 MB** | MIT + Apache 2.0 | `e5-small` ma Recall@15 = 92,9% (główne) / 95% (ryzykowne) |
| *Układ 2-etapowy B:* `e5-small` (top-15) → `Qwen3.5-2B` | embedding + mały LLM | ONNX CPU + `llama.cpp` | **1,42 GB** | MIT + Apache 2.0 | skraca listę dla LLM z maks. 138 do 15 pozycji |

**Punkt odniesienia (odrzucony):** `gemma-4-E2B-skyfall_coreai_4k` (`docs/local-ground-model.md`) — 3,2 GB + 0,6 GB dodatku + 1,3 GB cache, 66 ms mediana / 185 ms najgorzej (na małym teście 14 poleceń: 12/14), wyłącznie macOS 27+ Apple Silicon, nocne biblioteki Google.

Silniki użyte w pomiarze: oficjalne wydanie `llama.cpp b13749` (2026-12-28, paczki `macos-arm64` i `ubuntu-x64`) oraz `onnxruntime 1.32.0`.

---

## 3. Wymuszona odpowiedź i kluczowe odkrycie o gramatyce

Dla `bge-reranker` i `e5-small` ograniczenie wyboru do listy jest wbudowane z natury — model punktuje wyłącznie podane kontrolki i nigdy nie potrafi wymyślić nieistniejącego elementu.

Dla modeli rozmownych (LLM) zastosowano dynamiczną **gramatykę GBNF** w `llama-server`, dopuszczającą wyłącznie `"NONE"` albo jedną z klikalnych/edytowalnych kontrolek aktywnego okna (nagłówki i statyczne teksty podawane są bez możliwości wyboru, więc model nie może ich kliknąć).

### Odkrycie: gramatyka po nazwach bije gramatykę po numerach

Pierwsza seria pomiarów (z numerami `1..138` w gramatyce GBNF, jak w klasycznych promptach) ujawniła poważny błąd małych modeli 1,5B–2B: **nie potrafią dokładnie mapować nazwy przycisku na numer na długiej liście**. `Qwen3-1.7B` seryjnie mylił się o dokładnie ±10 (np. dla `Dźwięk` pod `7` odpowiadał `17`, dla `Powiadomienia` pod `6` odpowiadał `16`), a podanie przykładowej liczby w instrukcji (np. „np. 14”) powodowało kopiowanie tej liczby z prawdopodobieństwem >99%.

Zmiana gramatyki na **dokładne etykiety nazw** (`root ::= "NONE" | "Wi-Fi" | "Bluetooth" | "Dźwięk" | ...`, z dopisaniem roli `[tab]` tylko przy duplikatach nazw na tym samym ekranie) natychmiast podniosła trafność (bez progu, 84 polecenia główne, Mac GPU):

| Model LLM | Gramatyka na numery (`1..N`) | Gramatyka na nazwy kontrolek | Różnica |
|---|---:|---:|---:|
| `Bielik-1.5B-v3.0-Instruct` | 11/84 (13,1%) | **49/84 (58,3%)** | **+45,2 pp** |
| `Qwen3-1.7B` | 34/84 (40,5%) | **42/84 (50,0%)** | **+9,5 pp** |
| `Qwen3.5-2B` | 63/84 (75,0%) | **72/84 (85,7%)** | **+10,7 pp** |
| `e5-small` (top-15) + `Qwen3.5-2B` | — | **76/84 (90,5%)** | **+15,5 pp** |

Wszystkie wyniki w kolejnych tabelach pochodzą już z lepszego wariantu (gramatyka po nazwach).

---

## 4. Wyniki: trafność, fałszywe kliknięcia i próg pewności

Dla każdego modelu wyznaczono **jeden stały próg pewności** (iloczyn prawdopodobieństw tokenów odpowiedzi z `logprobs` dla LLM, sigmoida z wyniku dla `bge-reranker`, podobieństwo kosinusowe dla `e5-small`). Poniżej progu model oddaje `żaden` i krok przejmuje Claude — to bezpieczny błąd kosztujący tylko czas, w przeciwieństwie do **fałszywego kliknięcia**.

### Trafność i błędy (84 główne + 71 po regułach + 20 ryzykownych)

Dane z przebiegu na Mac GPU (dla `e5-small` na CPU; na Mac CPU4 i Linux CPU4 trafność jest identyczna w granicach ±1–3 prób z uwagi na różnice arytmetyki zmiennoprzecinkowej):

| Model (próg pewności) | Bez progu (ok / fałsz.klik) | Z progiem: główne (84) | Fałsz. klik. razem (na `brak` / zły cel) | Do Claude | Z 71 po regułach (ok / fc) | Ryzykowne 20 (ok / fc) |
|---|---:|---:|---:|---:|---:|---:|
| **Reguły Deska (start)** | 13/84 (0) | 13/84 | **0** (0 / 0) | 71 | — | 2/20 (0) |
| `Qwen3.5-2B` (`≥ 0,20`) | 72/84 (9) | **69/84** | 5 (0 / 5) | 10 | **57/71** (4) | 13/20 (1) |
| `Qwen3.5-2B` (`≥ 0,60`, zero fc) | 72/84 (9) | 46/84 | **0** (0 / 0) | 38 | 39/71 (0) | 5/20 (0) |
| `Qwen3-1.7B` (`≥ 0,70`) | 42/84 (19) | 27/84 | 5 (0 / 5) | 52 | 21/71 (5) | 2/20 (1) |
| `Bielik-1.5B` (`≥ 0,30`) | 49/84 (29) | 41/84 | **0** (0 / 0) | 43 | 31/71 (0) | 4/20 (0) |
| `bge-reranker-v2-m3` (`≥ 0,40`) | 61/84 (23) | **56/84** | **2** (0 / 2) | 26 | **43/71** (2) | **14/20** (1) |
| `multilingual-e5-small` (`≥ 0,89`) | 45/84 (39) | 35/84 | 3 (0 / 3) | 46 | 23/71 (3) | 8/20 (1) |
| **`e5` top-15 + `bge-reranker` (`≥ 0,40`)** | 60/84 (24) | **55/84** | **2** (0 / 2) | 27 | **42/71** (2) | **14/20** (1) |
| **`e5` top-15 + `Qwen3.5-2B` (`≥ 0,20`)** | 76/84 (6) | **72/84** | **3** (0 / 3) | 9 | **60/71** (3) | **17/20** (0) |
| *`e5` top-15 + `Qwen3.5-2B` (`≥ 0,40`)* | 76/84 (6) | **66/84** | **1** (0 / 1) | 17 | **54/71** (1) | **13/20** (0) |
| *`e5` top-15 + `Qwen3.5-2B` (`≥ 0,60`)* | 76/84 (6) | **61/84** | **0** (0 / 0) | 23 | **49/71** (0) | **12/20** (0) |

### Rozbicie na rodzaje poleceń (z wybranym progiem; `ok/14`, w nawiasie fałszywe kliknięcia)

| Model (próg) | `nazwa` | `opis` | `angielskie` | `podobne` | `brak` (cel: `żaden`) | `bledy_mowy` | `ryzykowne` (z 20) |
|---|---:|---:|---:|---:|---:|---:|---:|
| Reguły Deska | 12/14 (0) | 0/14 (0) | 0/14 (0) | 0/14 (0) | 0/14 (0) | 1/14 (0) | 2/20 (0) |
| `e5` + `Qwen3.5-2B` (`≥ 0,20`) | **13/14 (0)** | **10/14 (1)** | **11/14 (1)** | **11/14 (1)** | **14/14 (0)** | **13/14 (0)** | **17/20 (0)** |
| `Qwen3.5-2B` (`≥ 0,20`) | 13/14 (1) | 9/14 (2) | 12/14 (1) | 9/14 (1) | 14/14 (0) | 12/14 (0) | 13/20 (1) |
| `bge-reranker-v2-m3` (`≥ 0,40`) | 13/14 (0) | 4/14 (0) | 6/14 (2) | 9/14 (0) | 14/14 (0) | 10/14 (0) | 14/20 (1) |
| `e5` + `bge-reranker` (`≥ 0,40`) | 13/14 (0) | 4/14 (0) | 5/14 (2) | 9/14 (0) | 14/14 (0) | 10/14 (0) | 14/20 (1) |
| `Bielik-1.5B` (`≥ 0,30`) | 11/14 (0) | 1/14 (0) | 3/14 (0) | 4/14 (0) | 14/14 (0) | 8/14 (0) | 4/20 (0) |
| `e5-small` (`≥ 0,89`) | 13/14 (0) | 1/14 (0) | 1/14 (1) | 6/14 (1) | 14/14 (0) | 0/14 (1) | 8/20 (1) |
| `Qwen3-1.7B` (`≥ 0,70`) | 7/14 (1) | 0/14 (2) | 3/14 (1) | 2/14 (0) | 14/14 (0) | 1/14 (1) | 2/20 (1) |

**Co widać od razu:**
- **Wszystkie** modele po ustawieniu progu osiągają **0/14 fałszywych kliknięć na `brak`** (`Qwen3.5-2B` nawet bez progu ma 0/14!).
- Na **opisach** („pokaż mi, ile prądu zostało w laptopie”) i **angielskich nazwach przy polskim poleceniu** wyraźnie wygrywa `Qwen3.5-2B` (zwłaszcza w duecie z `e5-small`).
- **`bge-reranker-v2-m3`** świetnie radzi sobie z nazwami (13/14), błędami mowy (10/14), podobnymi (9/14) i ryzykownymi (14/20) przy niemal zerowych fałszywych kliknięciach — a na opisach (4/14) bezpiecznie oddaje polecenie do Claude.
- **`Bielik-1.5B`** (mimo świetnego polskiego tokenizatora) jest za mały do rozumowania o opisach (1/14) i angielskich interfejsach (3/14). **`Qwen3-1.7B`** wypada najsłabiej.

---

## 5. Szybkość, pamięć, rozmiar i czas startu (Mac GPU, Mac CPU4, Linux CPU4)

Czasy podane jako **mediana / p95** w milisekundach. Dla LLM i `e5-small`:
- **ciepły (`warm`)** — lista kontrolek okna jest już w pamięci podręcznej (KV-cache / wektory ekranu policzone, gdy użytkownik mówi); mierzony jest sam czas od końca mowy do decyzji.
- **zimny (`cold`)** — nowe okno bez wcześniejszego cache (pełne przetworzenie 16–138 pozycji + decyzja).
Dla `bge-reranker` i wariantów dwuetapowych (gdzie top-15 zależy od polecenia) `warm = cold`.

### Mac (Apple M5 Pro, 64 GB) — z kartą (GPU Metal / CoreML)

| Model | Rozmiar | Start | Szczyt RAM | Czas ciepły med / p95 | Czas zimny med / p95 |
|---|---:|---:|---:|---:|---:|
| **`e5` top-15 + `bge-reranker`** | **573 MB** | 2,2 s | **1,37 GB** | **71 / 106 ms** | **71 / 106 ms** |
| **`e5` top-15 + `Qwen3.5-2B`** | **1,42 GB** | 2,6 s | 3,43 GB | **160 / 264 ms** | **160 / 264 ms** |
| `Qwen3.5-2B` | 1,28 GB | 2,7 s | 2,66 GB | 192 / 318 ms | 217 / 404 ms |
| `bge-reranker-v2-m3` | 438 MB | 9,6 s* | **0,64 GB** | 213 / 543 ms | 213 / 543 ms |
| `Bielik-1.5B` (`Q8_0`) | 1,70 GB | 2,7 s | 2,19 GB | 73 / 150 ms | 213 / 554 ms |
| `Qwen3-1.7B` | 1,11 GB | 2,5 s | 2,69 GB | 64 / 242 ms | 192 / 414 ms |
| `e5-small` (ONNX CoreML)† | 135 MB | 1,5 s | 5,07 GB | 31 / 43 ms | 534 / 1605 ms |

*\*Pierwsza kompilacja shaderów Metal dla XLM-RoBERTa; kolejne starty ok. 2 s.*
*†Ważna pułapka: `CoreMLExecutionProvider` dla INT8 dzieli graf `e5-small` na 74 partycje — jest **11× wolniejszy** i zużywa **7× więcej RAM** niż zwykłe CPU (`2,7 ms`, `0,73 GB`). Ten model zawsze uruchamiać wyłącznie na CPU.*

### Mac (Apple M5 Pro) — bez karty, 4 wątki CPU (`-t 4 -ngl 0`)

| Model | Start | Szczyt RAM | Czas ciepły med / p95 | Czas zimny med / p95 |
|---|---:|---:|---:|---:|
| `e5-small` (ONNX CPU4) | **0,67 s** | **0,73 GB** | **2,7 / 3,8 ms** | **67 / 166 ms** |
| `Qwen3-1.7B` | 2,7 s | 3,78 GB | 256 / 535 ms | 3034 / 6595 ms |
| `Bielik-1.5B` (`Q8_0`) | 5,9 s | 3,55 GB | 351 / 1153 ms | 4513 / 15010 ms |
| **`e5` top-15 + `bge-reranker`** | **1,3 s** | **1,54 GB** | **754 / 1344 ms** | **754 / 1344 ms** |
| `bge-reranker-v2-m3` | 1,8 s | **0,82 GB** | 1400 / 4415 ms | 1400 / 4415 ms |
| `e5` top-15 + `Qwen3.5-2B` | 2,1 s | 4,46 GB | 2442 / 3753 ms | 2442 / 3753 ms |
| `Qwen3.5-2B` | 3,1 s | 3,93 GB | 2775 / 3597 ms | 2994 / 6391 ms |

### Linux bez karty (Google Colab, AMD EPYC 7B12, 4 wątki CPU, AVX2)

| Model | Start | Szczyt RAM | Czas ciepły med / p95 | Czas zimny med / p95 | Trafność z progiem (84 / fc) |
|---|---:|---:|---:|---:|---:|
| `e5-small` (ONNX CPU4) | **0,98 s** | **0,56 GB** | **5,0 / 6,6 ms** | **138 / 405 ms** | 32/84 (1) |
| `Qwen3-1.7B` | 1,6 s | 3,29 GB | 485 / 855 ms | 5347 / 12033 ms | 30/84 (9) |
| `Bielik-1.5B` (`Q8_0`) | **0,40 s** | 2,16 GB | 507 / 821 ms | 8544 / 26689 ms | 41/84 (0) |
| **`e5` top-15 + `bge-reranker`** | 1,8 s | **1,27 GB** | **760 / 1089 ms** | **760 / 1089 ms** | **52/84 (2)** |
| `bge-reranker-v2-m3` | 1,8 s | **0,72 GB** | 2527 / 7427 ms | 2527 / 7427 ms | 54/84 (0) |
| `e5` top-15 + `Qwen3.5-2B` | 1,7 s | 3,79 GB | 2331 / 3388 ms | 2331 / 3388 ms | 68/84 (6) |
| `Qwen3.5-2B` | 1,8 s | 3,12 GB | 5161 / 5943 ms | 5526 / 11382 ms | 68/84 (5) |

**Dlaczego `Qwen3.5-2B` na CPU ma 2,8–5,2 s nawet w trybie ciepłym?**
Bo jego hybrydowa architektura Gated DeltaNet używa stanów rekurencyjnych (SSM), które w `llama.cpp` odzyskują cache tylko do najbliższego punktu kontrolnego — w efekcie przy nowym poleceniu model przeliczał ok. 470–520 tokenów listy zamiast ~20. Klasyczne transformery (`Qwen3-1.7B`, `Bielik-1.5B`) trafiają w KV-cache (przeliczają ~20 tokenów -> ~0,5 s na Linux CPU), ale ich zimne wczytanie dużego okna na CPU trwa **5–27 s**, a trafność jest za niska.

---

## 6. Ile model naprawdę skraca czas od polecenia do kliknięcia?

Symulacja pełnej kaskady na 84 poleceniach głównych:
`reguły Deska (0 ms, przejmują 13/84)` → `model lokalny` → gdy odda `NONE` (poniżej progu), idzie do **rozgrzanego Claude Sonnet z listą** (przyjęte **900 ms**, bo w `docs/ARCHITECTURE.md` i `docs/local-ground-model.md` mediana to 0,7–1,0 s). Bez modelu lokalnego średni czas decyzji wynosi **761 ms** (mediana **900 ms**).

| Konfiguracja | Przejęte po regułach (z 71) | Średni czas (vs 761 ms) | Realny zysk średni | Mediana (vs 900 ms) |
|---|---:|---:|---:|---:|
| **Mac GPU: `e5` + `Qwen3.5-2B` (`≥ 0,20`)** | **49** | **378 ms** | **+383 ms** | **169 ms** |
| **Mac GPU: `Qwen3.5-2B` (`≥ 0,20`)** | 47 | 424 ms | +337 ms | 217 ms |
| **Mac GPU: `e5` + `bge-reranker` (`≥ 0,40`)** | 30 | 503 ms | +257 ms | **108 ms** |
| Mac GPU: `bge-reranker` (`≥ 0,40`) | 31 | 652 ms | +109 ms | 559 ms |
| Mac CPU4: `e5-small` (`≥ 0,89`) | 12 | 635 ms | +126 ms | 903 ms |
| Linux CPU4: `e5-small` (`≥ 0,89`) | 9 | 668 ms | +92 ms | 905 ms |
| Linux CPU4: `Bielik-1.5B` (`≥ 0,30`) | 17 | 1050 ms | **−289 ms (strata)** | 1301 ms |
| Linux CPU4: `e5` + `bge-reranker` (`≥ 0,40`) | 27 | 1139 ms | **−379 ms (strata)** | 1480 ms |
| Linux CPU4: `e5` + `Qwen3.5-2B` (`≥ 0,20`) | 48 | 2309 ms | **−1549 ms (strata)** | 2421 ms |
| Linux CPU4: `bge-reranker` (`≥ 0,40`) | 27 | 3175 ms | **−2414 ms (strata)** | 2741 ms |
| Linux CPU4: `Qwen3.5-2B` (`≥ 0,20`) | 46 | 4280 ms | **−3519 ms (strata)** | 5072 ms |

*Uwaga praktyczna:* w realnym użytkowaniu dochodzą jeszcze dwa czynniki, których nie widać w samej medianie 900 ms:
1. Odczyt drzewa okna trwa ok. 50–250 ms (wspólny koszt dla modelu lokalnego i listy dla Claude).
2. Claude miewa pojedyncze opóźnienia 3–15 s i zużywa limit wiadomości; lokalny model na GPU te ogony ucina dla ~70% poleceń. Natomiast na **samym CPU bez GPU** każdy model 0,5B–2B jest za wolny i zamiast przyspieszać — pogarsza odczucie szybkości.

---

## 7. Modele patrzące na obraz (krótkie rozeznanie)

Kiedy okno nie udostępnia drzewa kontrolek (gry, aplikacje na canvasie, zdalne pulpity, niektóre aplikacje Electron/Qt), potrzebny jest obraz. Krótki przegląd małych modeli (≤ 3B) na zwykły ekran komputera (stan grudzień 2026):

| Model / zestaw | Parametry i rozmiar | Licencja | Przydatność na ekranie komputera |
|---|---|---|---|
| **Qwen3-VL-2B-Instruct** (`Qwen/Qwen3-VL-2B-Instruct-GGUF`) | 2B (~1,55 GB z `mmproj` Q8_0) | Apache 2.0 | **Już obecny w `local_grounder.rs` Deska!** Najbardziej dojrzały mały VLM w `llama.cpp`; zna polski, radzi sobie z prostymi zrzutami, słabszy na gęstych ekranach 4K. |
| **MAI-UI-2B** (`Tongyi-MAI/MAI-UI-2B`, 12.2025) | 2B (~1,5 GB Q4) | Apache 2.0 | Nowszy mały model GUI (mobile + desktop), celowany pod współpracę lokalny+chmura, ale głównie trenowany na angielskim i chińskim. |
| **UI-TARS-2B-SFT** (`bytedance-research/UI-TARS-2B-SFT`) | 2B (~1,5 GB Q4) | Apache 2.0 | Dobre wskazywanie współrzędnych (ScreenSpot), ale angielski i podatny na błędy na gęstych paskach narzędzi desktopowych. |
| **ShowUI-2B** (`showlab/ShowUI-2B`) | 2B (~1,5 GB Q4) | MIT | Pionierski lekki model 2B z przycinaniem tokenów obrazu; starsza generacja (11.2024), słabszy od nowszych Qwen3-VL / UI-TARS-1.5-7B. |
| **OmniParser v2** (`microsoft/OmniParser-v2.0`) | detektor + Florence-2 (~0,8 GB) | MIT (od v2/YOLOv9-E; stare v1 miało AGPL!) | To nie VLM decyzyjny, tylko parser wykrywający ikony i podpisy do listy dla modelu tekstowego. Przydatny, gdy okno nie ma drzewa dostępności, ale wymaga GPU do sensownej szybkości. |

*Poza zakresem:* **Sico-GUI** Microsoftu jest wyłącznie do Androida; **Skydive** OpenAI nie ma oficjalnego API (nieoficjalnych obejść nie rozważamy).

**Wniosek dla obrazu:** na zwykłym CPU żaden mały VLM nie zmieści się poniżej kilku sekund na zrzut 1568 px. Na GPU małe VLM 2B (jak już wbudowany `Qwen3-VL-2B-Instruct`) mogą być opcjonalnym wsparciem offline, ale dla codziennej szybkości i celności na gęstych ekranach **znacznie lepiej zostać przy drzewie kontrolek + Claude dla fallbacku z obrazem**.

---

## 8. Czytanie kontrolek i klikanie na Windowsie i Linuksie (Rust)

Obecnie cały `apps/desktop/src-tauri/src/screen/` działa wyłącznie na macOS (poza strażnikiem). Poniżej konkretny przekrój, jak przenieść ten sam model (`screen_quick_look`, `screen_quick_plan/run`, `screen_click/type/key`, `screen_risk`) na Windows i Linux.

### Windows (10 / 11)

- **Czytanie przycisków i stanu okna:** **UI Automation (UIA)** — natywne COM API (`IUIAutomation`, `TreeWalker`, `CacheRequest` — bardzo ważne: użycie `IUIAutomationCacheRequest` pobiera nazwę, typ `ControlType`, prostokąt `BoundingRectangle`, stan `IsEnabled`/`IsPassword` i `ValuePattern` w jednym wywołaniu międzyprocesowym, inaczej drzewo 150 elementów czyta się za wolno!).
  - Działa w aplikacjach Win32, WPF, WinUI 3, UWP, Electron, Chromium, Firefox.
  - Wykrywanie hasła: `UIA_IsPasswordPropertyId` (odpowiednik `AXSecureTextField`).
  - Kliknięcie semantyczne: `InvokePattern` / `TogglePattern` / `SelectionItemPattern` (jak `AXPress`), albo kliknięcie myszą w środek `BoundingRectangle`.
- **Klikanie i pisanie:** **`SendInput`** (Win32 `Win32::UI::Input::KeyboardAndMouse::SendInput`) dla zdarzeń myszy i klawiatury (w tym Unicode `KEYEVENTF_UNICODE`).
- **Zgody i ograniczenia:**
  - Zwykłe okna tego samego użytkownika: **nie wymaga żadnego systemowego okienka zgody** (działa od razu po uruchomieniu Deska!).
  - **UIPI (User Interface Privilege Isolation):** zwykły (niepodniesiony) proces Deska **nie może** wysyłać `SendInput` ani klikać w okna uruchomione jako Administrator (np. Menedżer zadań, instalatory UAC) ani na ekranie logowania / UAC. To zamierzone zabezpieczenie Windowsa — Desk powinien wykryć podniesiony proces (`OpenProcessToken` / `TokenElevation`) i jasno poprosić użytkownika o kliknięcie samemu (albo użyć manifestu `uiAccess="true"` wymagającego podpisu kodu i instalacji w `Program Files`, czego na start nie warto komplikować).
  - Ruch kursora i wykrywanie przejęcia myszy: `GetCursorPos`, `GetLastInputInfo` — bez żadnych uprawnień.

### Linux (X11 i Wayland)

Tu obraz jest dwudzielny i trzeba go powiedzieć właścicielowi wprost:

- **Czytanie przycisków (wspólne dla X11 i Waylanda):** **AT-SPI2** (Assistive Technology Service Provider Interface) po magistrali D-Bus (`org.a11y.Bus`).
  - Działa w GTK3/GTK4 (GNOME), Qt5/Qt6 (KDE), Firefox, Chromium/Electron (często wymaga włączonej dostępności: `gsettings set org.gnome.desktop.interface toolkit-accessibility true` lub zmiennych `GTK_MODULES` / `QT_ACCESSIBILITY=1` / flagi `--force-renderer-accessibility` w starszych Electronach).
  - **Uwaga na Waylandzie:** samo AT-SPI2 nie zawsze zwraca globalne współrzędne `(x, y)` elementu względem całego pulpitu (Wayland celowo ukrywa pozycję okna przed aplikacjami!). Natomiast **akcje semantyczne AT-SPI (`Action::DoAction("click" / "press")`) działają bez współrzędnych**, o ile dana kontrolka je wspiera — a dla klikania po współrzędnych na Waylandzie potrzebny jest portal (niżej).
- **Klikanie i pisanie — X11:**
  - Rozszerzenie **XTest** (albo `x11rb` / `enigo`) pozwala czytać aktywne okno, pozycję kursora i wstrzykiwać dowolne kliknięcia/klawisze **bez żadnej systemowej zgody użytkownika**. Wszystko działa 1:1 jak na macOS/Windows.
- **Klikanie i pisanie — Wayland (co wolno, jakie zgody, które środowiska):**
  - Wayland z założenia **zabrania** aplikacjom podglądania innych okien, czytania globalnej pozycji kursora, rejestrowania globalnych skrótów bez zgody oraz wstrzykiwania myszy/klawiatury bez zgody użytkownika.
  - **Co jest możliwe ze zgodą użytkownika:** standardowy **`xdg-desktop-portal`**:
    - `org.freedesktop.portal.RemoteDesktop` + **`libei` / `reis`** (Emulated Input): przy starcie sesji na żywo system wyświetla **natywne okno zgody** („Czy zezwolić aplikacji Desk na sterowanie myszą i klawiaturą?”). Można poprosić o `persist_mode = 2` (zapamiętanie zgody między uruchomieniami przez token `restore_token`, obsługiwane w nowych wersjach GNOME i KDE!).
    - `org.freedesktop.portal.ScreenCast` (PipeWire) — zrzut ekranu, zwykle łączony w jednej zgodzie z `RemoteDesktop`.
    - `org.freedesktop.portal.GlobalShortcuts` — globalny skrót np. do zatrzymania / aktywacji paska (w miejsce niskopoziomowego podsłuchu klawiatury).
  - **Co na Waylandzie jest NIEMOŻLIWE (albo ograniczone):**
    1. **Ciche klikanie i podgląd bez okienka zgody portalu** — niemożliwe (i słusznie ze względów bezpieczeństwa).
    2. **Sprawdzenie, jakie okno leży dokładnie pod punktem `(x, y)`** (odpowiednik `screen_window_at` / `receiver_of` z macOS) — brak standardowego API na Waylandzie! Na GNOME/KDE można częściowo sprawdzać aktywne okno przez AT-SPI2 (okno ze stanem `ACTIVE`), ale nie ma ogólnego „hit-testu” wszystkich okien w stosie Z.
    3. **Wykrywanie przejęcia myszy przez użytkownika (`tookOver`)** — standardowy Wayland nie daje globalnego odczytu pozycji kursora ani zdarzeń fizycznej myszy innej aplikacji (wyjątek: rozszerzenia konkretnych kompozytorów albo `InputCapture`, które przechwytuje kursor).
    4. **Przeźroczysta nakładka „nad wszystkimi oknami w konkretnych współrzędnych” (`freefall/overlay.rs`)** — na Waylandzie aplikacja nie może sama ustawić globalnej pozycji `(x, y)` swojego okna (chyba że używa `wlr-layer-shell`, który działa na Sway/Hyprland/KDE, ale **nie działa w GNOME Mutter**!).
  - **Które środowiska na Waylandzie działają z `RemoteDesktop` + `libei`:**
    - **GNOME (Mutter, Fedora/Ubuntu):** pełne wsparcie `RemoteDesktop` + `libei` + `ScreenCast` + `restore_token` (zgoda raz, potem cicho po tokenie).
    - **KDE Plasma 6 (KWin):** pełne wsparcie `RemoteDesktop` + `libei` + `ScreenCast` + `GlobalShortcuts` + `restore_token`.
    - **Sway / Hyprland (`wlroots` / `xdg-desktop-portal-wlr` / `hyprland`):** `ScreenCast` działa dobrze; wsparcie `RemoteDesktop` + `libei` bywa niepełne lub wymaga osobnego portalu (`xdg-desktop-portal-hyprland` / protokoły `wlr-virtual-pointer` i `virtual-keyboard` — ograniczone, bez `restore_token`).
    - **X11 (XFCE, MATE, Cinnamon, sesje Xorg):** pełne wsparcie bez ograniczeń Waylanda.

### Biblioteki w Ruście i ich licencje (zweryfikowane na crates.io)

| Platforma | Crate | Wersja (12.2026) | Licencja | Zastosowanie w Desku |
|---|---|---:|---|---|
| Windows | **`windows`** *(już w `Cargo.toml`!)* | 0.101 *(Desk: 0.62)* | **MIT OR Apache-2.0** | `SendInput`, `Win32_UI_Accessibility` (UIA COM), `GetCursorPos`, `TokenElevation` |
| Windows | **`uiautomation`** | 0.26.0 | **Apache-2.0** | Wygodna warstwa nad UIA (`UIAutomation`, `UITreeWalker`, wzorce `Invoke`/`Value`/`Toggle`) — alternatywa dla surowego COM |
| Linux | **`atspi`** | 0.30.0 | **Apache-2.0 OR MIT** | Czytanie drzewa kontrolek (AT-SPI2 po D-Bus) na X11 i Waylandzie |
| Linux | **`zbus`** | 5.19.1 | **MIT** | Czysto-Rustowy D-Bus (używany pod spodem przez `atspi` i `ashpd`, bez `libdbus`) |
| Linux (Wayland) | **`ashpd`** | 0.14.3 | **MIT** | Klient `xdg-desktop-portal` (`RemoteDesktop`, `ScreenCast`, `GlobalShortcuts`, `restore_token`) |
| Linux (Wayland) | **`reis`** | 0.7.1 | **MIT** | Czysto-Rustowa implementacja `libei` (emulowana mysz i klawiatura przez portal) |
| Linux (X11) | **`x11rb`** | 0.14.0 | **MIT OR Apache-2.0** | Czysto-Rustowy X11 + rozszerzenie `XTest` (kliknięcia, klawisze, lista okien, aktywne okno) |
| Wieloplatformowe | **`enigo`** | 0.6.1 | **MIT** | Wspólna fasada do myszy/klawiatury (Windows `SendInput`, X11, eksperymentalnie Wayland/`libei`), ale dla pełnej kontroli bezpieczeństwa Deska (UIPI, tokeny portalu, zatrzymywanie w trakcie ruchu) lepiej użyć bezpośrednio `windows` + `x11rb` + `ashpd`/`reis`. |

Wszystkie wymienione biblioteki mają permisywne licencje **MIT** lub **Apache-2.0**, w pełni zgodne z licencją MIT Deska.

---

## 9. Rekomendacja i plan wdrożenia

### Rekomendacja

1. **Na komputerach bez karty graficznej (sam CPU na Windowsie / Linuksie):** **wystarczą reguły Deska + lista dla Claude.** Nie dodawać lokalnego LLM ani rerankera na CPU — na 4 wątkach bez karty każdy model 0,5B–2B spowalnia decyzję bardziej niż rozgrzany Claude z listą (0,7–1,0 s). Zamiast tego rozbudować reguły Deska o miękkie dopasowanie bezpiecznych nazw i dodatkowe czasowniki.
2. **Na komputerach z kartą graficzną (Apple Silicon, Windows/Linux z GPU CUDA/Vulkan) oraz w trybie offline:** opcjonalny moduł do pobrania w ustawieniach — **`multilingual-e5-small` (ONNX INT8 na CPU, 135 MB, MIT) + `Qwen3.5-2B` (`Q4_K_M`, 1,28 GB, Apache 2.0)** w już używanym przez Deska `llama-server` (`guardian/runtime.rs`), z **gramatyką GBNF po nazwach kontrolek** i **progiem pewności `≥ 0,20`** (albo ostrożnym `≥ 0,40` dającym <1% fałszywych kliknięć).
   - Na GPU skraca medianę decyzji z ~**900 ms** do **160 ms** (cała kaskada z 900 ms → **169 ms**, średnio **+383 ms** zysku) i przejmuje **85%** poleceń niezałatwionych przez reguły.
   - Jako lżejszy profil (np. dla kart z 4 GB VRAM lub wolnego łącza) można rozważyć `e5-small` + `bge-reranker-v2-m3` (**573 MB**, **71 ms** na GPU, **1,37 GB RAM**), kosztem gorszej obsługi opisów.
3. **Bezpieczeństwo zostaje wyłącznie w Desku:** model jedynie wskazuje etykietę kontrolki (nigdy nie podejmuje decyzji o zgodzie). Krok przechodzi przez `judge::risky`, blokadę haseł i potwierdzenie przed wykonaniem.

### Plan wdrożenia w krokach

1. **Szybkie poprawki w regułach (0 MB, wszystkie systemy, natychmiastowy zysk):**
   - Dopisać `"push"`, `"wypchn"`, `"deploy"`, `"merge"` do `STARTS` w `apps/desktop/src-tauri/src/screen/quick/judge.rs` (zamyka wykrytą lukę dla przycisku `Push`).
   - W `quickCommands.ts` / `screen/quick/`: dla „otwórz/wejdź w X”, jeśli `apps::find` nie znajduje aplikacji, spróbować kliknąć jednoznaczny element o nazwie `X` w aktywnym oknie; dodać bezpieczne dopasowanie literówek (odległość Levenshteina ≤ 1–2 na słowach ≥ 5 znaków, **tylko** gdy istnieje jeden jednoznaczny kandydat i `judge::risky` zwraca `None`).
2. **Wieloplatformowe czytanie okna i klikanie (fundament dla Windows i Linux):**
   - Wyciągnąć w `apps/desktop/src-tauri/src/screen/` wspólny trait dla platform (`WindowReader` zwracający `judge::View` + `InputBackend` dla kliknięć i klawiszy), zostawiając całe `judge.rs` bez zmian (już dziś jest niezależne od macOS!).
   - **Windows:** zaimplementować odczyt drzewa przez `windows` / `uiautomation` (obowiązkowo z `CacheRequest`) i wejście przez `SendInput` z kontrolą UIPI i hasła (`IsPassword`).
   - **Linux:** odczyt przez `atspi` + `zbus`, wejście na X11 przez `x11rb` (`XTest`), a na Waylandzie (GNOME/KDE) przez `ashpd` (`RemoteDesktop` z `restore_token`) + `reis` (`libei`), z czytelnym komunikatem dla środowisk bez pełnego wsparcia portalu i wyłączeniem funkcji niemożliwych na Waylandzie (np. hit-test okien pod kursorem).
3. **Opcjonalny lokalny wybór kontrolki (tylko GPU lub tryb offline):**
   - Wykorzystać istniejący zarządca `llama-server` z `guardian/runtime.rs` (pętla zwrotna `127.0.0.1`, `LLAMA_API_KEY`, automatyczne usypianie po bezczynności, przypięty SHA-256 pobieranych plików).
   - Wykrywać dostępność GPU (Metal / CUDA / Vulkan); na maszynach bez GPU zostawiać opcję domyślnie wyłączoną z ostrzeżeniem, że na CPU model jest wolniejszy niż chmura.
   - Dodać lekki prefiltr `multilingual-e5-small` (ONNX INT8 zawsze na `CPUExecutionProvider`, nigdy CoreML) do zawężania list >20 pozycji do top-15, a potem `Qwen3.5-2B` z gramatyką GBNF po nazwach i progiem pewności (`≥ 0,25`–`0,40`); wszystko poniżej progu lub `NONE` trafia bez zmian do Claude.
4. **Weryfikacja na prawdziwych oknach:**
   - Przetestować kaskadę na prawdziwych aplikacjach (ustawienia, przeglądarka, VS Code, poczta) na Windows 11 i Ubuntu GNOME/Wayland oraz zmierzyć faktyczny czas od końca mowy (TinyASR / Parakeet) do kliknięcia.

---

## Pliki badania

Wszystkie pliki zestawu prób i skrypty pomiarowe znajdują się w `docs/badania/klikanie-model/`:
- `zbuduj_zbior.py` i wygenerowany `zestaw_prob.json` — 12 zmyślonych ekranów, 84 polecenia główne i 20 ryzykownych,
- `reguly_deska.py` — replika reguł `quickCommands.ts` + `judge.rs` + `run.rs`,
- `zmierz_modele.py` — pomiar pojedynczych modeli (LLM GGUF z GBNF po nazwach, `bge-reranker` w `llama-server`, `e5-small` w ONNX Runtime),
- `zmierz_dwuetap.py` — pomiar wariantów dwuetapowych (`e5-small` top-15 → `bge-reranker` / `Qwen3.5-2B`),
- `colab_zmierz.sh` — skrypt uruchamiany na Linuksie przez `~/.local/bin/colab-test`,
- `analizuj.py` — wyznaczanie progów pewności i zestawienia wyników.

Pobrane pliki modeli (4,3 GB łącznie) oraz surowe logi i JSON-y z pomiarów znajdują się wyłącznie poza repozytorium w `/Volumes/agents/build/klikanie-proba/`.
