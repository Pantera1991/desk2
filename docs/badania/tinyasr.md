# TinyASR zamiast obecnego rozpoznawania mowy?

Próba z 28.12.2026, Desk 2.0.19, MacBook z Apple M5 Pro i 64 GB pamięci. W aplikacji nic nie zmieniono.

## W skrócie

**Tak, warto go wziąć, ale jako osobny program obok Deska, z zapasem w postaci obecnego silnika i najpierw jako opcję.**

- **Zwykła polszczyzna:** równie dobry jak Whisper i Parakeet, w szumie lepszy od Whispera.
- **Szybkość:** tekst jest po ok. 0,06 s od końca mowy. Parakeet potrzebuje 0,4 s, Whisper 3,3 s (oba na 4 wątkach).
- **Lekkość:** 34 MB do pobrania i ok. 0,2 GB pamięci. Whisper to 1037 MB i do 4,4 GB, Parakeet 672 MB i 2,7 GB.
- **Słaby punkt:** angielskie słowa techniczne w polskim zdaniu („branch”, „worktree”). Bez podpowiedzi rozumie ich mniej niż Whisper, a co dziesiąte krótkie polecenie oddaje jako pusty tekst. Lista słów Deska prawie wyrównuje różnicę.
- **Licencja:** na komputerze do pogodzenia. W aplikację na iPhone'a nie wbudowywać bez zgody autorów.

Słowa techniczne sprawdzono tylko sztucznym głosem. O tym, czy TinyASR ma być domyślny w dyktowaniu, powinna zdecydować próba właściciela jego własnym głosem.

## Co porównano

| Silnik | Postać |
|---|---|
| TinyASR | wersja `39021c5`, model `pl-cs-sk`, skompilowany raz na Macu |
| Whisper Large v3 Turbo INT8 | pliki z folderu Deska, ustawienia z `stt.rs`, biblioteka sherpa-onnx 1.12.9, ta sama co w Desku |
| Parakeet TDT v3 INT8 | jak wyżej |

Oba modele Deska były na dysku, niczego nie pominięto. Wszystkie silniki dostały te same pliki po obróbce dźwięku z Deska (`prepare_stt_audio`), po 4 wątki. **Desk daje Whisperowi do 8 wątków, więc w aplikacji Whisper jest szybszy niż tutaj.** Tej wersji nie mierzono.

Nagrania, 336 plików:

- 50 zdań z FLEURS i 50 z Common Voice 17: prawdziwi ludzie, zbiory publiczne, bez zdań z liczbami zapisanymi cyframi;
- te same 50 z Common Voice z dodanym szumem (10 dB poniżej głosu);
- 28 poleceń do Deska w dwóch **sztucznych** głosach (Zosia z macOS i Gosia z Pipera), każde czysto, z szumem i cicho;
- 12 poleceń z hasłem „Hej Desk” i 6 nagrań samego szumu.

## Dokładność

Błędne słowa w procentach, mniej znaczy lepiej. W nawiasie przedział, w którym wynik mieści się z pewnością 95%.

| Nagrania | TinyASR | Whisper Turbo | Parakeet |
|---|---|---|---|
| FLEURS | **8,5** (6,1–11,3) | 9,1 (6,3–12,3) | 9,0 (6,3–12,3) |
| Common Voice | **6,1** (2,0–12,3) | 10,8 (5,8–16,7) | 7,0 (1,0–15,5) |
| Common Voice z szumem | **12,1** (7,4–17,5) | 21,0 (14,4–28,3) | 17,5 (9,1–28,1) |

Pewna jest tylko jedna z tych różnic: w szumie TinyASR myli się rzadziej niż Whisper (o 4 do 15 punktów). Reszta to remis. Wyniki TinyASR są bliskie podanym przez autorów (7,0 i 6,0).

Na samym szumie TinyASR i Parakeet milczały. Whisper za każdym razem napisał „Dzięki za oglądanie!” albo coś podobnego. Desk ma na to listę zakazanych zdań w `stt.rs`, ale wariant „Dziękuje za oglądanie” (bez „ę”) by ją ominął.

### Polecenia i słowa techniczne (głos sztuczny)

