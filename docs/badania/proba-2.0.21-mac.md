# Próba na żywo przed wydaniem 2.0.21 (macOS)

## Tura 8: końcowy kod, Desk Dev 2.0.21 z `9a9a2ca8`

29.12.2026, 11:45–11:51. Paczka `65f188ad…`, suma w maszynie i podpis zgodne. „Desk Windows” nadal na `8a83d68f`, nowe parowanie (`YF WR JB`) przez publiczny przekaźnik iroh, 233–259 ms. Agent udawany.

### Ocena: WYDAĆ (Mac oraz praca z Maca na Windowsie)

P-15 i P-16 są naprawione, sąsiednie działania też są w porządku. W tym, co sprawdzano, nie został żaden znany błąd PRZESZKADZA ani blokujący. Otwarte są tylko drobne uwagi z poprzednich tur.

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| P-15, ⌘Z | DZIAŁA | „robie więc ” → ⌘Z → „robie wiec ” → pisanie: „robie wiec to dobrze”, nic nie jest zaznaczone |
| P-15, Cofnij z menu (w Desku „Edit → Undo”) | DZIAŁA | „muszę” → „musze”, dalsze pisanie za słowem; to samo ze słowem „cos” |
| P-15, Ponów | DZIAŁA | Z menu: „mam coś nowego”; ⌘⇧Z: „jest ktoś obok” |
| P-15, cofnięty przecinek | DZIAŁA | „nie idę, bo ” → ⌘Z → pisanie na końcu: „nie idę bo pada”, wysłane raz |
| P-16, zamknięcie Deska na Windowsie | DZIAŁA | Wybrana siódma sesja z 9: po powrocie ta sama, szkic cały, pisanie bez kliknięcia trafia do niej, także gdy lista wracała po kawałku |
| P-16, ubicie procesu | DZIAŁA | Wybrana ostatnia sesja. Przez kilka sekund widać pustą listę, potem Alfę („Wczytuję rozmowę”), a potem sama wraca wybrana sesja; szkic cały, pisanie trafia do niej. Pisania w tych kilku sekundach nie sprawdzano |
| Nowa sesja na Windowsie | DZIAŁA | Od razu wybrana, pisanie bez kliknięcia trafia do jej pola |
| „Zakończ sesję” na wybranej | DZIAŁA | Ekran przeszedł na Alfę, pisanie bez kliknięcia i po kliknięciu działa |
| Dym na Macu | DZIAŁA | Start na dotychczasowych danych, wiadomość, zmiana sesji ze szkicem; skróty treści rozmów bez zmian poza jedną, w której pisano |
| Awarie i zacięcia | BRAK | Na obu maszynach |

**Nie sprawdzono:** Windowsa z końcowym kodem (jest tam `8a83d68f`, więc nazwy sesji po restarcie, P-14, sprawdzono tylko Mac–Mac), sesji zakończonej z samego Windowsa, gdy jest wybrana na Macu, kierunku Windows → Mac, procesora x64, Linuksa, telefonu, prawdziwego konta Claude i innych agentów.

**Stan maszyn:** obie włączone, sterowanie zwolnione, Windowsa nie restartowano. Na Macu działa Desk A (`9a9a2ca8`), Desk B jest zamknięty (`drugi-pub.sh start`), `caffeinate` zatrzymany. Mac i Windows są sparowane. Próbna sesja „Tura ósma” na Windowsie została zakończona. Poprzednia paczka: `/Users/Shared/proba-2021/Desk Dev 8fce2863.app`.

## Tura 7: praca z Maca na Windowsie

29.12.2026, 11:21–11:33. „Desk Mac” (`8fce2863`) klika, „Desk Windows” (Windows 11 na ARM, instalator x64 z `8a83d68f`) pracuje. Dwie osobne maszyny bez wspólnej sieci, połączone wyłącznie przez publiczny przekaźnik iroh: na ekranie „przez przekaźnik”, 239–395 ms, chwilami „Słabe łącze” 0,7–1,7 s. Agent udawany.

### Ocena Mac → Windows: WYDAĆ, z jednym nowym błędem do decyzji (P-16)

Cała droga działa także na słabym łączu. Nie znaleziono błędu blokującego, utraty danych ani dziury w dostępie.

**P-16. Po ponownym uruchomieniu Deska na Windowsie Mac gubi wybraną sesję — PRZESZKADZA.** Wybrana sesja z `t7-galaz` → Desk na Windowsie zamknięty i włączony → A przez chwilę pokazuje „Nie ma tu jeszcze żadnej sesji”, a potem pierwszą sesję z listy (Alfa). 2 z 2 (zamknięcie i ubicie procesu). Szkic w poprzedniej sesji ocalał. Pisanie bez kliknięcia nigdzie nie trafia, więc nie idzie do złej sesji, ale przepada. Prawdopodobna przyczyna: tuż po starcie Windows zgłasza pustą listę sesji, bo je dopiero odtwarza (`PeerSessions.tsx`, `shown`). Mac–Mac tego nie miał, tam sesje trzyma tmux.

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| Parowanie | DZIAŁA | Te same znaki `AG 5P PX` na obu ekranach, połączenie po „Zezwól”, kod od razu zużyty. Odmowy i złego kodu na Windowsie NIE SPRAWDZONO |
| Kopiowanie rozmowy 220 tur przez przekaźnik | DZIAŁA | 220 z 220 pytań i odpowiedzi, dymek w 5 s |
| Nowa sesja na `main` i na osobnej gałęzi | DZIAŁA | Od razu wybrane; agent w `C:\build\proba-2021\sklep` i w `sklep-worktrees\session\_\t7-galaz` |
| Plik z Maca | DZIAŁA | „zażółć gęślą jaźń.bin”, 900 KB, ta sama suma SHA-256, ok. 25 s. Następna wiadomość poczekała na swoją kolej |
| Zgoda | DZIAŁA | „Zezwól” i „Odrzuć” dotarły do agenta; karta pokazuje komputer i folder |
| Zerwanie w trakcie pracy | DZIAŁA | Agent pracuje dalej. Gdy A już wie o braku łącza, tekst zostaje w polu; powrót sam w ok. 5 s, rozmowa aktualna |
| Wiadomość wysłana tuż po zerwaniu | DZIAŁA | 30 s przerwy, „Pójdzie sama i tylko raz”: doszła raz, 4 s po powrocie sieci |
| Zamknięcie Deska na Windowsie i start na ekranie Sesji | DZIAŁA | Zdalny dostęp wrócił sam, A połączył się w kilka sekund; to samo po ubiciu procesu. Po zamknięciu nie został żaden `desk` ani `claude` |
| Odebranie prawa do plików | DZIAŁA | Od razu, powód po polsku |
| „Odłącz” w trakcie pracy agenta | DZIAŁA | Po ok. sekundzie „DESK-WINDOWS odłączył ten komputer”; wiadomość wpisana potem nie doszła, agent pracował dalej. Ponownego parowania po odłączeniu na Windowsie nie robiono |
| Awarie i zacięcia | BRAK na Windowsie | Bez pliku `stalls.jsonl` i bez awarii w dzienniku systemu |

Drobne: przy przesyłaniu pliku na słabym łączu nie widać postępu, wiadomość stoi po prostu bez odpowiedzi. Agent na Windowsie dostaje ścieżkę pliku z przedrostkiem `\\?\C:\…`; node, PowerShell i git bash ją czytają, innych narzędzi nie sprawdzano.

