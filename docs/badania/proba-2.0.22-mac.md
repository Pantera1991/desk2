# Próba na żywo przed wydaniem 2.0.22 (macOS): „Skille i połączenia”

29.12.2026, 13:23–13:53, maszyna OSMates „Desk Mac” (macOS 27.3.1). Desk Dev z `a8983680`, suma paczki `4102a85f…` w maszynie i podpis zgodne. Wszystkie skille, serwery i klucze są zmyślone.

## Ocena: NIE WYDAWAĆ, najpierw naprawić S-1 do S-4

Główna droga działa: rozdanie, zgoda na klucze, odmowa, „Trzymaj takie same” oraz czat z Antigravity i Vibe. Klucz nie wyciekł na ekran ani do logów, a cudzych wpisów Desk nie ruszył. Przeszkadzają cztery błędy obok tej drogi. Najgorszy: „Cofnij” potrafi zabrać nie to, co przed chwilą dano. Przy zasadzie „tylko w 100% działające” to za dużo, a poprawki wyglądają na małe.

## Wyniki

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| Zwykły człowiek: jeden przycisk → podgląd → zgoda → wynik | DZIAŁA | 3 skille i 3 serwery (zwykły, z kluczem, zdalny z nagłówkiem). Pliki mają to, co pokazał podgląd; komentarze i ustawienia człowieka zostały; prawa 644 → 600. Klucza nie ma na ekranie ani w wyjściu Deska. Jest w 5 plikach agentów i w kopiach Deska, wszędzie 600 |
| Prawdziwe programy rozumieją te pliki | DZIAŁA | Codex 0.180.0 i Gemini 0.74.1 wypisują wszystkie trzy; OpenCode 1.19.6 i Grok 1.0.122 połączyły się z nimi. Gemini wyłącza MCP w folderze, któremu nie zaufano: to jego zasada |
| Otwarcie ekranu nie zmienia plików | DZIAŁA | Te same sumy, prawa i dowiązania, na czystym domu i na domu z wpisami dodanymi wcześniej ręcznie. Ekran rozpoznał „to samo, inaczej zapisane”, inny adres i inny klucz |
| Odmowa zgody na klucz | DZIAŁA | Klucze tylko w `~/.claude.json` |
| Cudzy wpis o tej samej nazwie | DZIAŁA | Wpis Antigravity z innym adresem i własny skill w Codeksie bez zmian. Wpis Gemini zastąpiony dopiero po wyborze „Weź to, co ma Claude” |
| „Cofnij” zaraz po „Daj innym to samo co Claude” | DZIAŁA | Pliki TOML bajt w bajt jak przed zmianą, Gemini odzyskał swój klucz. Wpis dopisany i wpis zmieniony w międzyczasie zostały |
| „Cofnij” po daniu nowego połączenia z paska | **NIE DZIAŁA** | S-1 |
| „Trzymaj takie same” | DZIAŁA | Nowy skill pojawił się u innych, usunięty zniknął, o nowe połączenie Desk zapytał. Wyłączone: nic się nie rozeszło. Sprawdzone przy wejściu na ekran, nie przy starcie Deska |
| Czat z Antigravity | DZIAŁA na podstawionym programie | Desk przekazuje tylko swój serwer `desk`, bez dubli, i ten sam folder domowy. Program przeczytał swój `mcp_config.json` i połączył się z trzema serwerami, klucze dobre |
| Czat z Vibe | DZIAŁA, z błędem S-4 | Prawdziwy Vibe 3.2.9 ze zmyślonym modelem: znalazł i wywołał narzędzia wszystkich trzech połączeń ze swojego pliku, odpowiedzi wróciły do czatu |
| Połączenie wyłączone w jednej rozmowie | DZIAŁA | OpenCode go nie dostał. Antigravity i Vibe: wiadomość nie idzie, a Desk mówi, co zrobić. Rada sprawdzona: po włączeniu rozmowa rusza |
| Pojedyncze przełączniki | DZIAŁA | Pytanie przy kluczu; ręczny wpis Codeksa dostał tylko `enabled = false`; „Sprawdź” działa |
| Wygląd wobec makiety | DZIAŁA | Oba motywy, pl i en, okno 1440 i 800×500. Różnice niżej, w drobnych |
| Zepsuty JSON Antigravity | DZIAŁA | Komunikat przy tym agencie, plik nietknięty, reszta działa, „Pokaż plik” otwiera właściwy plik, „Spróbuj jeszcze raz” działa po naprawie |
| Zepsuty TOML Codeksa | **NIE DZIAŁA** | S-2 |
| Plik i folder tylko do odczytu | **NIE DZIAŁA** | S-3 |
| Start z kilkoma sesjami | DZIAŁA, z uwagą | Po restarcie maszyny „Wznawiam sesje”, potem sesje; po zabiciu tmux wróciło 16 z 16. Fałszywej karty nie było ani razu. Gdy są sesje uśpione, przez ok. 2 s widać tylko je i „Sesja zamknięta”, bez „Wznawiam sesje” |
| Pasek kart, menu „Więcej” | DZIAŁA | Wybrana karta cała także na końcu paska, kółko myszy przewija. Menu w oknie 800×500 mieści się i przewija |
| Awarie | BRAK | Bez nowych raportów |

