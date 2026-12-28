# Uwagi głosem: plan

Makieta: `uwagi-glosem.html`. Właściciel chodzi po programach i mówi, co jest źle. Desk zapisuje słowa, zdjęcie z zaznaczonym miejscem, program i godzinę, a potem oddaje to sesji.

**Domyślnie wysyłka na końcu, jedną wiadomością.** Można wtedy cofać i przejrzeć zdjęcia, agent widzi całość, a strona nie zmienia się w trakcie oglądania. „Na bieżąco” to przełącznik przy starcie: uwaga idzie po 10 s, w których można ją cofnąć.

## Co już jest

| Potrzeba | W kodzie |
| --- | --- |
| Słuchanie zdanie po zdaniu | `lib/liveMic.ts`, `lib/micLease.ts`; TinyASR, zawsze lokalnie (`local`), także gdy dyktowanie idzie przez chmurę |
| Zdjęcie bez paska i menedżerów haseł | `screen/capture.rs` (`capture_with_fence`), `keeps_secrets` |
| Element pod kursorem, okno, ruch myszy | `screen/ax.rs` (`at`, `secret`), `screenWindowAt`, `screenActivity` |
| Pasek, ramka i numery na ekranie | `freefall/`, `routes/bar.tsx`, `routes/marks.tsx` |
| Wzór trybu działającego w całej aplikacji, Fn, blokada | `state/live.tsx`, `lib/fnQuestion.ts` |
| Wiadomość do pracującego agenta | `lib/messageQueue.ts`, tryb `during` („W trakcie”) |

## Co dorobić

- `lib/remarks.ts` i `state/remarks.tsx`: stan trybu, lista, cofanie, polecenia. „Skreśl to” działa tylko jako całe zdanie. Tryb nie używa agenta, więc nie zużywa limitu.
- Zdjęcie na początku mowy, nie na końcu: mikrofon musi dać sygnał „zaczął mówić”. Bierzemy ekran, na którym jest kursor (dziś: ekran z aktywnym oknem).
- Osobny folder na uwagi. `live/` trzyma tylko 4 ostatnie zdjęcia. Szkic przeżywa zamknięcie Deska, niewysłany znika po 7 dniach, odrzucony od razu.
- Lista pomijanych programów. Pole hasła na zwykłej stronie: zdjęcia nie robimy.
- Nowy właściciel mikrofonu `notes`. Fn i rozmowa z Deskiem wstrzymują uwagi, potem wracają.
- Tryb paska, okno przeglądu, karta uwag w czacie, przycisk „Uwagi”, skrót ⌥⇧U. Pierwsze 20 zdjęć w wiadomości, reszta jako pliki do otwarcia.

## Etapy

1. Mac, wysyłka na końcu: start, pasek, zdjęcie z miejscem, cofanie, przegląd, wiadomość. To już wystarcza do codziennej pracy.
2. Dopytanie z numerami, „popraw…”, lista na pasku, pomijane programy.
3. Na bieżąco.
4. Windows, potem Linux.

## Ryzyka

- **Obciążenie Maca.** Bez pętli zdjęć: jedno przy uwadze i jedno po zmianie okna lub strony, najwyżej co 2 s, w pamięci, zastępowane następnym. Przed wydaniem zmierzyć godzinę pracy: procesor, pamięć, bateria.
- **Rozmowa z kimś obok** też stanie się uwagą. Ratują Pauza, Cofnij i przegląd. Desk nie odrzuca niczego po cichu.
- **Słowa techniczne.** TinyASR myli angielskie nazwy. Dajemy listę słów Deska i zostawiamy zdjęcie jako drugi dowód.
- **Element bez nazwy** (płótno, gra, część programów): zostaje kursor i okno, ewentualnie dopytanie.
- **Prywatne rzeczy na zdjęciu.** Po wysłaniu widzi je firma prowadząca agenta. Przegląd mówi to wprost.

## Windows i Linux

Pasek, zdjęcia i element pod kursorem działają dziś tylko na Macu. Windows potrzebuje własnego zdjęcia ekranu, odczytu elementów (UI Automation) i małego okna zamiast paska przy wcięciu. Linux: na X11 podobnie; na Waylandzie system pyta o zgodę na ekran i nie podaje pozycji kursora, więc na początek całe okno bez zaznaczenia. Do tego czasu przycisku „Uwagi” tam nie pokazujemy.
