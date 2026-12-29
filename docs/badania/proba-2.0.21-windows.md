# Próba na żywo Deska 2.0.21 na Windowsie

29.12.2026, od 10:41. Maszyna OSMates „Desk Windows” (Windows 11 Pro 26H2, ARM, 4 rdzenie, 8 GB, do 11:19 bez internetu). Instalatory x64 z `8a83d68f`, sumy SHA-256 zgodne ze zleceniem. Desk działa przez emulację, więc liczby służą tylko do porównania 2.0.20 z 2.0.21. Agentem był udawany `claude.exe`, żadnego konta nie użyto.

## Końcowa paczka `9a9a2ca8`: WYDAĆ

29.12.2026, 11:52–12:09, ta sama maszyna, z internetem. Instalator SHA-256 `4ae90c1e…3431`, zgodny z plikiem na Macu. Udawany `claude`, żadnego konta nie użyto.

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| Instalacja na `8a83d68f`, po zamknięciu Deska | DZIAŁA | „Add/Reinstall components”, potem „Run Desk 2” otwiera Deska |
| Instalacja przy otwartym Desku | NIE DZIAŁA, jak w 2.0.20 | 2 z 2: „Insufficient permissions to close Desk 2, please close it and try again”. Nic nie podmienia, Desk działa dalej. Instalator 2.0.20 na tej samej maszynie: to samo (1 z 1) |
| Sesje i szkice | DZIAŁA | 8 z 8 sesji, szkice w „Koszyk żółty” i Alfie |
| P-14 na samym Windowsie | DZIAŁA | Własna nazwa „Koszyk żółty” i pozostałe nazwy są po aktualizacji i po kolejnym uruchomieniu Deska. Widoku z Maca nie oglądano |
| Nowa sesja, wiadomość, odpowiedź | DZIAŁA | „Gotowe #1: Koncowa sesja proba” |
| Zmiana sesji ze szkicem | DZIAŁA | Szkic wraca, kursor na końcu, dopisek na miejscu; jest też po restarcie Deska |
| Autokorekta i Ctrl+Z | DZIAŁA | „robie wiec ” → „robie więc ” → Ctrl+Z → „robie wiec ” → „robie wiec dalej pisze”. „robie” nie jest poprawiane |
| „Zdalnie i telefon” | DZIAŁA | Kod z odliczaniem. Sparowany wcześniej „Desk Mac” połączył się sam: „połączony teraz, przez przekaźnik” |
| Zamknięcie Deska | DZIAŁA | 2 z 2: zero procesów `desk` i `claude` |
| Zacięcia i awarie | BRAK | `stalls.jsonl` nie powstał, brak zdarzeń błędów w Windowsie |

Powód oceny: wszystko, co zmieniło się od `8a83d68f` i dało się tu sprawdzić, działa. Nowych usterek wobec 2.0.20 nie znaleziono.

Dwie rzeczy na później, obie są już w 2.0.20:

- **D-5.** Instalator nie umie zamknąć otwartego Deska (wyżej). Aktualizacji z wnętrza Deska nie sprawdzono, więc nie wiadomo, czy jej to dotyczy.
- **D-6.** Po starcie przez kilka do ok. 20 sekund widać „Nie ma tu jeszcze żadnej sesji” albo tylko część sesji i kartę „Przerwane sesje (9)” z przyciskiem „Odrzuć wszystkie”. Potem sesje wracają, a karta znika sama. Co się stanie po kliknięciu w tym czasie, nie sprawdzano. Kod karty i zapisu sesji jest taki sam jak w 2.0.20.

Stan maszyny: włączona, Desk `9a9a2ca8` działa, 9 sesji. Kopia profilu sprzed instalacji: `C:\build\proba-2021\dane-8a83d68f`. Dalsze części opisują paczkę `8a83d68f`.

## Ocena paczki `8a83d68f`: WYDAĆ dla Windowsa, pod warunkiem próby Mac → Windows

Nie znaleziono błędu blokującego, utraty danych ani pogorszenia wobec 2.0.20. Aktualizacja zachowuje dane, a wszystkie sprawdzone punkty Sesji, czatu, terminala i zamykania działają. Warunek: pierwsza pozycja „Co nowego” obiecuje pracę na drugim komputerze, a tej drogi na Windowsie ta próba nie obejmuje. Sprawdza ją sesja `proba-koncowa-79`.

**Nie sprawdzono:** pracy z Maca na Windowsie, telefonu, przekaźnika, aktualizacji z wnętrza Deska, „Run Desk 2” w instalatorze, komputera z procesorem x64 (tu emulacja na ARM), prawdziwego konta Claude i innych agentów, głosu, Ctrl+Shift+7–9, hamulca i pytań z odpowiedziami, „Czeka na Ciebie” ze zwiniętego projektu, powrotu zdalnego dostępu po restarcie, gdy Desk otwiera się na innym ekranie niż „Zdalnie i telefon”, pakietu MSI.

## Wyniki

