# Rozmowa na żywo z uwagami: plan

Makieta: `uwagi-glosem.html`. Jedna rozmowa, która widzi cały ekran Maca: każdy program i monitor, także Deska. Właściciel mówi normalnie. **Pytanie** dostaje odpowiedź głosem, **polecenie** kliknięcie po zgodzie, a **uwaga** („to jest złe”) zapisuje się po cichu do sesji: słowa, zdjęcie z zaznaczonym miejscem, program, godzina.

## Jeden tryb zamiast trzech

| Dziś na ekranie Głos | Po zmianie |
| --- | --- |
| „Na żywo (głos + ekran)” | jedyne wejście; te same przyciski w sesji i na pasku |
| „Kto klika” z „Uruchom klikanie” | zgoda „Klika i pisze, gdy każesz” w tej rozmowie; model i pauza w „Ustawieniach klikania” |
| „Uwagi głosem” (nowe) | zgoda „Zapisuje uwagi do sesji”, bez własnego trybu |
| Przytrzymaj Fn | ta sama rozmowa na jedno zdanie |

**Domyślnie:** przy uwadze Desk milczy, na pytania odpowiada głosem. Uwagi idą na końcu, jedną wiadomością na sesję, po przejrzeniu: można cofać, a strona nie zmienia się w trakcie oglądania. „Na bieżąco” to przełącznik (10 s na cofnięcie).

## Co jest dziś

- **Rozmowa** (`voice/live.rs`, `claude_live.rs`): asystent patrzy tylko, gdy sam użyje `look_at_screen`, czyli przy pytaniu lub poleceniu. `screen/mod.rs` `look` daje wtedy cały monitor z aktywnym oknem, bez paska Deska i menedżerów haseł. Między pytaniami nie widzi nic. Równe zasady dla Claude, Codexa i Antigravity robi teraz gałąź `naprawy7/glos-widzi-ekran`: zaczynamy po niej.
- **Klikanie** (`lib/liveSession.ts`, `state/live.tsx`): osobna sesja, zdjęcie dopiero po poleceniu i po kliknięciach.
- **Do użycia:** TinyASR i `liveMic.ts`, element pod kursorem (`screen/ax.rs`), pasek i ramki (`freefall/`, `marks.tsx`), kolejka „W trakcie” (`messageQueue.ts`).

## Jak ma patrzeć cały czas, a nie męczyć Maca

1. **Zdarzenia, nie pętla.** macOS sam mówi, że zmienił się program, okno albo tytuł. To prawie nic nie kosztuje.
2. **Zdjęcie na początku mowy**, z monitora, na którym jest kursor (dziś: z aktywnym oknem). Do tego jedno po zmianie okna, najwyżej co 2 s, tylko w pamięci, zastępowane następnym.
3. **Do asystenta obraz idzie tylko przy pytaniu lub poleceniu.** `look_at_screen` oddaje gotowe zdjęcie z chwili mówienia oraz program, okno i element. Stały obraz do modelu zjadałby limit i baterię.
4. **Pauza, blokada i „Koniec”** wyłączają wszystko. Przed wydaniem mierzymy godzinę pracy: procesor, pamięć, bateria.

## Co dorobić

- Desk zapisuje słowa każdego zdania lokalnie (TinyASR) razem ze zdjęciem. Asystent nowym narzędziem `save_remark` wskazuje, które są uwagami. Reszta jest w przeglądzie jako „Poza uwagami”, więc pomyłka niczego nie gubi.
- Folder na uwagi (`live/` trzyma tylko 4 zdjęcia), szkic po zamknięciu Deska, lista pomijanych programów. Przy polu hasła bez zdjęcia.
- Okno przeglądu, karta uwag w czacie, sesja osobno dla każdej uwagi, nowy układ ekranu Głos.

## Etapy

1. Zdjęcie na początku mowy, właściwy monitor, zapis uwag, przegląd i wysłanie na końcu (Mac, asystent Claude).
2. Klikanie w tej samej rozmowie, nowy ekran Głos, dopytanie. Potem Codex, Antigravity i Lokalny.
3. Na bieżąco. 4. Windows i Linux.

## Ryzyka

- **Dwa nasłuchy naraz** (asystent i TinyASR): sprawdzić na początku etapu 1. Desk nie może zapisać własnego głosu jako uwagi.
- **Prywatność:** głos, a przy pytaniu także obraz, dostaje wybrany asystent. Zdjęcia uwag wychodzą dopiero przy wysłaniu. Tylko „Lokalny” zostawia rozmowę na Macu.
- **Limit:** rozmowa zużywa go też przy samych uwagach. Zmierzyć w etapie 1.
- **Windows i Linux:** pasek, zdjęcia i element pod kursorem działają dziś tylko na Macu. Windows potrzebuje własnego zdjęcia, UI Automation i małego okna. Linux na Waylandzie nie podaje kursora, więc zdjęcie bez zaznaczenia.
