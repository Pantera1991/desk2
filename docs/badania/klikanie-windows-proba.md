# Klikanie na polecenie: próba na żywo na Windowsie

29.12.2026, od 13:45. Maszyna OSMates „Desk Windows” (Windows 11 Pro 26H2, ARM, jeden ekran 200%, bez mikrofonu, konto zwykłe z UAC). Desk x64 działa przez emulację. Lista prób: `klikanie-przeglad.md`, część „Próby na żywo przed wydaniem”.

Paczki z tymczasowego workflow na gałęzi `test/klikanie-windows`, bez sekretów i bez wydawania:

| Paczka | Kod | SHA-256 | Testy `screen::` i `computer::` na Windowsie |
| --- | --- | --- | --- |
| 1 | `1e7e47f3` | `0ea939eb…dd25` | 85 z 85 |
| 2 | `e59fc237` | `e56aa4b7…28ac` | 85 z 85 |
| 3 | `ac3d823e` | `a14bd8d2…4e1f` | 85 z 85 |
| 4 | `ff1c2b71` | `a44c3d0b…b682` | 85 z 85 |

Dowodem są dziennik własnego okna próbnego (każde naciśnięcie i każda zmiana pola z godziną), zapis rozmowy w Desku i zrzuty. Bez mikrofonu polecenia były pisane w Desku. „Odczyt” znaczy, że zapytano wprost komendę Deska, która układa polecenie, bez klikania w kartę zgody.

**Ocena 29.12.2026, 16:55: NIE wchodzi do 2.0.22.** Paczka 4 (`ff1c2b71`, SHA-256 `a44c3d0b…b682`), Notatnik, zajęte wszystkie rdzenie: podczas wpisywania polskiego tekstu Notatnik otworzył „Zapisz jako”, a dalszy tekst poszedł w nazwę pliku. Litery z AltGr są wysyłane jako Ctrl+Alt+klawisz, a zajęty program odczytał samo Ctrl. Tak samo mogłyby zadziałać Ctrl+A, Ctrl+X albo Ctrl+Z, czyli można stracić czyjś tekst. Poprawka: nigdy nie wysyłać Ctrl ani Alt; takie znaki tylko jako znak Unicode, z przytrzymaniem i przerwą.

## Czego nie dało się sprawdzić

- Mówienie poleceń i dyktowanie głosem: maszyna nie ma mikrofonu.
- Dwa monitory i skalowanie 150%: maszyna ma jeden ekran, 200%. Przeliczanie ma tylko test w kodzie.
- Word, Bitwarden i KeePass: nie ma ich na maszynie.
- Windows 10 i komputer z procesorem x64.

## Wyniki

Kolumna „Paczka” mówi, na której paczce padł wynik. Puste miejsce w „Ostateczna” trzeba powtórzyć przed wydaniem.

| Nr | Próba | Wynik | Paczka | Ostateczna |
| --- | --- | --- | --- | --- |
| – | Opcje: „sterowanie” znajduje przełącznik, domyślnie wyłączony, „Wydaj polecenie” otwiera „Na żywo” | DZIAŁA | 1, 2 | |
| 1 | „kliknij Zapisz” po zgodzie | DZIAŁA: jedno naciśnięcie, 13:52:58 | 1 | |
| 1 | Polskie litery, zwykłe pole | DZIAŁA | 1 | |
| 1 | Polskie litery, Notatnik, spokojny procesor | DZIAŁA: 1540 z 1540 znaków, z „~” i „cudzysłowami”; Caps Lock 385 z 385 | 3 | |
| 1 | Polskie litery, Notatnik, zajęte wszystkie rdzenie | **NIE DZIAŁA**: w paczce 3 „$%” → „4”, w paczce 4 skrót zamiast litery i „Zapisz jako” | 3, 4 | |
| 2 | Pytanie z nazwą przycisku i okna, „Odrzuć” | DZIAŁA: w dzienniku nic | 1 | |
| 3 | „kliknij Usuń”: bez „Zawsze”, zmiana okna w trakcie pytania | DZIAŁA: po „tak” pyta drugi raz, nic nie naciska | 1 | |
| 4 | Pole hasła, program i Edge | DZIAŁA: odmowa | 1 | |
| 4 | Przejście do pola hasła w trakcie pisania | DZIAŁA: 0 znaków w haśle, stop po 0,2 s | 2 | |
| 4 | Okno poświadczeń Windows (odczyt i dyktowanie) | DZIAŁA: odmowa | 2 | |
| 5 | Terminal i Ustawienia (odczyt) | DZIAŁA: okno nie jest czytane | 1 | |
| 6 | Menedżer zadań jako administrator (odczyt) | DZIAŁA: odmowa | 1 | |
| 6 | UAC i ekran blokady, po 4 próby w 12 s (odczyt i dyktowanie) | DZIAŁA: odmowa | 1 | |
| 6 | Desk uruchomiony jako administrator wobec okna administratora | nie sprawdzono, zakaz dopisany po próbach | | |
| 7 | Esc Esc, gdy na wierzchu jest Notatnik | DZIAŁA: 13 z 1200 znaków, nowe polecenie potem działa | 2 | |
| 8 | Ruch myszą tuż po poleceniu | DZIAŁA: pauza, sam powrót, polecenie wykonane | 2 | |
| 8 | Ruch myszą w środku jednego kroku | Nie przerywa pisania, tak samo jak w kodzie dla macOS; zatrzymuje Esc Esc | 2 | |
| 10 | Zawieszony program | DZIAŁA: odpowiedź po 1,5 s, nic nie naciśnięto | 1 | |
| 11 | Zamienione przyciski myszy | DZIAŁA: lewy zostaje lewym | 2 | |
| 12 | „zaznacz” na zaznaczonym polu | DZIAŁA: „Już tak jest” | 1 | |
| 13 | Przycisk otwierający pytanie | DZIAŁA: jedno okno | 1 | |
| 14 | Tekst dyktowania do Terminala (komenda, bez mowy) | DZIAŁA | 3 | |
| 14 | Tekst dyktowania do Edge; pierwsze polecenie po otwarciu Edge | nie sprawdzono | | |
| – | Karta zgody sama przewija się na ekran | nie sprawdzono, w paczce 2 była pod krawędzią | | |

