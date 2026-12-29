# Próba na żywo Deska 2.0.21 na Windowsie

29.12.2026, od 10:41. Maszyna OSMates „Desk Windows” (Windows 11 Pro 26H2, ARM, 4 rdzenie, 8 GB, bez internetu). Instalatory x64 z `8a83d68f`, sumy SHA-256 zgodne ze zleceniem. Desk działa przez emulację, więc liczby służą tylko do porównania 2.0.20 z 2.0.21. Agentem był udawany `claude.exe`, żadnego konta nie użyto.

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