„Zrozumiałe” znaczy: zapis dokładny albo taki, z którego agent odgadnie słowo („komit”, „brancz”).

| | TinyASR | TinyASR z listą słów | Whisper Turbo | Parakeet |
|---|---|---|---|---|
| Czysto: błędne słowa | 38,3% | 34,2% | 33,8% | 36,2% |
| Czysto: terminy zrozumiałe, z 72 | 26 | 34 | **41** | 36 |
| Szum: błędne słowa | 42,9% | 42,1% | 50,0% | 43,3% |
| Szum: terminy zrozumiałe, z 72 | 24 | 26 | 28 | **30** |
| Cicho: błędne słowa | 45,0% | 40,8% | 49,6% | 45,4% |
| Cicho: terminy zrozumiałe, z 72 | 19 | 23 | 26 | **27** |
| Puste wyniki, ze 168 | 17 | 10 | 0 | 0 |
| Polecenia bez obcych słów, bez błędu, z 30 | 26 | 26 | 27 | 18 |

- Żaden silnik nie radzi sobie tu dobrze. Sztuczne głosy wymawiają te słowa nienaturalnie, więc liczą się różnice między silnikami, a nie same procenty.
- Pewna jest przewaga Whispera nad TinyASR bez podpowiedzi w czystych nagraniach (o 8 do 33 punktów).
- Lista słów („commit, branch, worktree…”) to funkcja TinyASR, z której Desk mógłby skorzystać. Zwykłej mowy nie popsuła (FLEURS 8,8%, Common Voice 6,4%). Zawierała słowa z próby w formie podstawowej i 11 innych, więc w życiu zysk może być mniejszy.
- Puste wyniki biorą się z modelu: gdy nie jest pewny, milczy. Tryb na żywo prawie zawsze coś napisze (1 pusty na 168), ale w takich miejscach zwykle źle: „Napraw błąd w TypeScripcie” wyszło jako „Naprawdę”.
- Hasło „Hej Desk” (12 prób): TinyASR usłyszał je 10 razy, Whisper 9 (w tym raz jako „Hey Desk”), Parakeet 10 (w tym 2 razy „Hejdesk”, co Desk przyjmuje). TinyASR raz oddał pusty tekst.

## Szybkość i zużycie

Zdania 2–10 s, 81 nagrań, jeden silnik naraz. Na Macu pracowały w tym czasie inne sesje (obciążenie ok. 8–14 na 18 rdzeni). Czas podany jako mediana / 95. percentyl.

| | TinyASR | Whisper Turbo | Parakeet |
|---|---|---|---|
| Koniec mowy → tekst, całe zdanie naraz | **62 / 97 ms** | 3286 / 5034 ms | 396 / 623 ms |
| Koniec mowy → tekst, gdy słowa pojawiają się na żywo (20 zdań) | **72 / 122 ms** | 3902 / 6167 ms | 607 / 868 ms |
| Pierwsze słowa na ekranie od początku mowy | **0,32 / 1,32 s** | 2,45 / 3,11 s | 0,84 / 1,37 s |
| Procesor na 1 s dźwięku, zdanie naraz | **0,04 s** | 2,39 s | 0,28 s |
| Procesor na 1 s dźwięku, na żywo | **0,25 s** | 5,73 s | 2,04 s |
| Pamięć po starcie | **62 MB** | 4,1 GB | 2,6 GB |
| Pamięć w szczycie | **0,15–0,3 GB** | 4,4 GB | 2,7 GB |
| Start silnika, pliki już w pamięci podręcznej | **0,1–0,2 s** | 2,9–3,6 s | 2,1–2,3 s |
| Do pobrania | **34 MB** | 1037 MB | 672 MB |

- „Koniec mowy” to chwila puszczenia klawisza, 0,2 s po ostatnim dźwięku. W trybie bez klawisza Desk czeka jeszcze 950 ms ciszy (480 ms przy haśle, 650 ms w rozmowie), niezależnie od silnika.
- Pierwsze słowa TinyASR bywają poprawiane w trakcie mówienia. Pierwsze słowo w ostatecznej postaci było po 0,64 s (Parakeet 1,24 s, Whisper 4,6 s).
- Pamięć TinyASR nie rośnie bez końca: po 300 nagraniach pod rząd stoi na 135–150 MB.
- Na żywo Desk co 0,55 s liczy cały początek zdania od nowa. TinyASR liczy strumieniem, stąd różnica w pracy procesora.