### 1. Aktualizacja 2.0.20 → 2.0.21

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| Instalator na wierzch, droga domyślna („Uninstall before installing”) | DZIAŁA | `desk.exe` 2.0.21; „Delete the application data” jest domyślnie odznaczone |
| Start na danych z 2.0.20 | DZIAŁA | Projekt `sklep`, 4 sesje (2 czaty, terminal, długa rozmowa Alfa) w tej samej kolejności, treść rozmów na ekranie |
| Szkic | DZIAŁA | „SZKIC z wersji 2020 zażółć” w polu, kursor na końcu |
| Ustawienia | DZIAŁA | Motyw „Bursztyn”, „Pytaj o zgodę” |
| „Co nowego” | DZIAŁA | „1 nowa wersja” w menu, „Co zmieniło się w wersji 2.0.21”, 5 pozycji |
| „Run Desk 2” na końcu instalatora | NIE SPRAWDZONE | Desk nie wstał w ciągu 50 s, w 2.0.20 tak samo. W dzienniku Defender nie może połączyć się z serwerem Microsoftu (maszyna bez internetu), działa też `smartscreen.exe`. Skrót na pulpicie otwiera Deska od razu |

### 2. Sesje

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| Nazwy na kartach i w drzewie | DZIAŁA | W 2.0.20 na kartach stał sam skrót „Ctrl+Shift+1”; teraz stoi nazwa, skrót jest w dymku. W drzewie skrót ustępuje, gdy brakuje miejsca |
| Ctrl+Shift+1–6 | DZIAŁA | Numery idą za kolejnością po przeciągnięciu. 7–9 nie sprawdzano |
| „Czeka na Ciebie” | DZIAŁA | Nazwa, projekt, czas i pytanie; klik otwiera sesję, po odpowiedzi znika. W wąskim oknie liczba stoi na przycisku drzewa |
| Przeciąganie | DZIAŁA | W drzewie i na pasku kart, po 1 razie |
| Wąskie okno (ok. 640 px) | DZIAŁA | Zgoda z długim poleceniem i pole mieszczą się, drzewo się wysuwa |
| Jasny i ciemny motyw | DZIAŁA | „Papier” i „Bursztyn” |
| Nowy worktree | DZIAŁA | Gałąź, folder i sesja powstały |

### 3. Czat

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| Wysłanie i zatrzymanie | DZIAŁA | Agent dostał `interrupt`, w rozmowie „Przerwano” |
| Zezwól, Zawsze, Odrzuć i pisanie zaraz po kliknięciu | DZIAŁA | 3 z 3: odpowiedzi w dzienniku agenta (`allow`, `allow` z regułą `ls:*`, `deny`), tekst pisany od razu jest w polu |
| „@not” i Enter | DZIAŁA | Wstawia `@notatka.txt`, dalszy tekst za nazwą, nic się nie wysyła |
| „!” z poleceniem | DZIAŁA | `echo zrodlo bardoz jutor > zrodlo-jutor.txt`: nazwa pliku i słowa bez poprawek, kod 0 |
| Kopiowanie długiej rozmowy | DZIAŁA | Alfa i Beta (Beta zaraz po pierwszym otwarciu z Historii): po 220 z 220 pytań, dymek „Skopiowano całą rozmowę. Wiadomości: 440.” |
| Zamknięcie karty i przywrócenie | DZIAŁA | Beta: ten sam skrót SHA-256 treści przed i po. Sesja z „!”: wróciła razem z poleceniem. Skrót na Windowsie to **Ctrl+Shift+Alt+T**; Ctrl+Shift+T otwiera terminal |
| Cytat | DZIAŁA | Tekst pisany bez klikania pola trafia pod cytat |
| Polskie znaki, AltGr | DZIAŁA | Prawy Alt: `ąćęłńóśźż€`, z Shiftem `ĄĆĘŁŃÓŚŹŻ`; żaden skrót Deska się nie włączył |
| Klik w inne pole po literówce | DZIAŁA | „Nowy worktree”: „…na galezi” → klik w „Gałąź bazowa” → tekst jest we właściwym polu |
| Pisanie w długiej rozmowie, gdy pracują inni | DZIAŁA | Dwa czaty i `ping -t` w tle, 137 znaków, 6 przełączeń co 0,3 s, dopisek: nic nie zginęło |

### 4. Terminal i zamykanie

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| Terminal (ConPTY) | DZIAŁA | Polecenia, polskie znaki, kolory, 200 wierszy, Ctrl+C przerywa `ping -t`; tak samo jak w 2.0.20 |
| Zamknięcie Deska | DZIAŁA | Przy działającym `ping -t` i dwóch pracujących agentach: po 4 s nie ma `desk`, `claude`, `ping`, `git` ani okien Deska. Jeden `conhost.exe` zniknął chwilę później |
| Powrót po zamknięciu w trakcie pracy | DZIAŁA | Przerwany agent dostał polecenie dokończenia, jest powiadomienie „Po restarcie Deska”. Druga przerwana sesja nie została wznowiona, bo pomiar startu zabijał Deska chwilę po uruchomieniu; Desk podał ten powód |
| Ponowne uruchomienie Windowsa | DZIAŁA | 6 sesji, oba szkice, rozmowa Alfa 220 z 220, zdalny dostęp włączony (Desk otworzył się na „Zdalnie i telefon”) |