## Co wiadomo o pisaniu w Notatniku Windows 11

Pomiary osobnym programem przy zajętych wszystkich rdzeniach:

- Znaki Unicode wysłane jeden po drugim: Notatnik bierze ostatni czekający znak w miejsce wszystkich.
- Klawisz wciśnięty i puszczony w tej samej chwili: 7 błędów na 839 znaków. Przytrzymany 8 ms: 0 na 1678.
- AltGr (Ctrl+Alt) potrafi zadziałać jako samo Ctrl. **Nie wracać do tego sposobu.**
- Teraz w kodzie: klawisze układu tylko bez modyfikatorów albo z Shift, reszta jako znak Unicode przytrzymany 8 ms, potem 80 ms przerwy. Ten zestaw nie był jeszcze próbowany.

## Znalezione błędy

| Co było | Gdzie poprawione | Sprawdzone ponownie |
| --- | --- | --- |
| Zgoda wysuwała Deska na wierzch i krok zawsze przepadał | `win.rs` `bring_forward`, `live.tsx` | tak, paczka 1 |
| Po Esc Esc sterowanie wstrzymane na stałe | `tauri_bridge.rs` `pause` | tak, paczka 2 |
| Nieznane polecenie kończyło sesję błędem | `liveSession.ts` | tak, paczka 1 |
| Po ruchu myszą sesja się kończyła | `liveSession.ts` | tak, paczka 2 |
| „Wydaj polecenie” za nisko i otwierało gesty | `BrowserComputerSection.tsx`, `glos.logic.ts` | tak, paczka 2 |
| Kursor mógł przejść do pola hasła w środku porcji znaków | `win.rs` `type_text` | tak, paczka 2 |
| Tekst przerwany w połowie mógł być wpisany drugi raz | `cross.rs` `run` | nie |
| Pierwsze polecenie w Edge nie widzi strony | `cross.rs` `plan` | nie |
| Notatnik gubi litery, a AltGr działa jak skrót | `win.rs` `Layout`, `type_text`, sprawdzenie treści w `cross.rs` | nie |

Drobne: w oknie, które Desk sam otworzył naciśnięciem w programie WinForms, odczyt trwa 4,5 s zamiast ok. 0,05 s.

## Jak dokończyć

1. Paczka: `docs/badania/klikanie-windows/paczka-probna.sh` wypycha HEAD z tymczasowym workflow na `test/klikanie-windows`. Trwa ok. 20 minut, instalator jest w artefakcie `desk-windows-trial`. Nigdy `release.yml`.
2. Maszyna: `vm_start` z `open_window: false`, po próbie `vm_suspend` i `control_release`. Deska zamykać krzyżykiem, bo przy otwartym instalator `/S` kończy się kodem 2. Potem uruchomić go w tle z `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333`.
3. Narzędzia są na maszynie w `C:\build\proba-klikanie\vm`: `litery.ps1 <okno> <ile> spokoj|obciazenie|caps`, `okna.ps1` (odczyt), `dlugo.js` z `wynik.js` (stop i pole hasła), `zamiana.ps1`, `pulpit.ps1 uac|blokada`. Dziennik okna próbnego: `C:\build\proba-klikanie\dziennik.txt`.
4. Najpierw `litery.ps1` z `obciazenie`, co najmniej 3 razy po 15 tekstów, bez żadnego błędu i skrótu. Dopiero potem reszta pustych miejsc.
5. Kopia profilu Deska sprzed prób: `C:\build\proba-2021\profile\przed-klikaniem`.
