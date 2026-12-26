# Żywa tablica (Live Board) — protokół i instrukcja dla agenta

Wspólny, zamknięty opis tablicy w `packages/protocol/src/liveBoard` używany przez komputer (`apps/desktop`) i telefon (`apps/mobile`). Cała logika kroków, liczenia ze wzorów, cofania i serializacji jest niezależna od Reacta.

## 1. Zamknięty katalog elementów, znaków i kroków

- **Elementy (`kind`)**:
  - `tasks` — kafelki spraw ze stanem (`done`, `working`, `waiting`), opcjonalnymi licznikami nadmiaru (`more`) oraz stanem zaczętego/cofniętego ruchu (`startingId`, `recoiledId`).
  - `compare` — porównanie ofert ze słupkami (pionowymi na komputerze, poziomymi na telefonie), źródłem danych (`source`), opcjonalnym suwakiem (`sliderId`) i wyceną:
    - `{"kind":"formula","fixed":100,"perUnit":12}` (liczone wyłącznie w kodzie jako `fixed + perUnit * quantity`, bez `eval` i wykonywania tekstu),
    - albo `{"kind":"value","value":1300}` (gotowa liczba ze źródłem).
  - `slider` — suwak z liczbą (`min`, `max`, `step`, `value`, `unit`, `ticks`), który na żywo przelicza powiązane `compare`.
  - `list` — krótka lista punktów z opcjonalnym nadmiarem (`more`).
  - `timeline` — oś czasu z punktami o stanie `done | working | waiting`.
  - `note` — zwięzła notatka lub kafelek nowego zadania (np. „Umowa” ze stanem `idle | working | done`).
- **Odręczne znaki (`mark.kind`)**: `circle`, `arrow`, `bracket`, `check`, `underline`.
- **Kroki (`op`)**: `add`, `update`, `mark`, `collapse` (`strip | card | open`), `undo`.
- **Twarde limity (`BOARD_LIMITS`)**: maks. 12 elementów, 12 znaków, 6 ofert w `compare`, 10 wierszy w `list`/`timeline`, 120 znaków tytułu, 240 znaków opisu, 40 kroków na turę, 4096 bajtów na linię. Nieznane lub uszkodzone kroki są pomijane bez psucia tablicy.

## 2. Zapis kroków w odpowiedzi agenta (`@@board `)

Agent pisze zwykłą odpowiedź, a kroki tablicy wstawia w osobnych liniach zaczynających się od prefiksu `@@board ` z pojedynczym obiektem JSON (JSONL).

- Desk wycina linie `@@board ` przed syntezą mowy (TTS nie czyta ich na głos).
- Pole `"at"` (0, 1, 2, …) przypina krok do numeru zdania, przy którym ma się pokazać.
- Parser strumieniowy (`createBoardStream`, `feedBoardStream`, `flushBoardStream`) przyjmuje tekst po dowolnych kawałkach (nawet po jednym znaku) i bezpiecznie odrzuca ucięty lub popsuty JSON.
- Przy wejściu użytkownika w słowo (`interruptBoard`): Desk cofa zaczęty ruch z bieżącego zdania i wyrzuca wszystkie kroki przypięte do zdań, które jeszcze nie padły.

### Przykład odpowiedzi agenta

```text
Są trzy oferty na wysyłkę paczek.
@@board {"op":"add","at":0,"element":{"id":"s1","kind":"slider","label":"Paczek miesięcznie","unit":"paczek","min":50,"max":500,"step":10,"value":100}}
@@board {"op":"add","at":0,"element":{"id":"c1","kind":"compare","title":"Wybór oferty na paczki","source":"z pliku oferty.xlsx, liczy Desk","unit":"zł","sliderId":"s1","items":[{"id":"o1","label":"Oferta 1","pricing":{"kind":"formula","fixed":0,"perUnit":14}},{"id":"o2","label":"Oferta 2","pricing":{"kind":"formula","fixed":100,"perUnit":12}},{"id":"o3","label":"Oferta 3","pricing":{"kind":"formula","fixed":500,"perUnit":10}}]}}
Przy stu paczkach miesięcznie najtańsza jest druga.
@@board {"op":"update","at":1,"id":"c1","patch":{"showWinner":true}}
@@board {"op":"mark","at":1,"mark":{"id":"m1","kind":"arrow","targetId":"o2","tone":"accent"}}
```

**Koszt w znakach (zmierzony dla przykładu powyżej, `EXAMPLE_AGENT_WIRE_REPLY`)**:
- 4 linie `@@board`: **746 znaków** (~190–220 tokenów w zależności od modelu),
- tekst mówiony: **84 znaki**,
- cała odpowiedź: **835 znaków** (wliczając znaki nowej linii).
- Pojedyncza korekta (np. przesunięcie suwaka albo dodanie znaku): ~70–95 znaków (~20–25 tokenów), czyli ułamek sekundy przy typowym strumieniu modelu.

## 3. Krótka instrukcja do promptu agenta (`LIVE_BOARD_AGENT_GUIDE`)