## Gdzie zamienić

| Miejsce | Zalecenie |
|---|---|
| „Mów do Desk” i krótkie polecenia | **Zamienić najpierw.** Liczy się tu szybkość, a drobne błędy w zapisie agent zrozumie. |
| Nasłuch „Hej Desk” | **Zamienić razem z nim.** Działa cały czas, więc zysk na pamięci i baterii jest największy. |
| Dyktowanie na Macu | **Opcja, a po próbie właściciela domyślnie.** Z listą słów Deska i powrotem do starego silnika przy pustym wyniku. |
| Rozmowy telefoniczne | **Zamienić ostatnie ogniwo**, czyli lokalny Whisper na komputerze. Codex zostaje pierwszy. Potem warto sprawdzić TinyASR przed rozpoznawaniem w telefonie: według autorów ma 7,0% błędów wobec 11,9% Google i 12,8% Apple, a dźwięk i tak dociera do Deska. |
| Windows i Linux | **Zamienić po pomiarze na takim komputerze.** Na słabszym sprzęcie zysk powinien być największy, ale tu tego nie mierzono. |
| Aplikacja na telefonie | **Nie wbudowywać.** Na iPhonie blokuje to licencja, na Androidzie cała aplikacja przeszłaby na GPL. |
| Długie transkrypcje spotkań | **Zostawić obecny silnik.** Próba obejmowała nagrania do 14 s. |
| Mowa w innych językach | **Zostawić Parakeeta.** Ten model zna polski, czeski i słowacki, inne języki to osobne pliki. |

Whispera i Parakeeta na razie nie usuwać: są zapasem.

## Licencja

To nie jest porada prawna. „Pewne” znaczy: wynika wprost z tekstu licencji albo z objaśnień jej autorów (FSF).