### 5. Zdalnie i telefon, „Twoje komputery”

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| „Pokaż kod” | DZIAŁA | Kod `desk://pair/…` po paru sekundach, „Kopiuj” wkłada go do schowka, zdalny dostęp włącza się („P2P działa”) |
| Wygaśnięcie kodu | DZIAŁA | Po 5 minutach kod znika, stoi „Kod wygasł.” i przycisk „Pokaż nowy kod”. Użycia wygasłego kodu z drugiego komputera nie sprawdzano |
| Błędny kod w „Połącz komputer” | DZIAŁA | „To nie jest kod z Deska. Skopiuj go jeszcze raz.” |
| Praca z Maca na Windowsie | NIE SPRAWDZONE | Należy do drugiej sesji. O 11:09 Windows (192.168.68.3) nie widział „Desk Mac” (192.168.64.7) ani internetu, po restarcie maszyny o 11:19 internet działa (`curl https://example.com`: 200), bezpośrednio maszyny nadal się nie widzą |

### 6. Porównanie z 2.0.20

Ten sam skrypt i rozmiar okna. Procent dotyczy jednego rdzenia. 2.0.20 miało 4 sesje, 2.0.21 sześć, więc drobnych różnic nie należy brać dosłownie.

| Pomiar | 2.0.20 | 2.0.21 |
| --- | --- | --- |
| Okno po starcie (kolejne starty) | 0,32 / 0,14 / 0,15 s | 0,15 / 0,12 / 0,12 s |
| Spokój po starcie | 4,2 / 1,9 / 1,9 s | 1,9 / 2,0 / 2,0 s |
| Bezczynność, Desk / okno | 1,6% / 2,0% (25 s) | 2,9% / 2,1% (25 s); 3,2% / 4,1% (60 s, włączony zdalny dostęp, odliczanie kodu na ekranie) |
| 20 zmian sesji w 18 s, okno | 37,9% | 41,1% (wąskie okno), 50,6% (na ekranie wisiała podpowiedź Windowsa i powiadomienie), 39,5% |
| Pamięć w bezczynności, Desk / okno | 149 / 490 MB | 93 / 455 MB |
| Wpisy w `stalls.jsonl` | brak | brak, także przy pisaniu; plik nie powstał |
| Awarie | brak | brak |

Start i zmiana sesji są takie same, przyspieszenia zmiany sesji na tej maszynie nie widać. Pisania przy pracujących agentach w 2.0.20 nie mierzono (w 2.0.21: okno 94%, Desk 5,8% przy dwóch agentach, pisaniu i przełączaniu).

## Drobne, nie blokują

- **D-1.** Rozmowa otwarta z Historii: jej karta bywa ucięta, „×” jest poza paskiem (1 z 1). Ponowne wybranie sesji przewija pasek. Po zwężeniu okna wybrana karta też może zostać poza widokiem. W 2.0.20 nie sprawdzano.
- **D-2.** Zwykłe kółko myszy nie przewija paska kart, tylko przewijanie w bok. Większość myszy na Windowsie tego nie ma. W 2.0.20 nie sprawdzano.
- **D-3.** W oknie o wysokości ok. 710 px menu „Więcej” wychodzi górą poza okno: „Pliki i podgląd” jest ucięte i menu się nie przewija. W 2.0.20 nie sprawdzano.
- **D-4.** Każda sesja w czacie uruchamia też drugiego `claude` w ukrytym terminalu, po restarcie dla wszystkich czatów naraz. W 2.0.20 jest tak samo. Przy prawdziwym agencie to zbędna pamięć.
- Instalator jest po angielsku, a „Co nowego” nie mówi, że na Windowsie zamkniętą kartę przywraca Ctrl+Shift+Alt+T.

## Stan maszyny

Włączona. O 11:18, za zgodą właściciela, raz wyłączona normalnie i włączona, żeby wróciła sieć; bez cofania. Adres 192.168.65.3. Desk 2.0.21 działa, z włączonym zdalnym dostępem, projektem `sklep` (`C:\build\proba-2021\sklep`) i 6 sesjami. Folderów i programów spoza Deska nie ruszano.

Odłożone, nie skasowane, w `C:\build\proba-2021\odlozone`: stary profil Deska (2.0.16), `.claude`, `.claude.json` i prawdziwy `claude.exe`. W ich miejscu stoją dane próby i udawany agent. Po obu próbach przywraca je `C:\build\proba-2021\narzedzia\przywroc.ps1` (najpierw zamknąć Deska; skrypt nie był uruchamiany). Kopia danych z 2.0.20: `C:\build\proba-2021\dane-2020`. Poprzednio zainstalowany Desk 2.0.16 został zastąpiony.