**Nie sprawdzono:** nazw sesji po restarcie Windowsa z nową paczką (tu jest `8a83d68f`, więc P-14 nadal widać: „Claude Code #2”), kierunku Windows → Mac, blokady Deska na Windowsie, zgody na hamulcu, wiadomości czekającej ponad 10 minut, komputera z procesorem x64, prawdziwego konta Claude, innych agentów, Linuksa.

**Stan maszyn:** obie włączone, sterowanie zwolnione, sieć przywrócona. Na Windowsie Desk 2.0.21 działa, doszły dwie sesje i worktree `t7-galaz`; sesji tamtej próby nie zamykano, folderów spoza Deska nie ruszano, Windowsa nie restartowano. Mac nie jest już sparowany z Windowsem, w „Twoje komputery” został nieczynny wpis DESK-WINDOWS.

## Tura 6: końcowa paczka, Desk Dev 2.0.21 z `8fce2863`

29.12.2026, 11:06–11:16, „Desk Mac” z internetem. Suma paczki i podpis zgodne. Dwa Deski jak w Turze 5, agent udawany.

### Ocena Maca: WYDAĆ, z jednym znanym błędem do decyzji (P-15)

P-14, rozszerzenia i połączenie publiczną drogą działają. P-13 jest naprawione: ⌘Z cofa samą poprawkę. Została jednak usterka w tym samym miejscu, P-15. Błędu blokującego ani utraty danych nie znaleziono.

**P-15. Po ⌘Z cofnięte słowo zostaje zaznaczone i dalsze pisanie je kasuje — PRZESZKADZA.** „robie wiec ” → Desk zmienia na „więc” → ⌘Z: jest „robie wiec”, a „wiec” jest zaznaczone → pisanie „to dobrze”: w polu „robie to dobrze”, słowo zniknęło. Miało być „robie wiec to dobrze”. Pisanie od razu po ⌘Z: 2 z 2; zaznaczenie widać po każdym cofnięciu słowa. Po cofnięciu przecinka zaznaczona jest spacja w środku zdania, więc kursor też nie wraca na koniec. Słowo widać jako zaznaczone. Do poprawki kursor powinien wracać za cofnięte słowo. W 2.0.20 było gorzej: ⌘Z kasowało cały tekst.

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| P-13: „mam juz ” → „już”, ⌘Z | DZIAŁA | Pierwsze ⌘Z oddaje „juz”, drugie usuwa wpisany tekst, dwa ⌘⇧Z oddają „mam już” |
| P-13: przecinek | DZIAŁA | „nie robie tego, bo pada ”: ⌘Z cofa „pada”, drugie sam przecinek, ⌘⇧Z oddaje oba. Sprawdzone przed „bo” i „a”; przed „że” NIE SPRAWDZONE |
| P-13: szybkie pisanie dalej | DZIAŁA | 74 znaki bez przerwy: poprawione „muszę iść”, „późno”, „coś zostało”, dwa przecinki, nic nie zginęło |
| P-13: Enter zaraz po literówce | DZIAŁA | „nowa galezi” + Enter: agent dostał raz „nowa gałęzi” |
| Kursor nie skacze | CZĘŚCIOWO | Przy pisaniu nie skacze, po ⌘Z tak: P-15 |
| P-14: nazwy po restarcie B | DZIAŁA | Zwykłe zamknięcie i `kill -9`: w A wszystkie nazwy od razu właściwe, bez otwierania. „Claude Code #5” to pusta sesja, na B nazywa się tak samo |
| Rozszerzenie z folderu, pierwsza strona | DZIAŁA | 2 z 2 dodania: tło dostało pierwsze pytanie; na ekranie „TLO ODPOWIADA nr 1, po 11 ms” bez przeładowania. Po restarcie Deska też nr 1 |
| Start Deska z rozszerzeniem | DZIAŁA | Okno po 411, 601 i 477 ms, bez rozszerzenia 544, 446 i 439 ms |
| Publiczny iroh, bez własnego przekaźnika | DZIAŁA | Kod z `use1-1.relay.n0.iroh.link`, te same znaki `WJ K4 3S`, zgoda na B, wiadomość dotarła raz. Oba Deski są w jednej maszynie, więc dane szły bezpośrednio („sieć domowa, 2 ms”); przesyłania przez sam publiczny przekaźnik ta próba nie obejmuje |
| Odłączenie na B | DZIAŁA | A stracił połączenie od razu, powrót dopiero z nowym kodem |
| Start na dotychczasowych danych, czat, Historia | DZIAŁA | Skróty treści wszystkich rozmów bez zmian, poza dwiema, w których pisano |
| Awarie i zacięcia | BRAK awarii | 3 wpisy czujnika, wszystkie przy systemowym oknie wyboru folderu (321, 696 i 1216 ms) |

„juz” i „wiec” w dalszych próbach nie były poprawiane: Desk celowo zapamiętuje słowa cofnięte przez ⌘Z.

Drobne: otwarty panel rozszerzeń zostaje na wierzchu po wpisaniu adresu i zasłania wczytaną stronę.

**Nie sprawdzono:** jak w Turze 5, poza internetem na jednej maszynie. Doszło: prawdziwe rozszerzenia (Bitwarden).

**Część 2, Mac → Windows:** o 11:16 blokowała ją sieć „Desk Windows”; zrobiona później, patrz Tura 7.

**Stan maszyny:** włączona, sterowanie zwolnione. A i B działają na `8fce2863`, sparowane przez publiczny iroh; własny przekaźnik wyłączony. B uruchamia teraz `/Users/Shared/proba-2021/drugi-pub.sh start`. W A zostało rozszerzenie „Proba Tury 6” z `/Users/tester/rozsz-t6`. Poprzednia paczka: `/Users/Shared/proba-2021/Desk Dev 8a83d68f.app`.

## Tura 5: Desk Dev 2.0.21 z `8a83d68f`

29.12.2026, od 10:21, ta sama maszyna i te same dwa Deski (A: klikam, B: pracuje). Suma paczki i podpis zgodne. Agent udawany, bez internetu.

### Ocena części 1 (Mac): WYDAĆ, z dwoma znanymi błędami do decyzji

Wszystkie poprawki tej paczki działają: P-12, P-11, prawo do plików i wybór nowej sesji. Nie znaleziono błędu blokującego ani utraty danych. Zostają dwa błędy PRZESZKADZA:

- **P-13**: ⌘Z po poprawce literówki cofa cały wpisany tekst. Jest też w 2.0.20, ⌘⇧Z oddaje tekst. Changelog 2.0.21 mówi, że cofanie poprawki działa, a tak nie jest.
- **P-14**: po restarcie Deska B sesje w widoku z A nazywają się „Claude Code #n”, dopóki się ich nie otworzy. Dotyczy nowej funkcji tego wydania.

Przy ścisłym „tylko w 100% działające” trzeba je najpierw poprawić albo świadomie dopuścić; to decyzja właściciela lub Kierownika. Ocena nie obejmuje Windowsa.

**Nie sprawdzono:** Windowsa i Linuksa, dwóch fizycznych maszyn, publicznego przekaźnika i internetu, różnych wersji Deska, odblokowania po blokadzie (nie znam hasła maszyny), restartu całego systemu B, prawdziwego konta Claude, innych agentów, telefonu, zgody („Zezwól”) na hamulcu, wiadomości czekającej ponad 10 minut.

### P-12, kopiowanie długiej rozmowy z drugiego komputera

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| Cmd+A, Cmd+C w A | DZIAŁA | 2 z 2: Sigma i Tau (Tau zaraz po pierwszym otwarciu na B i w A): w schowku pytania i odpowiedzi 1–220, dymek „Skopiowano całą rozmowę” |
| To samo przy wolnym łączu (560 ms) | DZIAŁA | 220 z 220, dymek przyszedł między 2. a 8. sekundą. Do tego czasu nic nie mówi, że kopiowanie trwa |
| Połączenie zerwane w trakcie | DZIAŁA | 2 z 2 niepełne kopie: 131–220 (dymek przegapiony między zrzutami) i 161–220 z dymkiem „Skopiowano tylko część rozmowy. Wiadomości: 120. Wcześniejszych nie udało się wczytać.” Liczba zgadza się ze schowkiem |

### P-11, klik w następne pole po słowie z literówką

Za każdym razem: literówka jako ostatnie słowo, 2 s przerwy, jeden klik i od razu pisanie. Systemowy dymek pod słowem już się nie pojawia.

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| „Nowa sesja na …”, klik w „Osobna gałąź” | DZIAŁA | „galezi” → „gałęzi”, nazwa gałęzi trafiła do swojego pola |
| To samo Tabem | DZIAŁA | Poprawka i przejście do pola gałęzi |
| To samo, od razu „Zacznij” | DZIAŁA | Jeden klik, agent dostał „Trzecie jest już.” |
| Dwa lokalne kafelki czatu | DZIAŁA | Lewy → prawy i z powrotem, poprawione „gałęzi” i „już” |
| Wyślij w czacie | DZIAŁA | Jeden klik, agent dostał „wyślij to już.” |
| Zwykłe okno nowej sesji („Nowy worktree”, „Z opisu”) | DZIAŁA | Klik w „Gałąź bazowa” działa za pierwszym razem. To pole jednowierszowe, więc Desk celowo go nie poprawia |
| Z wyłączoną opcją „Poprawiaj literówki” | DZIAŁA | Kafelki, Wyślij i okno „Nowa sesja na …”: klik działa, nic nie jest poprawiane. Tab w tym oknie też działa |
| ⌘Z zaraz po poprawce | **NIE DZIAŁA** | P-13, tak samo w wydanym 2.0.20 |

**P-13. ⌘Z po poprawce cofa cały wpisany tekst, a nie samą poprawkę — PRZESZKADZA, stare.** Puste pole czatu → „mam juz ” → Desk zmienia na „już” → ⌘Z: pole jest puste. Miało być „mam juz ”; tak mówi podpowiedź w Opcjach („⌘Z cofa”), changelog 2.0.21 („takes a correction back as before”) i komentarz w `autocorrect.ts`. 3 z 3 w tej paczce, 1 z 1 w 2.0.20. ⌘⇧Z oddaje tekst, więc nic nie ginie na stałe. Prawdopodobna przyczyna (hipoteza z kodu, niesprawdzona): ⌘Z przejmuje menu „Edit → Undo”, więc obsługa w `onKey` nie dostaje klawisza; test udaje klawisz w stronie i tego nie widzi. Przy dwóch kafelkach kolejne ⌘Z cofa też zmianę w sąsiednim polu i przenosi tam klawiaturę (1 raz).

### Nowa sesja z A

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| Na osobnej gałęzi | DZIAŁA | 3 z 3 (`tura5-galaz`, `tura5-tab`, `tura5-bez`): nowa sesja wybrana na ekranie, folder agenta na B to worktree tej gałęzi |
| Na `main` | DZIAŁA | Z okna 1 z 1, z „+” na pasku kart 1 z 1; od razu wybrana |

### Prawo do plików odebrane na B („Załączniki i obrazki z rozmów”)

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| Spinacz | DZIAŁA | Od razu wyszarzony, klik nic nie robi, podpowiedź: „Ten komputer nie ma prawa wysyłać plików. Zmienisz to na …: „Zdalnie i telefon”, „Twoje komputery”.” |
| Wklejenie pliku i upuszczenie z Findera | DZIAŁA | To samo zdanie w dymku w ciągu sekundy, nic nie trafia do pola |
| Po oddaniu prawa | DZIAŁA | Bez ponownego łączenia: upuszczony plik 700 KB i wklejony `.txt` dotarły do agenta, na B te same sumy SHA-256 |

### Zdalny dostęp po ponownym uruchomieniu Deska B

Za każdym razem B stał przed końcem na ekranie Sesji i po starcie nikt nie otwierał „Zdalnie i telefon”.

| Jak skończył się Desk B | Czy A łączy się sam | Dowód |
| --- | --- | --- |
| Zwykłe zamknięcie („Quit desk”) | TAK | 2 z 2 (raz przy podmianie paczki, z ponownym uruchomieniem A): połączony kilka sekund po starcie B |
| `kill -9`, Desk odblokowany, agent w trakcie pracy | TAK | Połączony najpóźniej 11 s po starcie B |
| `kill -9`, Desk zablokowany | **NIE** | Ok. 70 s bez połączenia, także po „Połącz teraz” w A i po wiadomości napisanej na B. Kolejny zwykły restart B też nie pomógł (obserwacja tylko 25 s, ale pliku `desk-open` nadal nie było) |
| Po otwarciu „Zdalnie i telefon” na B, potem `kill -9` bez blokady | TAK, ale późno | Połączony między 60. a 80. sekundą od startu B; po dłuższej przerwie A próbuje co 60 s (`TRIES_MS` w `peerLink.ts`) |

**Dokładny warunek:** zdalny dostęp wraca sam, gdy w danych Deska B jest plik `desk-open`. Blokada go usuwa, a przywracają go według kodu tylko odblokowanie i otwarcie „Zdalnie i telefon” (albo kod parowania). Desk zakończony siłą podczas blokady wstaje odblokowany, więc celowo nie wpuszcza nikogo z zewnątrz. To świadoma decyzja z 22.12 (`cbc5407b`, jest w changelogu), nie nowy błąd. Odblokowania nie sprawdzono, hasła maszyny nie znam.

Czego brakuje: ani B, ani A nie mówi, że dostęp czeka na właściciela. A pokazuje zwykłe „Brak połączenia… Łączę ponownie”. Kto zostawi zablokowany komputer i Desk tam padnie, nie połączy się z daleka i nie dowie się dlaczego.

**P-14. Po restarcie Deska B sesje w A tracą nazwy — PRZESZKADZA.** Przed restartem w A „Tau pytanie 1…”, „Rozmowa próbna”; po nim „Claude Code #4”, „Claude Code #3”, „Claude Code”. Na samym B nazwy są dobre. W A nazwa wraca dopiero po otwarciu danej sesji, a po kolejnym restarcie znowu znika. 2 z 2 (zwykłe zamknięcie i `kill -9`), treść rozmów jest cała. Przy kilku sesjach nie wiadomo, która jest która. Zrzuty `29` i `30`.

Drobne: po `kill -9` w trakcie odpowiedzi A pisze „agenci skończyli 1 pracę”, choć została przerwana.

Drobne, w 2.0.20 niesprawdzane: podwójny klik w „×” karty zamyka sesję i pokazuje też błąd „Nie udało się zakończyć … can't find session”; ⌘⇧T oddało rozmowę z tym samym skrótem treści. Po wejściu w Opcje i powrocie podział na dwa kafelki był złożony (1 raz). W „Nowy worktree” po zmianie zakładki na „Z opisu” pole nie ma klawiatury. Szukanie „liter” w Opcjach nie znajduje „Poprawiaj literówki”.

### Krótko: reszta aplikacji

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| Start, Sesje, czat | DZIAŁA | Oba Deski wstały na danych z poprzedniej paczki, wiadomość lokalna dochodzi |
| Historia | DZIAŁA | Delta otwarta z Historii i od razu skopiowana: 220 z 220 i dymek |
| Dane | CAŁE | Skróty treści wszystkich rozmów bez zmian, poza tymi, w których pisano |
| Awarie | BRAK | Nowych raportów nie ma |
| Zacięcia | 1 WPIS | A, 352 ms (`window`, `keyup`); B bez wpisu |

**Stan maszyny:** włączona, sterowanie zwolnione. Działają A (`8a83d68f`, na „Ten Mac”), B (ekran Sesji, zdalny dostęp włączony), przekaźnik i `caffeinate`. A jest sparowany z B, wszystkie prawa oddane, zapora wyłączona. Poprzednia paczka: `/Users/Shared/proba-2021/Desk Dev 335cbf9a.app`. Doszły narzędzia `schowek.sh` (liczy tury w schowku) i `wolno.sh` (spowalnia łącze). Zrzuty `28` do `31`.

### Część 2, Windows: plan, nic jeszcze nie zrobiono

**Najpierw do wyjaśnienia: sieć.** „Desk Mac” ma tylko adres 169.254.x.x i żadnej trasy, a przekaźnik działa w nim. Punkty 5–12 wymagają, żeby Windows doszedł do `Desk Mac:3340`. Pierwszy krok na Windowsie to sprawdzenie tego jednym połączeniem. Jeśli się nie uda, praca z Maca na Windowsie zostanie NIESPRAWDZONA, dopóki właściciel nie naprawi sieci maszyn.

1. Przed aktualizacją: wersja 2.0.20, lista sesji i rozmów, skróty treści `chat-history`, układ, szkic w polu, kopia danych.
2. Suma SHA-256 i podpis instalatora, instalacja na działającą 2.0.20, wersja 2.0.21, „Co nowego”.
3. Dane po aktualizacji: te same skróty, sesje, układ i szkic.
4. Podstawy: Start, Sesje, czat, Historia, zgoda, terminal, kopiowanie długiej rozmowy (Ctrl+A, Ctrl+C), „×” i Ctrl+Shift+T, klik po słowie z literówką. Nazwy sesji na kartach, w drzewie i na kafelkach, w szerokim i wąskim oknie, także po restarcie.
5. Połączenie z przekaźnikiem na „Desk Mac”, ten sam własny przekaźnik wpisany w Desku na Windowsie.
6. Parowanie: zły kod, odmowa, dobry kod, te same znaki na obu ekranach.
7. Nowa sesja w czacie z Maca, na `main` i na osobnej gałęzi; proces i folder na Windowsie, ścieżki z `\`.
8. Plik z Maca (spacja i polskie litery w nazwie), ta sama suma na Windowsie.
9. Zgoda: „Zezwól” i „Odrzuć” z Maca docierają do agenta.
10. Zerwanie w trakcie pracy i przy czekającej wiadomości: dochodzi raz.
11. Zamknięcie i ponowne uruchomienie Deska na Windowsie: powrót połączenia i nazwy sesji (P-14).
12. Cofnięcie samych praw, potem „Odłącz”: Mac traci dostęp od razu, powrót tylko z nowym kodem.
13. Nowe awarie i zacięcia, ocena WYDAĆ albo NIE WYDAWAĆ.

## Tura 4: Desk Dev 2.0.21 z `335cbf9a`

29.12.2026, od 09:46, ta sama maszyna, nadal bez internetu; dwa Deski i przekaźnik w maszynie jak w Turze 3. Suma paczki i podpis zgodne.

### A. Drugi komputer

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| Kod parowania, A pada tuż po wklejeniu | DZIAŁA | `kill -9` na A ok. sekundy po „Połącz”: na B kod i odliczanie już zniknęły, „Ten kod został już użyty”, przycisk „Pokaż nowy kod” |
| Nowy kod | DZIAŁA | Sparowano nim za pierwszym razem; kod znowu zniknął od razu |
| Zdanie o powiadomieniach | DZIAŁA | „Dostaje też powiadomienia z fragmentami rozmów.” przy połączonym komputerze |
| Pasek na B przy oglądaniu i po powrocie A | DZIAŁA | Samo połączenie go nie pokazuje; świeci, gdy A ogląda Sesje B; po „Wróć na tego Maca” zniknął w ciągu 1 s |
| Pasek przy odpowiedzi na kartę z A | DZIAŁA | Widać po 1 s i po 4 s, po 6,5 s już nie. Zgoda dotarła do agenta |
| Prawo do zgód odebrane i oddane, gdy prośba stoi na ekranie A | DZIAŁA | Przyciski nieczynne z powodem („Ten komputer nie ma prawa odpowiadać na prośby. Zmienisz to na …”), po oddaniu czynne bez ponownego łączenia; „Zezwól” dotarło |
| Odmowa YOLO | DZIAŁA | Ten sam powód; agent został w trybie pytania |
| Pytanie z odpowiedziami | DZIAŁA | Bez prawa nie da się wybrać ani wpisać odpowiedzi, powód ten sam. Po oddaniu „Niebieski” dotarł do agenta |
| Hamulec bezpieczeństwa | DZIAŁA | `git push origin v9.9.9`: karta „Hamulec” w A, z komputerem i folderem, bez „Zawsze”; odmowa dotarła. „Zezwól” nie sprawdzano |
| Prawo do plików odebrane | DZIAŁA, z drobną usterką | Plik nie przeszedł, po oddaniu prawa „Wyślij teraz” dostarczyło go raz. Powód jest po angielsku („this computer does not have the right to do this”), a spinacz wygląda na czynny |
| „Nowa sesja” zamiast „Nowy projekt” | DZIAŁA | Pusty ekran, „+” nad drzewem, paleta (⌘N) |
| Nowa sesja na osobnej gałęzi, zamknięcie sesji z A | DZIAŁA | Gałąź `zdalna-galaz` i jej folder powstały na B, agent pracuje w tym folderze. Zamknięcie pyta i kończy sesję na B. Pasek na B świecił przy nowej sesji, wiadomości, pliku i zamknięciu |
| Długa rozmowa (220 tur), przewijanie | DZIAŁA | Zatrzymuje się na pytaniu 191, po jednym kliknięciu „Pokaż wcześniejsze wiadomości” dochodzi do 1 |
| Długa rozmowa, Cmd+A i Cmd+C | **NIE DZIAŁA** | 30 z 220, P-12 |
| Zerwane połączenie: pasek i zdanie | DZIAŁA | Pasek na B zgasł przed 14. sekundą; A: „Jeśli Desk tam działa, praca idzie dalej” |

**P-12. Z drugiego komputera kopiuje się tylko koniec długiej rozmowy — PRZESZKADZA.** Sigma, 220 tur, wybrana w A → Cmd+A, Cmd+C: w schowku pytania 191–220. Dymek mówi „Skopiowano tylko część rozmowy. Wiadomości: 60. Wcześniejszych nie udało się wczytać.” Desk nie próbował ich wczytać: `apps/desktop/src/peer/PeerChatPane.tsx` podaje `onLoadOlderHistory`, ale nie `loadWholeHistory`. Po ręcznym przewinięciu do początku jest 220 z 220. „Co nowego” mówi, że kopiowanie bierze wszystkie wiadomości. Jak często: 1 z 1.

**P-11. Klik w następne pole nie przenosi klawiatury, gdy autokorekta poprawia ostatnie słowo — PRZESZKADZA.** „Nowa sesja na …”: zadanie kończące się słowem „galezi” → klik w „Osobna gałąź” → pisanie. Słowo zmienia się na „gałęzi”, a dalszy tekst trafia do pola zadania; pole gałęzi zostaje puste. 2 z 2. Gdy ostatnie słowo jest poprawne, klik działa (1 z 1). Skutek w próbie: sesja ruszyła na `main`, a nie na osobnej gałęzi.

Pomiar przyczyny, na prośbę sesji naprawiającej: to systemowa autokorekta macOS w oknie Deska. Pod słowem stoi dymek „gałęzi ×”, pierwszy klik tylko go zatwierdza, drugi działa. Tak samo z wyłączoną opcją „Poprawiaj literówki podczas pisania”, ze słowem „juz” i w czacie z dwiema sesjami obok siebie (po 1 razie, wszystko w A oglądającym B). W Safari w tej samej maszynie jest tak samo, a pole z `autocorrect="off"` nie ma dymka i klik działa za pierwszym razem (po 1 razie). Nie sprawdzano 2.0.20.

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| Przerwa z czekającą wiadomością | DZIAŁA | 3 min 51 s: wiadomość doszła raz, 2 s po powrocie sieci; w A widać też pracę zrobioną na B w tym czasie |
| Blokada B | DZIAŁA | Przez 24 s po powrocie sieci wiadomość z A nie doszła, agent na B pisał dalej. Desk B zamknięto siłą (hasła maszyny nie znam); po starcie zdalny dostęp nie wrócił sam, dopiero po otwarciu „Zdalnie i telefon”. Wtedy wiadomość doszła raz. Ekranu A w czasie blokady nie widziano |
| Blokada A | DZIAŁA | Zasłania też Sesje z B; po ponownym uruchomieniu A wrócił do B |
| Oba paski naraz | DZIAŁA | A i B oglądały siebie nawzajem, okna 800 i ok. 925 px: dwa paski jeden pod drugim, oba z przyciskami |

Drobne: po założeniu sesji na osobnej gałęzi A został na poprzedniej rozmowie (1 z 1; na `main` nowa sesja otwiera się od razu). Po siłowym zamknięciu Deska B z przerwanej odpowiedzi zostało na ekranie kilka słów, choć w pliku agenta jest całość; w 2.0.20 nie sprawdzano.

### B. Reszta

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| Podpowiedzi | DZIAŁA | Boczny pasek, spinacz, uprawnienia, „+”, menu „Więcej”, okno Historii: wszędzie jedna, po 3 s. Po kliknięciu wysyłania i zatrzymania zmienia się napis, dalej jedna. Na pasku bocznym sprawdzono zniknięcie po zjechaniu |
| 220 tur pierwszy raz z Historii | DZIAŁA | Omikron: 220 z 220 i dymek |
| „×” i ⌘⇧T | DZIAŁA | Omikron, ten sam skrót treści |
| Pisanie przy dwóch pracujących sesjach | DZIAŁA | Tekst i dopisek po czterech szybkich przełączeniach całe |
| „Co nowego” | DZIAŁA | 5 pozycji, pierwsza o drugim komputerze |
| Zacięcia | SĄ WPISY | 8 wpisów `window` w obu Deskach w 20 min, żadnego `main`: 1434 i 971 ms w tej samej chwili w obu Deskach (parowanie), 648 ms przy oknie wyboru pliku, reszta 299–556 ms. Przy pisaniu żadnego |
| Awarie | BRAK | Nowych raportów nie ma |

### Ocena tury 4: NIE WYDAWAĆ

Powód: P-12. Z drugiego komputera Cmd+A i Cmd+C bierze 30 z 220 tur, a „Co nowego” obiecuje wszystkie. P-11 jest systemowe, ale w oknie „Nowa sesja” kieruje pracę na złą gałąź, więc też warto je poprawić. Utraty danych ani dziury w dostępie nie znaleziono. Po poprawce wystarczy powtórzyć kopiowanie z drugiego komputera i okno „Nowa sesja”.

**Nie sprawdzono:** Windowsa i Linuksa, dwóch fizycznych maszyn, publicznego przekaźnika i internetu, słabego łącza, różnych wersji Deska, odblokowania po blokadzie, wiadomości czekającej ponad 10 minut, zgody („Zezwól”) na hamulcu, obrazków z rozmów, P-11 w kafelkach lokalnych, prawdziwego konta Claude, innych agentów, telefonu.

**Stan maszyny:** włączona. Oba Deski działają, A jest sparowany z B. Przekaźnik (`proba.przekaznik`) i `caffeinate` (`proba.kawa`) działają przez `launchctl`, do wylogowania. Po restarcie maszyny: przekaźnik `/Users/Shared/przekaznik/iroh-relay --dev`, Desk B `/Users/Shared/proba-2021/drugi.sh start`. Bez sieci w maszynie Windows się z nimi nie połączy.

## Tura 3: Desk Dev 2.0.21 z `2ac757af`

29.12.2026, od 08:50, ta sama maszyna. Suma paczki i podpis zgodne. Rozmowy Zeta, Eta, Teta, Jota, Kappa, Lambda (po 220 tur) nie były wcześniej otwierane.

### A. Powtórka

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| P-1, kopiowanie zaraz po pierwszym otwarciu z Historii | DZIAŁA | Zeta: 220 z 220 pytań i odpowiedzi w schowku, dymek „Skopiowano całą rozmowę. Wiadomości: 440.” |
| P-1, przewijanie po pierwszym otwarciu | DZIAŁA | Teta: do pytania 1 |
| P-1, wiadomość zaraz po otwarciu | DZIAŁA | Jota, 0,5 s po kliknięciu: wiadomość dotarła raz, na dysku 221 pytań |
| Szybkość otwarcia | DZIAŁA | Rozmowa jest na ekranie w pierwszym kadrze: 0,5 s i 1 s po kliknięciu; czujnik zacięć bez wpisu |
| P-8 tuż po pierwszym otwarciu | DZIAŁA | 2 z 2: Kappa (zamknięta kilka sekund po otwarciu), Lambda (0,5 s). Na dysku po 220 pytań |
| P-8 na pełnej rozmowie | DZIAŁA | 3 z 3: Lambda z „!”, potem Lambda i Kappa z restartem Deska między „×” a ⌘⇧T. Skrót treści przed i po ten sam |
| P-10 | DZIAŁA | Po kliknięciu „Zezwól”, „Zawsze” i „Odrzuć” tekst pisany od razu trafia do pola. Dwie sesje obok siebie: prośba po lewej nie przerywa pisania po prawej, a po „Zezwól” i szybkim powrocie na prawo klawiatura tam zostaje |
| P-9 | DZIAŁA | Okno 800 px: ⌘1, potem ⌘5 przewija pasek do wybranej karty; także karta otwarta z Historii |
| „Co nowego” | DZIAŁA | 5 pozycji, pierwsza „Klikasz tu, pracuje drugi komputer”, „Pokaż” otwiera „Zdalnie i telefon” |

### B. Praca na drugim komputerze (dwa Deski w jednej maszynie)

**Jak zrobiono próbę.** Desk A (klikam) na dotychczasowym profilu, Desk B (pracuje) z osobnym katalogiem domowym `/Users/tester/domB`: własne dane, tmux, projekt `sklep-B` i zapisy agenta. Maszyna nie ma internetu: usługa sieci macOS 27 na Macu właściciela nie odpowiada, a OSMates podaje jako naprawę `sudo pfctl -E`, czego nie robiono. Połączenie szło więc przez oficjalny `iroh-relay` 1.7.0 uruchomiony w maszynie i wpisany w Desku jako „Własny przekaźnik iroh”. Droga przez publiczny przekaźnik i między dwiema fizycznymi maszynami nie jest tu sprawdzona.

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| Zły kod | DZIAŁA | „To nie jest kod z Deska”, nic nie zapisano |
| Odmowa na drugim | DZIAŁA | A: „Na drugim komputerze odrzucono połączenie”; po żadnej stronie nie powstał zapis urządzenia |
| Ten sam kod drugi raz | DZIAŁA | „Ten kod jest zużyty albo wygasł” |
| Kod, znaki i zgoda | DZIAŁA | Te same znaki na obu ekranach (`VK LR GC`, potem `FK ZE VA`); połączenie dopiero po „Zezwól” na B |
| Pasek i zawartość | DZIAŁA | A: „Pracujesz na: …, sieć domowa, 1 ms” i „Wróć na tego Maca”; w Sesjach tylko projekt i sesje z B. B: pasek „… pracuje na tym komputerze” |
| Nowa sesja z pierwszym zadaniem | DZIAŁA | Agent to dziecko procesu Deska B, folder `domB/sklep-B`, zapis rozmowy w `domB/.claude` |
| Prośba o zgodę | DZIAŁA | Na obu ekranach naraz; karta w A podaje komputer i folder. Odpowiedź z A dotarła do agenta, prośba zniknęła z B |
| Zatrzymanie | DZIAŁA | Agent dostał `interrupt`, w rozmowie „Przerwano” |
| Załącznik | DZIAŁA | 933 KB, na B ta sama suma SHA-256 |
| Zmiana modelu | DZIAŁA | Agent na B wznowiony z `--model=sonnet` w tej samej rozmowie |
| Zerwanie, wiadomość wysłana w przerwie | DZIAŁA | 33 s przerwy. A mówi „Brak połączenia” i „Wiadomość czeka… Pójdzie sama i tylko raz”; agent na B pisał dalej. Po powrocie wiadomość stanęła w kolejce i doszła raz, widok aktualny |
| Zerwanie, zgubione samo potwierdzenie | DZIAŁA | B dostał wiadomość, odpowiedź do A nie doszła, A wysłał ponownie: u agenta 1 raz |
| Zamknięcie i ponowne uruchomienie Deska B | DZIAŁA | A pokazał brak połączenia, po starcie B połączył się sam, bez nowego kodu |
| Odebranie samego prawa do zgód | DZIAŁA od razu | Prośba stała już na ekranie A: „Zezwól” odrzucone, agent nie dostał odpowiedzi. Przełączenie agenta na YOLO z A też odrzucone, w zapisie zostało `ask` |
| Odłączenie na B w trakcie pracy | DZIAŁA od razu | Po sekundzie A bez połączenia, po kilku „… odłączył ten komputer”; nic więcej nie doszło, agent na B pisał dalej. Powrót tylko z nowym kodem i zgodą |
| Ekrany bez wersji zdalnej | DZIAŁA | Rozmowy: „jeszcze nie z …”, bez pokazywania danych z A |
| Jeden komputer | DZIAŁA | Po odłączeniu wiersz „Ten Mac” bez wyboru komputera, 13 sesji jak wcześniej, wiadomość lokalna dochodzi |
| Procesor przy bezczynnym połączeniu | DZIAŁA | Oba Deski razem z oknami 9,0% jednego rdzenia (60 s), bez połączenia 6,4% (28 s). Pojedyncze pomiary, na różnych ekranach |

Drobne z części B:
- Przycisk „Nowy projekt” na pustym ekranie drugiego komputera otwiera okno „Nowa sesja”.
- Bez prawa do zgód przyciski w A wyglądają na czynne, a odmowa YOLO mówi tylko „Tej zmiany nie da się zrobić w tej rozmowie”.
- „Praca tam idzie dalej” widać też wtedy, gdy Desk B jest zamknięty i agent czatu już nie działa.
- Pasek „… pracuje na tym komputerze” został na B jeszcze co najmniej kilkanaście sekund po powrocie A na własny Mac, bo połączenie trwa.
- B pokazuje zużyty kod z odliczaniem także po odmowie.

Czujnik zacięć w części B: 4 wpisy, z tego 2 przy oknie wyboru pliku, a 2 w tej samej chwili w obu Deskach (952 i 796 ms), co wskazuje raczej na maszynę niż na Deska. Nowych raportów awarii nie ma.

Zrzuty: `22` do `27` w folderze zrzutów.

### Ocena tury 3

- **A: WYDAĆ.** Wszystkie punkty działają, P-1 naprawione w każdym sprawdzonym wariancie.
- **B: WYDAĆ dla Mac–Mac, pod warunkiem próby z Windowsem.** Nie znaleziono utraty danych, dziury w dostępie ani błędu blokującego. „Co nowego” i changelog mówią o pracy na PC, a tego ta próba nie obejmuje.

**Nie sprawdzono:** Windowsa i Linuksa; dwóch fizycznych maszyn; publicznego przekaźnika i drogi przez internet; słabego łącza; blokady Deska po którejkolwiek stronie; różnych wersji Deska; odebrania prawa do załączników; obrazków z rozmów; pytań z odpowiedziami do wyboru i hamulca na drugim komputerze; osobnej gałęzi przy nowej sesji; długiej (220 tur) rozmowy na drugim komputerze; wiadomości czekającej ponad 10 minut; przerwy dłuższej niż pół minuty; prawdziwego konta Claude i innych agentów; telefonu (osobna sesja).

**Stan maszyny:** włączona, oba Deski, przekaźnik i ich tmux zatrzymane, zapora maszyny wyłączona jak wcześniej. Sieć maszyny nadal nie działa (przyczyna na Macu właściciela, opis wyżej). W `/Applications` jest Desk Dev `2ac757af`, poprzedni w `/Users/Shared/proba-2021/Desk Dev 97763c2f.app`. Dom drugiego Deska: `/Users/tester/domB`, uruchamianie `/Users/Shared/proba-2021/drugi.sh start` (wymaga przekaźnika z `/Users/Shared/przekaznik`, `iroh-relay --dev`).

Drobne, niesprawdzane w 2.0.20: po restarcie Deska rozmowa Gamma nazywa się w Sesjach „Claude Code”. Jej zapis nie ma metadanych, bo Desk odbudował ją z pliku Claude po usterce 2.0.20.

## Tura 2: Desk Dev 2.0.21 z `97763c2f`

29.12.2026, od 08:00, ta sama maszyna. Wersja 2.0.21 i podpis (Team A2DCXJLSYL) sprawdzone w maszynie. Agentem jest udawany `claude`. Dalsze części raportu opisują starsze paczki.

### Wyniki poprzedniego testera

Przerwał z braku sieci; wpisane z jego zapisu w rozmowie, nie powtarzane.

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| P-8, „×” i ⌘⇧T | DZIAŁA | 9 z 9, treść co do znaku ta sama razem z „!”: od razu 4, dwie naraz z restartem 2, dwie naraz i po minucie 2, w trakcie odpowiedzi 1 |
| P-8, Historia sesji | DZIAŁA | Nic nie ginie. Zwykły wiersz Historii otwiera wersję bez „!”, a ⌘⇧T potem przywraca pełną; powstaje druga karta tej samej rozmowy |
| Aktualizacja na danych z 2.0.20 | DZIAŁA | Wróciła nawet rozmowa Gamma, zgubiona przez 2.0.20 (220 pytań) |
| P-3, kursor po powrocie do sesji | DZIAŁA | Kursor stoi na końcu szkicu |
| P-4, filtry makiet | DZIAŁA | Filtry niezasłonięte, liczba jest na dzwonku |

### Wyniki dokończenia próby (od 08:31)

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| „Co nowego” | DZIAŁA | „Co zmieniło się w wersji 2.0.21”, 5 pozycji, „Szybciej i lżej” 1, „Poprawki” 6. Kliknięte „Pokaż” dla Sesji, Rozmów i Makiet (3 z 5; pozostałe dwa prowadzą według kodu na te same ekrany) |
| Ustawienia i szkic po aktualizacji z 2.0.20 | DZIAŁA | `layout-desk2.json` przed i po różni się tylko językiem (pusty → `pl`) i numerem przeczytanej wersji. Szkic „SZKIC z wersji 2020” jest w polu |
| P-5, cytat i od razu pisanie | DZIAŁA | „Odpowiedz cytatem” i tekst bez klikania pola: trafił pod cytat i do agenta |
| P-5, „Zawsze” słowami | DZIAŁA | „»Zawsze« zezwoli w tej sesji: polecenia zaczynające się od »ls«”; agent dostał regułę `ls:*` |
| P-6, rozmowa tymczasowa | DZIAŁA | Przy „Pytaj o zgodę” karta zgody dla `rm` i `ls`. Odmowa i „Zawsze” są w dzienniku agenta |
| P-7, polecenie po „!” | DZIAŁA | 2 z 2: `echo zrodlo bardoz jutor > zrodlo-jutor.txt` utworzyło plik o tej nazwie i z tą treścią |
| P-2, „@not” i Enter | DZIAŁA | Wstawia `@notatka.txt`, dalszy tekst trafia za nazwę, nic się nie wysyła. Menu nadal zasłania pisany tekst |
| P-1, rozmowa już wcześniej otwierana | DZIAŁA | 220 z 220 pytań w schowku i dymek „Skopiowano całą rozmowę. Wiadomości: 440.” (Gamma, Beta po powrocie) |
| P-1, rozmowa pierwszy raz otwarta z Historii sesji | **NIE DZIAŁA** | 2 z 2 (Beta, Alfa), opis niżej |
| „Czeka na Ciebie” | DZIAŁA | Pojawia się z pytaniem, projektem i czasem, także ze zwiniętego projektu; klik otwiera sesję; po „Zezwól” znika. W wąskim oknie liczba stoi na przycisku drzewa |
| Przeciąganie | DZIAŁA | W drzewie i na pasku kart, po 1 razie; kolejność zapisana w `layout-desk2.json` |
| ⌘1–9 | DZIAŁA | Sprawdzone ⌘1, ⌘3, ⌘4 i ⌘→; numery idą za nową kolejnością |
| Kolory, jasny i ciemny motyw | DZIAŁA | „Mgła” i „Obsydian”: zielony tylko przy pracy, bursztynowy tylko przy czekaniu |
| Wąskie okno (800 px) | DZIAŁA | Drzewo wysuwa się, zgoda i pole mieszczą się w całości. Wybrana karta spoza paska nie przewija się do widoku (P-9, drobne, w kodzie 2.0.20 też nie ma tego przewijania) |

| Zgoda nad polem pisania | DZIAŁA | W Rozmowach i w Sesjach, w szerokim i wąskim oknie; „Zezwól”, „Zawsze” i „Odrzuć” dotarły do agenta |
| Pisanie w długiej rozmowie i zmiana sesji przy pracy innych | DZIAŁA | Pracowały 4 inne sesje (3 czaty, 1 terminal). 135 znaków szybkiego pisania, 6 przełączeń co 0,3 s i dopisek: nic nie zginęło, kursor na końcu. Czujnik zacięć bez nowego wpisu. Okno 15–20% rdzenia, Desk 9–11% |
| Głośnik przy bezczynnym Desku | DZIAŁA | Brak wpisu `coreaudiod` po 22 min działania Deska i ponownie o 08:38 |
| Dźwięk po bezczynności | DZIAŁA, częściowo sprawdzone | Pół godziny po starcie bot zadzwonił: głośnik zajęty przez 12 s dzwonienia, zwolniony ok. sekundy po „Odrzuć”. Dowodem jest `pmset`, nikt tego nie słyszał. Dźwięków gestów, których dotyczyła naprawa `98e8df58`, NIE SPRAWDZONO: maszyna nie ma kamery |
| P-5, dwa dymki naraz | NIE DZIAŁA (drobne) | Przy przycisku wysyłania nadal widać dymek Deska „Wyślij (Enter)” i systemowy „Zatrzymaj odpowiedź” |
| P-5, zamiana sesji miejscami przy klikaniu bez przerwy | NIE SPRAWDZONE | Klikano z przerwą 0,3 s, kolejność się nie zmieniła |

Jedyny wpis czujnika zacięć z tej tury: otwarcie systemowego okna wyboru folderu (612 ms `main`, 904 ms `window`, to samo zdarzenie). Nowych raportów awarii nie ma. Pasek stanu pokazywał „Aktywni agenci: 1” przy czterech pracujących sesjach; nie sprawdzano, czy tak ma być.

Zrzuty: `17-p1-z-historii-konczy-na-181.jpg`, `18-p1-kopiowanie-bez-dymku.jpg`, `19-czeka-na-ciebie-zwiniety-projekt.jpg`, `20-waskie-okno-karta-poza-paskiem.jpg`, `21-bot-dzwoni.jpg`.

### Ocena: NIE WYDAWAĆ

Powód: P-1 jest naprawione tylko w części. Pierwsze otwarcie długiej rozmowy z Historii pokazuje i kopiuje 40 z 220 pytań bez ostrzeżenia, 2 z 2, a „Co nowego” obiecuje wszystkie wiadomości. Przy zasadzie „tylko w 100% działające” to zatrzymuje wydanie. Danych nie ubywa i innego błędu blokującego nie znaleziono. Po poprawce wystarczy powtórzyć próbę P-1 i krótko P-8, bo to ten sam kod.

Nie sprawdzono: dźwięków gestów, dźwięku na słuch, zamiany sesji przy klikaniu bez przerwy, „Czeka na Ciebie” dla roju i terminala, ⌘5–9, prawdziwego konta Claude, innych agentów, głosu i telefonu, Windows i Linuksa.

**Stan maszyny:** włączona, Desk Dev zamknięty. Profil próby zostaje w `desk-dev`, z nowym projektem `proba21-1` i botem „Asystent Operacyjny”. Podstawiony `claude` umie teraz polecenie `DZWON` (`/Users/Shared/proba-2021/dopisz-dzwon.js`).

**P-1, co zostało.** Historia sesji → rozmowa z 220 turami, której Desk jeszcze nie ma → Cmd+A, Cmd+C. Jest 40 pytań (181–220), bez dymku i bez ostrzeżenia. Przewijanie też kończy się na 181, a nad nią stoi „Start w proba21-1”. W `chat-history` jest wtedy tylko 40 pytań, bez wpisu `recovered`. Przejście do innej sesji i powrót naprawia to: Beta miała potem 220 na dysku i w schowku. Plik Claude jest cały, więc nic nie ginie.

Prawdopodobna przyczyna: `copyWhole` rusza tylko przy `hasMoreHistory` (`chat.logic.ts:695`), a po pierwszym otwarciu okno nie wie o starszych turach, bo `recoverIfNeeded` (`keptChats.ts`) jeszcze nie pobiegło. „Co nowego” obiecuje tu „wszystkie wiadomości”.

**P-10, drobne.** Po kliknięciu „Zawsze” na karcie zgody pole nie dostaje klawiatury i pisany od razu tekst przepada (1 raz; w 2.0.20 nie sprawdzano).

28/29.12.2026, 23:30–00:10, maszyna „Desk Mac” (macOS 27.3.1, 6 rdzeni, 12 GB). Desk Dev zbudowany z `93026b4b`, podpis Developer ID poprawny. Porównanie: wydane 2.0.20 z GitHuba. Agentem był udawany `claude`, prawdziwego konta nie użyto. Zrzuty: `/Volumes/agents/przeglad-zrzuty/mac-2021/`.

**Uwaga: ta ocena dotyczy commita `93026b4b`. Wersji z nowym wyglądem Sesji (`22860663`) nie udało się sprawdzić, patrz niżej.**

**Później znaleziono błąd blokujący P-8 (utrata zapisu rozmowy przy zamykaniu), jest od 2.0.19.** Ocena z pierwszej tury, sprzed P-8:

**Ocena: nie znaleziono błędu blokującego ani niczego, co zepsuło się od 2.0.20.** Jeden punkt zlecenia nie jest jednak spełniony: „zaznacz wszystko” nie kopiuje całej długiej rozmowy (P-1). Ten błąd jest już w 2.0.20. Przy zasadzie „tylko w 100% działające” decyzja o wydaniu należy do właściciela.

## Wyniki

| Punkt | Wynik | Co widać |
| --- | --- | --- |
| **Pisanie** | | |
| Szybkie pisanie, gdy agent odpowiada (rozmowa 220 tur) | DZIAŁA | Cały tekst w polu, żadnego zacięcia w czujniku |
| Autokorekta i szybki Enter | DZIAŁA | 5 z 5 wiadomości poprawionych i wysłanych raz, także przy podwójnym Enterze (sprawdzone w dzienniku agenta) |
| Szkic po zmianie sesji i restarcie | DZIAŁA | Dwa różne szkice wróciły. Kursor staje na początku, P-3 |
| Puste pole po wysłaniu i restarcie | DZIAŁA | Po wymuszonym zamknięciu sekundę po wysłaniu (1 próba) |
| Menu „/”, strzałki, Tab | DZIAŁA | Polecenie wstawione, dalszy tekst zostaje |
| Menu „@” | CZĘŚCIOWO | Klik wstawia plik, klawiaturą się nie da, P-2 |
| Wklejony obrazek, spinacz | DZIAŁA | Oba dotarły do agenta |
| **Sesje** | | |
| Szybkie przełączanie, siatka (Stos, Rząd, Karty), karty na górze | DZIAŁA | Przy sześciu pracujących sesjach |
| Doczytywanie starszych tur | CZĘŚCIOWO | Po restarcie dochodzi od 220 do 1, treść nie rusza się bez przewijania. Zaraz po pierwszym otwarciu rozmowy z Claude kończy się na turze 181, P-1 |
| Cmd+A, Cmd+C kopiuje wszystkie tury | NIE DZIAŁA | 40 z 220, po restarcie 30 z 220. Po ręcznym przewinięciu do początku 220 z 220, P-1 |
| „Pracuje … s” | DZIAŁA | Liczy w nagłówku i w odpowiedzi |
| Kółka i buźki po przewinięciu listy | DZIAŁA | Kręcą się po powrocie (trzy kadry) |
| Terminal po szybkim przełączaniu | DZIAŁA | Treść jest, przyjmuje polecenia; Escape przerywa agenta |
| Przełączenie tej samej sesji terminal ↔ czat | NIESPRAWDZONE | Nie znaleziono takiego przełącznika, w szablonie ekranu też go nie ma, tak samo w 2.0.20. Zmiany w `mirror_open` i `mirror_interrupt` nie zostały więc sprawdzone |
| **Nowy czat** | | |
| Zgoda nad polem: Rozmowy, duży i niski kafelek, Start | DZIAŁA | We wszystkich czterech miejscach |
| Zezwól, Zawsze, Odrzuć | DZIAŁA | Dwie prośby naraz: odmowa trafiła do pierwszej, „zawsze” do drugiej |
| Pełne żądanie | DZIAŁA | Polecenie z 42 linii da się przewinąć do końca |
| Hamulec | DZIAŁA | Wypchnięcie tagu: karta „Hamulec” bez „Zawsze”. `git push origin main` dostał zwykłą kartę z „Zawsze”; tak opisuje to `SAFETY_BRAKE.md` |
| Plan, kroki, trzech pomocników, kontekst, kondensacja | DZIAŁA | Stan na żywo i na końcu; kontekst 14% → 5% |
| Kopiuj, cytat, „Nowa rozmowa stąd” | DZIAŁA | Po cytacie trzeba kliknąć pole, P-5 |
| Kolejka, Stop | DZIAŁA | Dwie wiadomości, każda raz i w kolejności |
| Jasny i ciemny motyw | DZIAŁA | „Obsydian” i „Papier” |
| **Przeniesione z głównego wątku** | | |
| Układ i Opcje po restarcie | DZIAŁA | Karty, motyw, przełącznik powiadomień, rozmiar okna |
| Plik: otwarcie, zapis, edytor, Finder | DZIAŁA | Zapis potwierdzony na dysku |
| Link zewnętrzny, gałęzie, nowy projekt | DZIAŁA | Chrome otworzył stronę, git jest na nowej gałęzi, projekt ma repozytorium i sesję |
| Escape zatrzymuje pracę | CZĘŚCIOWO | W terminalu tak. W zwykłym czacie Escape nic nie przerywa, działa przycisk Stop; tak jest w kodzie |
| **Makiety** | DZIAŁA | „Anuluj makietę”, filtr „Anulowane”, „Przywróć”. Liczniki 2 → 1 → 0 → 1 na ekranie, dzwonku i ikonie. Filtr bywa zasłonięty, P-4 |
| **Reszta aplikacji** | DZIAŁA | 13 zakładek Opcji i 13 innych ekranów bez błędu. Sprawdzono otwarcie, nie każdą funkcję |
| **Aktualizacja starego profilu** | DZIAŁA | Profil z 2.0.19 z 54 sesjami otworzył się w całości, 4 stare rozmowy kliknięte |

## Płynność

Sześć czatów pisało bez przerwy, po minucie na pomiar. Procesor jako procent jednego rdzenia.

| Widok | Wersja | Okno (WebContent) | Desk | GPU | Pamięć okna |
| --- | --- | --- | --- | --- | --- |
| Jedna sesja | 2.0.20 | 40,7% | 11,5% | 12,9% | 343 MB |
| Jedna sesja | nowa | **25,0%** | 9,6% | 11,7% | 278 MB |
| Siatka | 2.0.20 | 92,4% | 8,1% | 11,4% | 515 MB |
| Siatka | nowa | **38,7%** | 7,9% | 7,0% | 407 MB |

To pojedyncze pomiary. Siatki nie były identyczne: w 2.0.20 był jeden projekt (8 sesji), w nowej dwa (10 sesji) i niższe kafelki. W 2.0.20 siatkę mierzono po restarcie, na dłuższych rozmowach. Różnicy w siatce nie należy więc brać co do procenta.

**Czujnik zacięć**, cała próba w nowej wersji: 10 prawdziwych wpisów, wszystkie `window`, żadnego `main` ani `command`.

| Kiedy | Ile | Długość |
| --- | --- | --- |
| Dwie serie 9 kliknięć po sesjach bez żadnej przerwy | 8 | 344–1128 ms |
| Otwarcie okna wyboru pliku | 1 | 608 ms |
| Podczas przewijania długiej rozmowy | 1 | 334 ms |

Klikanie co 0,15 s i pisanie nie dały żadnego wpisu. Sztuczne zatrzymanie procesu okna na 2 s zostało zanotowane (1365 ms, `tick`). Nowych raportów awarii nie ma.

## Błędy

Wszystkie są też w 2.0.20, sprawdzone tymi samymi krokami.

### P-1. Z długiej rozmowy widać i kopiuje się tylko część — PRZESZKADZA
- Kroki: Start → rozmowa Claude z 220 turami → kliknij treść → Cmd+A, Cmd+C.
- Miało być: 220 pytań. Jest: 40 (od 181). Po restarcie Deska: 30 (od 191). Nic nie mówi, że reszty brakuje.
- Zaraz po pierwszym otwarciu nie da się też przewinąć wyżej niż tura 181, a nad nią stoi „Start w …”. Na dysku jest całość; po restarcie przewijanie działa.
- Jak często: kopiowanie 2 z 2, brak starszych tur 2 z 2; w 2.0.20 po 1 z 1.
- Prawdopodobna przyczyna: `apps/desktop/src/components/chat/chat.logic.ts:616` bierze tylko tury już wczytane i nie pyta o resztę z dysku (`hasMoreHistory`). Brak przewijania: po pierwszym imporcie okno nie wie o starszych turach (`apps/desktop/src/lib/keptChats.ts`), to hipoteza.
- Przy okazji: pierwsze otwarcie zostawia w `chat-history` pusty folder `….corrupt-<czas>` (3 z 3, także 2.0.20).
- Zrzuty: `01-poczatek-na-turze-181.jpg`, `02-to-samo-w-2020.jpg`.

### P-2. Enter w menu „@” wysyła niedokończoną wiadomość — PRZESZKADZA
- Kroki: wpisz „zobacz @not”, menu pokazuje `notatka.txt` → Enter.
- Miało być: plik wstawiony, jak w menu „/”. Jest: agent dostaje „zobacz @not”. Strzałka w dół nic nie wybiera, a menu zasłania pisany tekst.
- Jak często: 2 z 2, w 2.0.20 1 z 1. Zrzut: `03-malpa-enter-wysyla-surowe.jpg`.

### P-3. Po powrocie do sesji kursor stoi na początku szkicu — PRZESZKADZA
- Kroki: wpisz szkic → inna sesja → wróć → pisz dalej.
- Miało być: dopisek na końcu. Jest: przed szkicem („po szybkim przelaczaniuSZKIC alfa…”). Po restarcie kursor też stoi na początku.
- Jak często: 2 z 2, w 2.0.20 1 z 1. Zrzut: `04-dopisek-przed-szkicem.jpg`.

### P-4. Pasek „Czeka: N” zasłania filtry makiet — PRZESZKADZA
- Kroki: jedna makieta czeka na ocenę → Makiety → chcesz kliknąć „Zaakceptowane” albo „Anulowane”.
- Jest: pasek leży na filtrach i wyborze projektu, nie da się go zamknąć. Panel powiadomień odsłania je, ale pierwszy klik tylko zamyka panel. Nowy filtr „Anulowane” jest więc niedostępny myszą, dopóki coś czeka.
- Jak często: za każdym razem; w 2.0.20 karty zasłaniają te same filtry. Zrzut: `05-pasek-czeka-zaslania-filtry.jpg`.

### P-5. Drobne — DROBNE
- Po „Odpowiedz cytatem” pole nie dostaje klawiatury, tekst przepada, a Escape przenosi wtedy na Start.
- Przyciski mają dwa dymki naraz, Deska i systemowy (`10-dwa-dymki.jpg`).
- „Zawsze” pokazuje surowy zapis `[{"ruleContent":"ls:*",…}]`. Porównania z 2.0.20 nie robiono.
- Przy 9 kliknięciach bez przerwy dwie sesje zamieniły się miejscami (2 z 2); przy przerwie 0,15 s nie. Kod przeciągania jest ten sam co w 2.0.20, ale w krótszej próbie 2.0.20 tego nie było.

## Wersja 22860663 (nowy wygląd Sesji): NIESPRAWDZONA

29.12.2026, 00:20–01:35. Paczka `wersja-2/Desk-Dev-22860663.zip` nie trafiła do maszyny. OSMates pyta człowieka przy Macu o zgodę na kopiowanie z folderu `wersja-2`, a przez ponad godzinę nikt nie odpowiedział. Paczki nie przełożono do folderu z wcześniejszą zgodą, bo byłoby to obejście pytania.

Niesprawdzone są więc wszystkie trzy dodatkowe punkty („Czeka na Ciebie”, przeciąganie i układ, kolory) oraz powtórka Sesji i pisania. Wyniki wyżej dotyczą `93026b4b` i nie obejmują nowego wyglądu Sesji.

W czasie czekania sprawdzono na `93026b4b` rzeczy spoza Sesji. Doszły dwa błędy:

### P-6. Rozmowa tymczasowa pomija „Pytaj o zgodę” i działa w YOLO — PRZESZKADZA, dotyczy bezpieczeństwa
- Kroki: uprawnienia „Pytaj o zgodę” → Rozmowy → „Tymczasowa” → agent chce uruchomić `rm plik`.
- Miało być: karta zgody. Jest: polecenie dostaje zgodę samo, a pod polem stoi „YOLO”. Zwykła „Nowa rozmowa” obok ma „Pytaj o zgodę”.
- Jak często: 2 z 2 (agent był udawany, żaden plik nie zniknął; zgoda jest w jego dzienniku).
- Przyczyna w kodzie: `apps/desktop/src/routes/rozmowa.tsx:104` nie podaje `perm`, więc wchodzi wartość domyślna z `chatStore.ts:1073`. Ta sama linia jest w 2.0.20 i w `7b96fd25`; w 2.0.20 nie klikano.
- Zrzut: `12-tymczasowa-yolo-rm.jpg`.

### P-7. Autokorekta zmienia polecenia powłoki po „!” — PRZESZKADZA
- Kroki: w polu czatu `! echo zrodlo bardoz jutor` → Enter.
- Miało być: polecenie bez zmian. Jest: wykonało się `echo źródło bardzo jutro`. Z nazwą pliku trafiłoby w inny plik.
- Jak często: 2 z 2. `apps/desktop/src/lib/autocorrect.ts` nie ma wyjątku dla „!”, w 2.0.20 też nie; w 2.0.20 nie klikano.

Działa poza tym: „!” pokazuje wynik i kod wyjścia, rozmowa tymczasowa odpowiada i ma przycisk „Zachowaj”.

### P-8. Zamknięcie długiej rozmowy „×” kasuje jej zapis w Desku, a ⌘⇧T otwiera pustą — BLOKUJE
Próba 29.12.2026, 07:38–07:48, Desk Dev `93026b4b`, osobny profil, rozmowy po 220 tur, tmux, udawany `claude`.

- Kroki: kafelek w Sesjach z długą, bezczynną rozmową (w projekcie jest jeszcze jedna sesja) → „×” na karcie → ⌘⇧T.
- Miało być: cała rozmowa. Jest: „Od czego zaczynamy?”, bez ostrzeżenia. Desk pisze przy tym „Przywrócono sesję”.
- **Jak często: przy zamykaniu jednej pełnej, bezczynnej rozmowy zapis zniknął 8 razy na 8.** W 2.0.20 widziane raz na jedną próbę; folder tej rozmowy też jest tam pusty.

| Nr | Wariant | Po przywróceniu | Plik w `chat-history` |
| --- | --- | --- | --- |
| 1 | Eps, od razu | pusta, także po 6 s i po przełączeniu sesji | był: 221 pytań; po zamknięciu: brak, bez kopii |
| 2 | Eps z poleceniem „!”, od razu | pusta, **także po restarcie Deska** | brak |
| 3 | Eps, po minucie | pusta | brak już w chwili zamknięcia |
| 4 | Eps, w trakcie odpowiedzi agenta (z pytaniem „Zakończyć?”) | cała od razu | cały, 224 pytania |
| 5 | Eps, po 4 s | pusta | brak |
| 6 | Beta, zamknięta razem z Eps (w pliku 40 pytań) | cała od razu | bez zmian, ten sam skrót treści |
| 7 | Eps, zamknięta razem z Betą | cała od razu | bez zmian, 225 pytań |
| 8, 10 | Delta, po 3 s | pusta, 2 z 2 | brak, 2 z 2 |
| 9, 11 | ta sama Delta, już pusta, zamknięta i przywrócona drugi raz | cała, odczytana z pliku Claude, 2 z 2 | odbudowany |
| 12 | Delta, restart Deska między „×” a ⌘⇧T | pusta | brak |
| 13 | Eps z poleceniem „!”, otwarta z Historii sesji | wraca, odczytana z pliku Claude | zniknął przy zamknięciu; po otwarciu 40 z 225 pytań, reszty nie doczytywano |
| 14 | Rozmowy, „×” na karcie, potem klik na liście | cała od razu; ⌘⇧T mówi „Nie ma czego przywrócić” | bez zmian |

**Czy nowa wiadomość nadpisuje starą treść?** Nie w tej próbie, bo starego pliku już nie ma. Desk zapisuje nową turę i dociąga resztę z pliku samego Claude (222 pytania na 222). Na ekranie stare tury pokazały się dopiero po restarcie. Plik Claude był cały przez całą próbę.

**Co ginie na zawsze:** wszystko, czego nie ma w pliku agenta. Polecenia „!” z wynikami przepadły 2 z 2. Agentów innych niż Claude nie sprawdzano; tam ratunek zależy od tego, czy Desk umie odczytać ich zapis.

**Przyczyna, potwierdzona śladem z dysku:** wyścig. `snapshotForClose` (`apps/desktop/src/lib/keptChats.ts:889`) w tle zapisuje rozmowę, a potem kopiuje ją do `closed:…`, ale nikt na to nie czeka. `killSession` (`apps/desktop/src/state/deskContext.tsx:767`) woła `forgetTileChat`, które kasuje oryginał.

- Próba nieudana: zapis w 1136–1171 ms, kasowanie w 1220 ms, kopii nie było nigdy. W innych kasowanie przyszło 17 ms po ostatnim zapisie.
- Próba udana: kopia gotowa 45–47 ms przed kasowaniem.

Kod jest od `353ddb80`, czyli od 2.0.19. `7b96fd25` nic w nim nie zmienia. Na szybszym lub wolniejszym Macu częstość może być inna.

**Do obejścia, zanim będzie naprawa:** otworzyć rozmowę z Historii sesji albo zamknąć pustą i przywrócić jeszcze raz.

Zrzuty: `13-p8-pusta-po-przywroceniu.jpg`, `14-p8-pusta-po-restarcie.jpg`, `15-p8-pusta-w-2020.jpg`, `16-p8-z-historii-wraca.jpg`.

Przy okazji: „Nowa rozmowa stąd” z rozmowy o 225 pytaniach zabrała 28 ostatnich (1 raz).

## Głośnik przy bezczynnym Desku

`pmset -g assertions`, 29.12.2026 ok. 01:47, Desk na ekranie Start, nic nie gra.

| Wersja | Wpis `coreaudiod` („audio-in audio-out”) |
| --- | --- |
| Bez Deska | nie ma |
| 2.0.20 | jest, od ok. 3 s po starcie; trzyma go `com.apple.WebKit.GPU`. Po zamknięciu Deska znika |
| `93026b4b` | jest tak samo; po 10 min 34 s bezczynności nadal trwa |
| `22860663` | NIESPRAWDZONE, paczka nie trafiła do maszyny |

Wpis nie pozwala Macowi zasnąć samemu. Naprawa `98e8df58` weszła już po paczce `22860663`, więc należy się go w niej spodziewać.

## Przed wydaniem

- Gałąź `merge/desk2-2.0.21` jest już na `7b96fd25`, dalej niż paczka. Są tam poprawki do P-1 i P-2 (`8c991e5c`, `4ac05926`), dźwięku i tmux oraz przygotowanie numeru 2.0.21. Nie były próbowane na żywo. Do próby najlepiej zbudować paczkę z ostatniego commita, bo to on ma być wydany.

- Aplikacja przedstawia się jako **2.0.20**, a „Co nowego” kończy się na 2.0.20. Trzeba podnieść numer i dodać wpis.
- Nie sprawdzano prawdziwego konta Claude, innych agentów, głosu ani telefonu.

## Maszyna po próbie

**Stan na 29.12, 07:50:** włączona, Desk zamknięty, środowisko próby ustawione, profil testera odłożony w `/Users/Shared/proba-2021/odlozone`, dane z 2.0.20 w `/Users/Shared/proba-2021/dane-2020`. Poniżej stan po pierwszej turze.

Zatrzymana. Profil testera, jego rozmowy i prawdziwy `claude` wróciły na miejsce, projekty próbne i 2.0.20 są usunięte. W `/Applications` jest Desk Dev z tej próby, poprzedni leży w `/Users/Shared/odlozone/Desk Dev 2.0.19.app`. Udawany agent: `/Volumes/agents/build/proba-2021-mac/narzedzia/claude.js`; wskazanego w zleceniu folderu `proba-evening` nie było.