## Błędy

Ścieżki od `apps/desktop/src-tauri/src/accounts/`, jeśli nie podano innej.

### S-1. „Cofnij” zabiera nie to, co przed chwilą dano — PRZESZKADZA

Rozdane trzy połączenia → w Claude pojawia się „kalendarz” → „Zobacz i daj innym” → „Daj połączenie” → „Cofnij”. „Kalendarz” zostaje u wszystkich, a znikają `baza-zamowien` i `company-crm` z poprzedniej operacji. Dymek mówi: „Cofnięto. Agenci mają to, co przedtem.” (zrzut `01`).

Przyczyna: tylko duży przycisk zapisuje operację. Pasek i pojedyncze przełączniki dostają `&mut Op::default()`, które przepada: `skills_hub/share.rs:336` i `:361`, tak samo skill dodany sam (`:410`). `undo` bierze wtedy starszą operację (`:299`). Dlatego po cofnięciu wszystkiego u innych zostały też „nowy-skill” i „kalendarz”.

Z kodu, nie klikane: „Cofnij u wszystkich” w oknie błędu, gdy nic się nie zapisało, cofnie poprzednią, udaną operację, bo pusta nie jest zapamiętana (`State::remember`).

### S-2. Zepsuty plik Codeksa zamyka cały ekran — PRZESZKADZA

Świeże wejście: tylko „Nie udało się odczytać ustawień agentów. Plik ustawień agenta jest uszkodzony.” Nie wiadomo, którego agenta ani gdzie jest plik (zrzut `03`). Gdy ekran był już otwarty, „Odśwież” nic nie mówi i dalej pokazuje stare dane, a „Daj” zapisuje na ich podstawie.

Przyczyna: `skills_hub/share.rs:199`, `skills::is_on(...)?` przerywa cały odczyt; połączenia mają na to osobną obsługę (`share/links.rs`, `unreadable`). Reguły skilli czytają też pliki Vibe, Grok, Gemini i OpenCode, więc u nich powinno być tak samo (z kodu). Cichy błąd odświeżania: `apps/desktop/src/routes/skills.tsx`, `error` widać tylko przy `!all`.

### S-3. Pliki tylko do odczytu — PRZESZKADZA

- Plik ustawień Vibe z prawami 444 Desk bez słowa podmienił i ustawił mu 600. `write_atomic` (`accounts.rs:236`) zapisuje obok i podmienia, więc nie zauważa blokady.
- Folder skilli bez prawa zapisu: „Permission denied (os error 13)”, po angielsku i bez wskazania miejsca (zrzut `04`). Surowy błąd systemu z `accounts.rs:1239`. Pliki pozostałych agentów były w porządku.

