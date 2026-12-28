# Pomiar wydanego Desk 2.0.20 na Linuksie i Windows

28.12.2026. Pytanie właściciela: „sprawdź, czy są jakieś wycieki na windowsie i linuxie”.

## Odpowiedź

- **Linux: jest jeden potwierdzony, mały wyciek.** Główny proces Deska nie oddaje pamięci po każdym naciśnięciu klawisza (X11). Jest w bibliotece `tao`, nie w kodzie Deska. Procesy, pliki i wątki nie przybywają.
- **Windows: nie sprawdzono.** Maszynę „Desk Windows” przez cały czas trzymała inna sesja (projekt mmcad).
- Zamknięcie sesji nie zostawia procesów. Po zamknięciu Deska zostają tylko tmux i otwarte w nim terminale. To zamierzone: sesje mają przetrwać zamknięcie.

## Gdzie i jak mierzono

**Maszyna inna niż w zleceniu.** „Desk Linux” w OSMates to ARM (`aarch64`), a wydanie 2.0.20 ma dla Linuksa tylko paczki `amd64`, więc paczki z wydania nie da się tam uruchomić natywnie. Budowanie wersji ARM w tej maszynie obciążyłoby procesor Maca i nie byłoby pomiarem wydanego pliku. Maszynę uruchomiono bez okna, sprawdzono architekturę i zatrzymano.

Zamiast tego: **dokładnie wydana paczka** `Desk.2_2.0.20_amd64.deb` (SHA-256 `1e3f2371…9bde`, zgodna z wydaniem) na maszynie x86-64 w Google Colab: Ubuntu 24.04, 2 rdzenie, 12 GB, bez karty graficznej, ekran wirtualny Xvfb 1600×1000, openbox, X11. Zwykłe konto bez uprawnień administratora, 6 zmyślonych repozytoriów, żadnych kont ani danych właściciela.

- Procesor i pamięć: `/proc` przez `psutil`, okno 30 s. „Pamięć własna” to USS, czyli to, co zniknęłoby razem z procesem.
- Nowe procesy: `strace` na procesie `desk` i jego dzieciach przez 30 s w spoczynku, liczone udane `execve`.
- Obciążenie: 42 minuty, 1044 kroki. Krok to przełączenie sesji, wpisanie polecenia i Enter, co 30 kroków wejście na Start i Rozmowy. Próbka co minutę.
- Potem osobne próby: bezczynność, samo przełączanie, samo pisanie, sama zmiana ekranów.
- Na końcu ten sam plik aplikacji pod `heaptrack`, który pokazuje, kto nie zwolnił pamięci.

## Liczby

| W spoczynku | 0 terminali | 6 terminali, początek | 6 terminali, po 44 min | Różnica |
|---|---|---|---|---|
| Procesy użytkownika (z pomocniczymi pulpitu) | 13 | 26 | 26 | 0 |
| Zombie | 0 | 0 | 0 | 0 |
| Nowe procesy na sekundę | 1,5 | 2,5 | 2,8 | bez zmian* |
| `desk`: pamięć RSS / własna, MB | 213 / 97 | 215 / 99 | 231 / 115 | **+16** |
| `desk`: procesor | 0,3% | 0,6% | 1,2% | +0,6 |
| `desk`: otwarte pliki | 51 | 69 | 69 | 0 |
| `desk`: wątki | 46 | 54 | 54 | 0 |
| Okno: pamięć RSS / własna, MB | 413 / 296 | 670 / 553 | 813 / 695 | +142, potem stoi |
| Okno: procesor | 4,6% | 5,4% | 23% | zob. niżej |
| Okno: otwarte pliki / wątki | 35 / 27 | 35 / 27 | 35 / 27 | 0 |

\* Różnica to okresowe sprawdzenie Antigravity (`agy --version`, `agy usage`), które trafiło w okno pomiaru.

Procent procesora liczony jest od jednego rdzenia. Podczas pisania i przełączania `desk` zużywał średnio 5%, a okno 104%. Prawie całość okna to rysowanie obrazu procesorem (`llvmpipe`), bo maszyna nie ma karty graficznej. Na zwykłym komputerze te liczby będą inne.

**Nowe procesy:** 2,5–2,8 na sekundę przy 6 terminalach. Dla porównania ze zlecenia: na Macu 28 przy 12 sesjach (2.0.18) i ok. 5,6 przy 15 (2.0.19). Inna liczba sesji i inny system, więc to porównanie orientacyjne. Skład przez 30 s: tmux 39, `ps` 19, `git status` 18 (6 projektów co 10 s), pozostałe pojedyncze.

**Okno:** pamięć własna rosła z 553 do ok. 690 MB przez pierwsze 17 minut, potem do końca wahała się między ok. 670 a 705 MB. Po zmianach ekranów spadła do 651 MB. Wycieku nie widać. Pomiar trwał 44 minuty, więc nie wyklucza bardzo wolnego wzrostu.

### Co powoduje wzrost w procesie `desk`

