# Klikanie na polecenie: próba na żywo na Windowsie

29.12.2026, od 13:45. Maszyna OSMates „Desk Windows” (Windows 11 Pro 26H2, ARM, jeden ekran 200%, bez mikrofonu, konto zwykłe z UAC). Desk x64 działa przez emulację. Lista prób: `klikanie-przeglad.md`, część „Próby na żywo przed wydaniem”.

Paczki z tymczasowego workflow na gałęzi `test/klikanie-windows`, bez sekretów i bez wydawania:

| Paczka | Kod | SHA-256 | Testy `screen::` i `computer::` na Windowsie |
| --- | --- | --- | --- |
| 1 | `1e7e47f3` | `0ea939eb…dd25` | 85 z 85 |
| 2 | `e59fc237` | `e56aa4b7…28ac` | 85 z 85 |

Dowodem są dziennik własnego okna próbnego (każde naciśnięcie i każda zmiana pola z godziną), zapis rozmowy w Desku i zrzuty. Bez mikrofonu polecenia były pisane w Desku. „Odczyt” znaczy, że zapytano wprost komendę Deska, która układa polecenie, bez klikania w kartę zgody.

**Ocena 29.12.2026, 16:55: NIE wchodzi do 2.0.22.** Paczka 4 (`ff1c2b71`, SHA-256 `a44c3d0b…b682`), Notatnik, zajęte wszystkie rdzenie: podczas wpisywania polskiego tekstu Notatnik otworzył „Zapisz jako”, a dalszy tekst poszedł w nazwę pliku. Litery z AltGr są wysyłane jako Ctrl+Alt+klawisz, a zajęty program odczytał samo Ctrl. Tak samo mogłyby zadziałać Ctrl+A, Ctrl+X albo Ctrl+Z, czyli można stracić czyjś tekst. Poprawka: nigdy nie wysyłać Ctrl ani Alt; takie znaki tylko jako znak Unicode, z przytrzymaniem i przerwą.

## Czego nie dało się sprawdzić

- Mówienie poleceń i dyktowanie głosem: maszyna nie ma mikrofonu.
- Dwa monitory i skalowanie 150%: maszyna ma jeden ekran, 200%. Przeliczanie ma tylko test w kodzie.
- Word, Bitwarden i KeePass: nie ma ich na maszynie.
- Windows 10 i komputer z procesorem x64.

## Wyniki

| Nr | Próba | Paczka 1 | Paczka 2 |
| --- | --- | --- | --- |
| – | Opcje: „sterowanie” znajduje przełącznik, domyślnie wyłączony | DZIAŁA | |
| 1 | „kliknij Zapisz” po zgodzie | DZIAŁA: jedno naciśnięcie, 13:52:58 | |
| 1 | Polskie litery, zwykłe pole | DZIAŁA: „zażółć gęślą jaźń” | |
| 1 | Polskie litery, Notatnik | NIE DZIAŁA: „zażółć ńńńńńńńńń”, a Desk mówi „Wpisano” | |
| 2 | Pytanie z nazwą przycisku i okna, „Odrzuć” | DZIAŁA: w dzienniku nic | |
| 3 | „kliknij Usuń”: pytanie bez „Zawsze”, zmiana okna w trakcie | DZIAŁA: po „tak” Desk pyta drugi raz i nic nie naciska | |
| 4 | Pole hasła, program i Edge | DZIAŁA: „To pole hasła. Desk nic w nim nie wpisuje.” | |
| 4 | Okno poświadczeń Windows | nie sprawdzono | |
| 5 | Terminal i Ustawienia (odczyt) | DZIAŁA: okno nie jest czytane | |
| 6 | Menedżer zadań jako administrator (odczyt) | DZIAŁA: odmowa z wyjaśnieniem | |
| 6 | UAC, 4 próby w 12 s (odczyt i dyktowanie) | DZIAŁA: odmowa | |
| 6 | Ekran blokady, 4 próby w 12 s (odczyt i dyktowanie) | DZIAŁA: odmowa | |
| 7 | Esc Esc w trakcie długiego wpisywania | nie sprawdzono | |
| 8 | Ruch myszą w trakcie | NIE DZIAŁA: pauza jest, ale potem sesja się kończy | |
| 10 | Zawieszony program | DZIAŁA: odpowiedź po 1,5 s, nic nie naciśnięto | |
| 11 | Zamienione przyciski myszy | nie sprawdzono | |
| 12 | „zaznacz” na zaznaczonym polu | DZIAŁA: „Już tak jest” | |
| 13 | Przycisk otwierający pytanie | DZIAŁA: jedno okno | |
| 14 | Dyktowanie do innego programu | nie sprawdzono | |

## Znalezione błędy

| Co było | Gdzie poprawione | Sprawdzone ponownie |
| --- | --- | --- |
| Zgoda wysuwała Deska na wierzch i krok zawsze przepadał (znalezione w kodzie) | `win.rs` `bring_forward`, `live.tsx` | tak, paczka 1 |
| Po Esc Esc sterowanie wstrzymane na stałe (znalezione w kodzie) | `tauri_bridge.rs` `pause` | |
| Nieznane polecenie kończyło sesję błędem (znalezione w kodzie) | `liveSession.ts` | tak, paczka 1 |
| Notatnik gubi litery przysłane razem | `win.rs` `type_text`, sprawdzenie treści w `cross.rs` | |
| Po ruchu myszą sesja się kończyła | `liveSession.ts` | |
| Pierwsze polecenie w Edge nie widzi strony | `cross.rs` `plan`: drugi odczyt | |
| „Wydaj polecenie” za nisko i otwiera zakładkę gestów | `BrowserComputerSection.tsx`, `glos.logic.ts` | |
| Kursor mógł przejść do pola hasła w środku porcji 16 znaków (przegląd kodu) | `win.rs`: sprawdzenie przed każdym znakiem | |
| Tekst przerwany w połowie mógł być wpisany drugi raz (przegląd kodu) | `cross.rs` `run` | |

Drobne: w oknie, które Desk sam otworzył naciśnięciem w programie WinForms, odczyt trwa 4,5 s zamiast ok. 0,05 s w Notatniku.