### S-4. Prośba Vibe o zgodę nie mówi, o co chodzi — PRZESZKADZA

Przy każdym narzędziu z połączenia karta pyta „Zezwolić: tool?”, z pustą ramką i surowym JSON-em. Nazwa jest tylko w środku tekstu, a po zgodzie zostaje „Zezwolono: tool” (zrzut `02`). Człowiek nie wie, czy pozwala na notatki, czy na CRM z kluczem. OpenCode nazwę pokazuje.

Przyczyna: `chat/rpc.rs:919` (od `src-tauri/src`) bierze tytuł tylko z samej prośby, a Vibe podaje go wcześniej, w kroku o tym samym `toolCallId`. Luka jest starsza, ale to wydanie daje Vibe połączenia jednym kliknięciem.

### S-5. Drobne

- Skill z wtyczki po rozdaniu jest na liście dwa razy: drugi raz jako „tylko w Grok”, bo Desk znajduje własne dowiązanie w `~/.grok/skills` (`share.rs:219`, zrzut `05`).
- Nazwa „Grok 4 (API)” zamiast „Grok” (`apps/desktop/src/lib/projectView.ts:54`); w wąskim oknie łamie nagłówek tabeli.
- Licznik „połączenia 2 z 5” u Vibe, gdy nie ma żadnego: liczy też te, których agent nie może dostać (`lacksLinks` w `skillsShare.ts`).
- Podgląd bez zgody na klucze pisze „ma już wszystko”, choć brakuje połączeń z kluczem.
- Menu „+” w czacie z Antigravity mówi „Brak serwerów MCP.”, choć agent ma trzy.
- Karta rozmowy na pasku ma ikonę Claude także przy Antigravity, Vibe i OpenCode. Nie sprawdzano, czy to nowe.
- Po błędzie zapisu góra ekranu nie ma „Nie wszystko się zapisało” i „Zobacz, co się stało” z makiety.

**Do decyzji:** po „Cofnij” klucz zostaje w `agent-settings-copies` w folderze Deska (prawa 600, do pięciu kopii na plik), a zgoda na klucz w `share.json`. Tekst zgody mówi tylko o ustawieniach agentów.

## Nie sprawdzono

- Prawdziwego Antigravity: wymaga logowania. Wiadomo, co Desk mu przekazuje i co zapisuje w pliku, a nie, czy prawdziwy `agy` w czacie czyta ten plik.
- Czatu z Grok, Gemini i Codex (sprawdzono ich pliki, nie rozmowę) i prawdziwych kont u kogokolwiek.
- „Trzymaj takie same” przy samym starcie: Desk Dev tego nie robi (`hands_out_skills` w `lib.rs`), zrobi to dopiero wydana wersja.
- Zmiany klucza w Claude, kilku kont jednego agenta, aktualizacji wtyczki, prawdziwego serwera z kluczem w internecie.
- Windowsa (tam skille to kopie) i Linuksa. Maca właściciela z `agent-parity`: odtworzono tylko podobny układ.

Przy okazji: paczka przedstawia się jako 2.0.21, numer trzeba podnieść przed wydaniem.

## Stan maszyny

Włączona, sterowanie zwolnione, Desk A działa na `a8983680`, Desk B zamknięty. Raz zawiesił się wirtualny ekran maszyny, więc system był restartowany. W Desku B przypadkiem zamknąłem pustą sesję próbną „Claude Code #5”; „Cofnij” jej nie przywróciło, ale kliknąłem je po ok. 15 s, więc to nie jest dowód błędu.

Zostały: zmyślone domy `/Users/tester/domS` i `domT`, narzędzia w `/Users/Shared/proba-2021/narz22`, prawdziwe programy w `/Users/Shared/proba-2021/prawdziwe`, poprzednia paczka `/Users/Shared/proba-2021/Desk Dev 9a9a2ca8.app`. Na Macu narzędzia i zrzuty są w `/Volumes/agents/build/proba-2022-mac`.