> Gdy odpowiadasz w rozmowie z Żywą tablicą, możesz dodawać osobne linie zaczynające się od `@@board ` z małym JSON-em. Desk nie czyta tych linii na głos — pokazuje rysunek równo ze zdaniem o numerze `"at"` (licząc od 0).
> Dozwolone kroki (`op`): `"add"` (`element`: `tasks | compare | slider | list | timeline | note`), `"update"` (`id`, `patch`), `"mark"` (`kind`: `circle | arrow | bracket | check | underline`), `"collapse"` (`mode`: `strip | card | open`), `"undo"`.
> W porównaniach (`compare`) podawaj wzór `{"kind":"formula","fixed":100,"perUnit":12}` albo gotową liczbę `{"kind":"value","value":1300}` oraz pole `"source"` (skąd są dane) — kwoty i różnice policzy Desk. Nie pisz kodu ani długich opisów; jedna myśl na tablicy naraz.

## 4. Ocena na papierze: czy trzymać się nazw z A2UI (Apache-2.0)?

Google A2UI (Apache-2.0) dzieli z Żywą tablicą kluczowe założenia — zamknięty katalog deklaratywnych komponentów bez wykonywania kodu oraz rozdzielenie struktury widoku od danych — jednak jego docelowy format (płaska lista sąsiedztwa w osobnych kopertach `createSurface`, `updateComponents`, `updateDataModel`, `deleteSurface`, `action`) jest projektowany pod ogólne formularze i panele, a nie pod rysowanie w rytmie mowy. W Desku każda nadmiarowa koperta i długie nazwy pól bezpośrednio opóźniają pierwszą sylabę TTS, a A2UI nie ma naszych pojęć domenowych: przypinania kroku do numeru zdania (`at`), odręcznych znaków rysowanych kreską (`mark`), cofania zaczętego ruchu przy przerwaniu (`undo` / `interruptBoard`) ani zerowo-AI widoku ze Startu. Warto więc przejąć z A2UI samą zasadę (zamknięty katalog + walidacja + osobne dane/wzory), a zachować własne, krótkie nazwy kroków (`add`, `update`, `mark`, `collapse`, `undo`); ewentualny adapter A2UI ↔ `BoardStep` można dopisać później w jednym małym pliku bez obciążania rozmowy głosowej.

## 5. Miejsca do podłączenia w etapie 2 (głos i czat)

W etapie 1 celowo nie zmieniano kodu rozmów głosowych (`remote_audio*`, `callHint.txt`, `callEngine.ts`) ani komponentów czatu (`components/chat/*`). W etapie 2 należy podpiąć:

1. **Prompt i wycinanie linii przed TTS (backend / desktop)**:
   - `apps/desktop/src-tauri/src/chat/callHint.txt` (oraz budowanie promptu rozmowy w `apps/desktop/src-tauri/src/remote_audio*`): dopiąć `LIVE_BOARD_AGENT_GUIDE` gdy rozmowa ma włączoną tablicę; przepuszczać odpowiedź przez filtr `@@board ` przed wysłaniem zdań do TTS.
2. **Silnik rozmowy na komputerze**:
   - `apps/desktop/src/lib/callEngine.ts` i `apps/desktop/src/state/call.tsx`: trzymać `BoardSession` zainicjalizowaną przez `buildBoardFromDesktopStart(...)`, karmić `feedBoardStream` przy deltach odpowiedzi, wywoływać `revealBoardSentence(idx)` w chwili startu zdania TTS oraz `interruptBoard(...)` w `evaluateBargeIn` / przerwaniu mowy.
   - Zapisywać migawkę tablicy (`serializeBoard`) na turze rozmowy po jej zakończeniu (`collapse: card`).
3. **Karta „Tablica z tej rozmowy” w czacie na komputerze**:
   - `apps/desktop/src/components/chat/AnswerParts.tsx` / `ChatPane.tsx`: dla tur z zapisanym `boardSnapshot` renderować gotowy, osobny komponent `BoardConversationCard` (`apps/desktop/src/components/live-board/BoardConversationCard.tsx`).
4. **Transport komputer ↔ telefon**:
   - `packages/protocol/src/index.ts` i `apps/desktop/src-tauri/src/remote_audio*`: przesyłać kroki `BoardStep` (oraz końcowy `BoardSnapshotV1`) w zdarzeniach rozmowy głosowej i w `PhoneTurn`.
5. **Telefon (rozmowa i czat)**:
   - `apps/mobile/src/useLiveCall.ts` i `apps/mobile/src/desk/CallScreen.tsx`: wyświetlać `LiveBoard` (`apps/mobile/src/desk/LiveBoard.tsx`) nad paskiem głosu podczas aktywnej rozmowy, inicjalizując go z `buildBoardFromMobileStart(...)`.
   - `apps/mobile/src/desk/ChatScreen.tsx`: dla tur z zapisaną migawką renderować `LiveBoardCard` (`apps/mobile/src/desk/LiveBoardCard.tsx`).
