# Odbiór: wiersz sesji i karty (commit 23442c1e)

Wzór: `BUDOWA.md` obok i makieta be6227, wersja 2. Sprawdzone w Chrome bez okna, na danych przykładowych, w ciemnym i jasnym motywie. **Jeszcze nie scalać: najpierw poprawki 1–5.**

Ścieżki od `apps/desktop/src`.

## Wymagania

| Wymaganie | Wynik | Dowód |
| --- | --- | --- |
| Sesje na jednej nici, Stworki są węzłami | PARTIAL | `styles/sessions.css:69-71`. Zwykłe sesje dobrze. Nić urywa się przy podsesjach drugiego i trzeciego poziomu oraz przy agentach roju pod Kierownikiem |
| Podsesje, pomocnicy, kolejka i tło odchodzą łukiem | PARTIAL | `styles/sessions.css:79-85`, `routes/dc/sessions.logic.ts:1796-1806`. Łuki dobre, ale nazwa pomocnika jest szara i cienka, a czas ma pismo maszynowe |
| Otwarta sesja i jej karta mają to samo światło | DONE | `styles/sessions.css`, reguły `.se-item[aria-current=true]` i `.se-bar .ftab[data-on=true]`; `components/AgentAvatar.tsx:138` |
| „czeka” z bursztynem, „błąd” ze słowem | DONE | `routes/dc/sessions.logic.ts:1823`, `styles/sessions.css:109-111`. Światło błędu obejrzane po ręcznym ustawieniu stanu, słowo sprawdzone w kodzie |
| „Czeka na Ciebie” jak Latarnia, pytanie w dwóch liniach | DONE | `components/kit/work/kit-work.css:226-254`, `WaitingList.tsx:41` |
| Zwinięta gałąź mówi, ile ma sesji i co robią | PARTIAL | `routes/dc/sessions.logic.ts:1763`. Działa, ale kropka liczy stan z `lookOf`, a liczniki z `status`: sesja w kolejce albo w tle może wyglądać inaczej w kropce i w liczniku |
| Rozmowy ze Stworkiem, ten sam wygląd w Rozmowach i Botach | PARTIAL | `routes/dc/rozmowa.tpl.html`, `routes/bots.tsx:1274-1290`. W wybranej rozmowie pogrubia się też nazwa projektu (`styles/rozmowa.css:57`), a godzina ma pismo maszynowe |
| Wszystko z „Co musi zostać” | PARTIAL | patrz „Zachowanie”; na Windows z wybranej karty znika skrót |
| Ciemny, jasny, „Wysoki kontrast”, sceny „dużo sesji” i „Windows” | PARTIAL | Obejrzane. Kontrast w pasku i na kartach co najmniej 4,5 : 1 w 12 motywach. Karty nieczytelne przy wielu sesjach. Paska 248 px nie zmierzono |

## Zachowanie

| Co | Wynik | Jak sprawdzone |
| --- | --- | --- |
| Klik, dwuklik (zmiana nazwy), prawy przycisk | DONE | prawdziwa mysz, tak samo jak przed zmianą |
| Przeciąganie w drzewie i na kartach | DONE | kolejność zmienia się tak samo jak przed zmianą |
| Klawiatura | DONE | fokus widać, Enter działa, strzałki zachowują się jak przed zmianą; Tab w Botach dochodzi do „Usuń” i pokazuje przyciski |
| Zwijanie gałęzi i podsesji | DONE | gałąź pokazuje „8, czeka 2, pracuje 3” |
| Długie nazwy w drzewie | DONE | ucina się nazwa, stan zostaje |
| Długie nazwy na kartach | MISSING | przy 8 sesjach nazwa ma 42 px („Filtr …”), wcześniej do 200 px (`styles/sessions.css:450`) |
| Stała szerokość paska | DONE | 291 px przed i po wybraniu sesji, bez przewijania w bok |
| Pełna kropka „czeka” | DONE | wypełniona, 15 px |
| Ruch w spoczynku | DONE | w pętli tylko twarze, kółka pracy i kropka „czeka”, jak wcześniej |
| Ograniczony ruch | DONE | zero animacji w pętli |

## Poprawki dla Gemini

Przed scaleniem:

1. **Nić bez przerw.** Każdy wiersz pod sesją musi rysować nici wszystkich poziomów, które idą dalej pod nim, nie tylko własnego. Dziś brakuje linii na osi 20 px obok wnuków i obok agentów roju pod Kierownikiem. Policz to z danych, tak jak `data-more`. Gdy pod sesją poziomu 1 są tylko jej podsesje, a dalej nic, nić poziomu 1 ma się skończyć na niej. Sceny: „sesje: dużo sesji”, „rój: uruchomił Kierownik”.
2. **Karty nie ściskają nazw.** Nazwa ma swoją szerokość, do 200 px. Najpierw znikają skróty, potem pasek się przewija. Usuń zwężanie do 132 px (`flex: 0 1 auto`), 132 px zostaje tylko jako najmniejsza szerokość karty z krótką nazwą. Tak samo w Rozmowach (`styles/rozmowa.css:300`). To był błąd wzoru: `BUDOWA.md` jest poprawione.
3. **Windows: karta 280 px.** Pogrubiona nazwa i „Ctrl+Shift+1” nie mieszczą się razem, więc skrót znika i zostaje pusta dziura. Usuń `max-width: 280px`; szerokość ogranicza sama nazwa.
4. **Scena „okno: usuń bota”.** Przyciski bota są teraz klikalne dopiero po najechaniu, więc scena nie może kliknąć „Usuń Majster” i `pnpm screens` zgłasza błąd. Dodaj najechanie na wiersz przed kliknięciem (`screens/scenes/dialogs.mjs:38`). Człowiek może kliknąć normalnie.
5. **Liczniki zwiniętej gałęzi** licz z tego samego stanu co kropkę (`wLooks`).

Drobne, w tym samym przejściu:

6. Przycisk zwijania podsesji bez tła w spoczynku (`.se-fold`). Tło daje mu dziś `aria-expanded` z `kit-coss.css:43`.
7. Korona pełna, nie sam obrys: `.se svg` ustawia `fill: none`.
8. Wybrana rozmowa: 600 tylko dla nazwy, nie dla projektu.
9. Pomocnik: nazwa `--fg` i 500, czas pismem Inter. Godzina rozmowy też Inter.
10. Rozmowa z błędem i pytaniem naraz: światło mówi „czeka”, a tekst dla czytnika „błąd” (`routes/dc/rozmowa.logic.ts:139` i `:147`). Ma być jedna kolejność: czeka, błąd, pracuje.
11. Usuń nieużywane `.bots-state-dot` (`routes/bots.css:814-835`, `styles/motion.css`).

## Dodane poza makietą

- Światło „pracuje” i „błąd” w wierszach Botów oraz „pracuje”, „czeka” i „błąd” w Rozmowach. Makieta pokazywała je tylko w Sesjach. Pasują do „ten sam wygląd”, zostawić.
- Czerwony węzeł pomocnika z błędem. Zostawić.
- Światło roju w kolorze pierwszego agenta. Zostawić.
- Zniknęły linie oddzielające „Dot” i „Kanał zespołu” od botów. Makieta ich nie pokazywała, do obejrzenia przez właściciela.

## Czego nie sprawdzono

Testów i typów (zrobi to Kierownik po scaleniu), WebKit, paska 248 px, chmurki i drugiego komputera na żywo.