Punkt wyjścia: kod i modele tinyasr mają GPL-3.0 lub nowszą ([README tinyasr](https://github.com/dkaraush/tinyasr#license)). Autorzy proszą tam wprost: kto rozdaje aplikację z tą biblioteką albo modelem, niech udostępni kod swojej aplikacji. Desk ma licencję MIT i **publiczne** repozytorium, więc kod Deska i tak jest dostępny. To usuwa większość kłopotu na komputerze.

| Sposób użycia | Co wolno | Pewne | Dla prawnika |
|---|---|---|---|
| (a) Osobny program obok Deska | Tak. Desk zostaje na MIT, pomocnik jest na GPL-3.0. | GPL pozwala rozdawać obok siebie osobne programy na różnych licencjach („aggregate”, [GPL-3.0, pkt 5](https://www.gnu.org/licenses/gpl-3.0.en.html)). Rury, gniazda i argumenty polecenia to zwykle znak dwóch osobnych programów ([FAQ GPL](https://www.gnu.org/licenses/gpl-faq.en.html#MereAggregation)). Trzeba dać kod pomocnika w dokładnie tej wersji i tekst licencji. | FAQ zastrzega, że bardzo ścisła wymiana złożonych danych może zrobić z dwóch programów jeden, a granicę ustala sąd. Dlatego protokół ma być prosty: dźwięk wchodzi, tekst wychodzi. |
| (b) Wbudowanie w aplikację Android | Tak, ale cała wydana aplikacja jest wtedy na GPL-3.0. | Wspólna przestrzeń adresowa to „prawie na pewno” jeden program ([FAQ GPL](https://www.gnu.org/licenses/gpl-faq.en.html#MereAggregation)). MIT wolno włączyć do GPL. Trzeba udostępnić pełny kod tej wersji. | Czy wszystkie zamknięte biblioteki w aplikacji (np. usługi Google) da się pogodzić z GPL i czy regulamin Google Play nie dokłada ograniczeń. Nie znalazłem stanowiska FSF o Google Play. |
| (c) Wbudowanie w aplikację iPhone w App Store | **Nie bez pisemnej zgody autorów.** | FSF uważa zasady App Store za zakazane przez GPL „dalsze ograniczenia” i mówi, że dotyczy to każdej wersji GPL ([FSF 2010](https://www.fsf.org/news/2010-05-app-store-compliance), [rozwinięcie](https://www.fsf.org/blogs/licensing/more-about-the-app-store-gpl-enforcement)). [Umowa Apple](https://www.apple.com/legal/internet-services/itunes/dev/stdeula/) dalej zabrania przekazywania i rozpowszechniania aplikacji. | Czy sąd podzieliłby zdanie FSF; wyroku nie znalazłem. Da się to obejść zgodą autorów: [Signal](https://signal.org/blog/license-update/) dopisał ją do swojej biblioteki, [KDE Connect](https://invent.kde.org/network/kdeconnect-ios/-/blob/master/License.md) zobowiązał się nie dochodzić naruszeń. tinyasr takiej zgody nie ma. |
| (d) Model pobierany dopiero u użytkownika | Tak na komputerze. Nie naprawia (b) ani (c). | Model nie leży wtedy w paczce ani w repozytorium Deska. Kto tylko używa programu u siebie, nie musi niczego udostępniać ([FAQ GPL](https://www.gnu.org/licenses/gpl-faq.en.html#GPLRequireSourcePostedPublic)). Kod tinyasr wbudowany w aplikację dalej jest na GPL. | Czy wagi modelu w ogóle chroni prawo autorskie i co jest ich „kodem źródłowym”: [sprawa otwarta](https://book.the-turing-way.org/reproducible-research/licensing/licensing-ml). Bezpiecznie przyjąć, że GPL obowiązuje. |

Ważne ograniczenie dla telefonu: najprostsze wyjście to **nie wbudowywać tam tinyasr**. Telefon i tak wysyła dźwięk do Deska, więc może skorzystać z silnika na komputerze.

### Znalezione przy okazji: Desk już dziś zawiera kod GPL

Zainstalowany Desk 2 (2.0.18) ma w pliku `Contents/MacOS/desk` kod `espeak-ng`, na przykład napis „The espeak-ng library has not been initialized”. Przychodzi z funkcją `tts` biblioteki `sherpa-rs` (`apps/desktop/src-tauri/Cargo.toml`, na macOS łączony statycznie), potrzebną głosowi Piper. espeak-ng jest na [GPL-3.0 lub nowszej](https://github.com/espeak-ng/espeak-ng#license-information), a `THIRD_PARTY_NOTICES.md` o nim nie wspomina.

Kod Deska jest publiczny, więc wygląda to na brak do uzupełnienia, a nie na katastrofę. Najmniejsza poprawka to dopisanie espeak-ng i tekstu GPL do informacji o licencjach. Czysta poprawka to przeniesienie Pipera do osobnego programu. Czy gotowy plik Deska trzeba dziś uznać za wydany na GPL, powinien ocenić prawnik.

## Plan wdrożenia

Osobny program `desk-stt-helper`, tak jak dzisiejszy `reverb-tts-helper`. Jeden kod na Maca, Windows i Linux.

1. **Pomocnik w osobnym publicznym repozytorium na GPL-3.0.** Mały program w Ruście: bierze tinyasr w przypiętej wersji (`39021c5`), czyta z wejścia dźwięk 16 kHz, oddaje linie JSON z tekstem. Bez sieci, bez mikrofonu, bez plików poza modelem. Żaden plik GPL nie trafia do repozytorium Deska.
2. **Budowanie i paczka.** Skrypt na wzór `apps/desktop/scripts/reverb-helper.mjs` (przypięta suma SHA-256, pamięć podręczna w `.github/workflows/ci.yml` i `release.yml`), wpis `externalBin` w `apps/desktop/src-tauri/tauri.macos.conf.json` i odpowiedniki dla Windows i Linuksa, licencja w `THIRD_PARTY_NOTICES.md`.
3. **Model do pobrania.** Nowy wpis w `apps/desktop/src-tauri/src/voice/model.rs` obok `WhisperModel`: `pl-cs-sk.tzf.gz` i `silero_vad.onnx.gz` z przypiętej wersji, z sumą SHA-256. Dziś `Part` nie rozpakowuje gzip, trzeba to dodać.
4. **Podłączenie silnika.** W `apps/desktop/src-tauri/src/voice/stt.rs` nowy `ActiveSttKind::Tiny` i `ActiveRecognizer::Tiny`, z tym samym interfejsem `Recognizer`. Dyktowanie, „Mów do Desk”, nasłuch hasła, transkrypcje i rozmowy z telefonu idą przez ten jeden wątek, więc dostaną go bez zmian u siebie. Pomocnik dostaje na starcie listę słów Deska (nazwy agentów, projektów, „commit”, „worktree”). Długie transkrypcje zostają na razie przy starym silniku. Trzy miejsca pytają o zainstalowany model i muszą poznać nowy: `voice/mod.rs:380`, `voice/transcription.rs:1663`, `voice/live.rs:1514`.
5. **Wybór w ustawieniach.** Wpis w `apps/desktop/src/routes/glosModel.ts` i tłumaczeniach. Na początku wyłączony, do włączenia ręcznie.
6. **Próba właściciela w Desk Dev** jego własnym głosem, na jego poleceniach. Dopiero po niej decyzja, czy ma być domyślny.

**Powrót do starego silnika**, w tej kolejności:

- Pomocnik nie wstał, zakończył się albo nie odpowiada przez 2 s: to samo nagranie dostaje Whisper lub Parakeet, a po trzech takich wypadkach nowy silnik jest wyłączony do ponownego uruchomienia Deska. Nagranie jest wciąż w pamięci (`DictJob.samples`), więc nic nie przepada.
- Wynik jest pusty, choć bramka głosu słyszała mowę: to samo nagranie dostaje stary silnik.
- Człowiek wybiera stary silnik w ustawieniach. Whisper i Parakeet zostają na dysku, dopóki sam ich nie usunie.

## Czego ta próba nie mówi

- Jak TinyASR słyszy właściciela, jego mikrofon i jego sposób mówienia „commit” czy „worktree”.
- Jak szybki jest na Windows, Linuksie i telefonie.
- Jak szybki jest Whisper w Desku na 8 wątkach.
- Czy projekt będzie utrzymywany: repozytorium powstało 9.11.2026. Dlatego wersja ma być przypięta, a stary silnik zostaje.

## Jak powtórzyć

Skrypty leżą w `docs/badania/tinyasr/`. Kod tinyasr, modele i nagrania są poza repozytorium, w `/Volumes/agents/build/tinyasr-proba` (`$P`).

- Kod: `git clone https://github.com/dkaraush/tinyasr` do `$P/kod/tinyasr`. Rozpakowane `pl-cs-sk.tzf` i `silero_vad.onnx` do `$P/modele`.
- Nagrania: część `data/pl_pl` zbioru [google/fleurs](https://huggingface.co/datasets/google/fleurs) do `$P/dane/fleurs`, a 60 wierszy od 300. z `test` w [fixie-ai/common_voice_17_0](https://huggingface.co/datasets/fixie-ai/common_voice_17_0) do `$P/dane/cv`.
- Python 3.12 w `$P/venv` z pakietami `numpy scipy soundfile num2words jiwer`.

```bash
bash docs/badania/tinyasr/zbuduj.sh $P
SHERPA_TTS=<sherpa-onnx-offline-tts> $P/venv/bin/python -I docs/badania/tinyasr/przygotuj.py $P
bash docs/badania/tinyasr/zmierz.sh szybkosc $P "$HOME/Library/Application Support/desk/voice"
bash docs/badania/tinyasr/zmierz.sh jakosc $P "$HOME/Library/Application Support/desk/voice"
$P/venv/bin/python -I docs/badania/tinyasr/policz.py $P
$P/venv/bin/python -I docs/badania/tinyasr/policz.py $P --bledy pol   # teksty obok siebie
```

tinyasr przejrzano przed budowaniem: nie ma `build.rs` ani zależności, nie łączy się z siecią i nie uruchamia innych programów.