| Próba | Czas | Zmiana pamięci własnej na minutę |
|---|---|---|
| Bezczynność | 4 min | −67 KB |
| Samo przełączanie sesji (214 razy) | 4 min | +27 KB |
| **Samo pisanie (237 poleceń)** | 4 min | **+1622 KB** |
| Zmiana ekranów (63 razy) | 4 min | −163 KB |
| Bezczynność na końcu | 3 min | −56 KB |

### Zamykanie

| Co zamknięto | Co zostało |
|---|---|
| Desk bez terminali | nic |
| Sesja z działającym programem, dwoma procesami w tle i jednym przez `nohup` | nic, zniknęły wszystkie |
| Desk z 5 terminalami | serwer tmux i 5 powłok, zgodnie z projektem; `desk` i procesy okna zniknęły w 2 s |

Po ponownym uruchomieniu Desk znalazł te 5 sesji. Zniknięcia procesów po awarii Deska (`kill -9`) nie sprawdzono.

## Znalezione błędy

Linie w kodzie Deska dotyczą znacznika `v2.0.20`.

### 1. Wyciek przy każdym klawiszu (Linux, X11), potwierdzony

`tao` 0.37.2, `src/platform_impl/linux/device.rs:50`: wątek odbierający surowe zdarzenia klawiatury woła `XGetEventData` i nigdy `XFreeEventData`. `heaptrack`: 8175 niezwolnionych bloków po 104 bajty po wpisaniu ok. 4000 znaków, czyli dwa na znak (naciśnięcie i puszczenie). Wątek startuje zawsze pod X11 (`event_loop.rs:265`) i słucha całego ekranu, więc z kodu wynika, że liczą się też klawisze wpisane w innych programach. Tego osobno nie mierzono.

- Skala: ok. 0,2 KB na znak, czyli ok. 10 MB na 50 tys. znaków. Dokuczliwe dopiero po wielu dniach bez zamykania.
- W próbie pisania przybywało ok. 0,8 KB na znak. Pozostałych ok. 0,6 KB **nie przypisano** do konkretnego miejsca. Część pamięci wraca sama: po zakończeniu 42-minutowego obciążenia `desk` oddał ok. 10 MB.
- Poprawka: dodać `(xlib.XFreeEventData)(display, &mut xev)` po obsłużeniu zdarzenia, także przed `break`. Najnowsza pobrana wersja, 0.38.0, też tego nie ma, więc potrzebna jest łatka przez `[patch.crates-io]` w `apps/desktop/src-tauri/Cargo.toml` i zgłoszenie do autorów `tao`.

### 2. Dźwięk działa bez przerwy od startu, drobne

`apps/desktop/src/gestures/live.ts:68` woła `initSfx` przy starcie (`state/gestures.tsx:71`), a `gestures/sfx.ts:12` tworzy wtedy `AudioContext`, także gdy nikt nie używa gestów. Wątki `webaudioSrc` działają od świeżego startu i zużywają ok. 2% rdzenia, prawie połowę obciążenia okna w spoczynku. Związek z tą linią wynika z kodu, nie sprawdzono go wyłączeniem.

- Poprawka: tworzyć `AudioContext` przy pierwszym dźwięku, a po nim wołać `suspend()`.

### 3. Bez terminali Desk pyta tmux częściej, niż powinien, drobne

`apps/desktop/src-tauri/src/tmux.rs:211`: wspólna odpowiedź nie zapamiętuje błędu. Gdy nie ma żadnej sesji, serwer tmux nie działa, każde pytanie kończy się błędem i każda część Deska pyta osobno. Przez 30 s przy 0 terminali było 31 wywołań `list-sessions`, więcej niż przy 6 terminalach (26).

- Poprawka: w `ask_shared` (`tmux.rs:339`) zapamiętywać na te same 1,5 s także odpowiedź „nie ma serwera”, jako pustą listę.

### 4. Otwarta paleta poleceń obciąża procesor bez karty graficznej, do sprawdzenia

Paleta (Ctrl+Shift+P) otwarta i nieużywana: okno 128% rdzenia, z tego 123% to `llvmpipe`. Po zamknięciu ok. 5%. Prawdopodobna przyczyna to rozmycie tła liczone od nowa przy mignięciu kursora; nie potwierdzono. Dotyczy maszyn wirtualnych, zdalnych pulpitów i komputerów bez sterownika karty.

- Propozycja: na Linuksie bez akceleracji wyłączyć `backdrop-filter` pod oknami dialogowymi.

### Niewyjaśnione

Po 44 minutach okno w spoczynku zużywało 23% rdzenia zamiast 5%, też głównie przez `llvmpipe`. Po późniejszych próbach pisania i zmiany ekranów wróciło do ok. 5% i nie udało się tego powtórzyć, także z kursorem w terminalu.

## Czego ten pomiar nie obejmuje

- Windows w całości.
- Wayland (domyślny w Ubuntu), karta graficzna i ARM. Błąd 1 dotyczy X11.
- Prawdziwi agenci i rozmowy w czacie: były tylko zwykłe terminale.
- Praca dłuższa niż ok. 75 minut.
