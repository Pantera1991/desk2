//! What the `workflow_guide` tool tells an agent that builds a workflow.

/// Answer of the `workflow_guide` tool: read only when an agent builds a workflow.
pub fn guide() -> String {
    r#"# Własny workflow w Desku

Właściciel opisuje słowami, jak sesje mają pracować i przekazywać sobie pracę. Ty zapisujesz to jako definicję i wysyłasz ją narzędziem workflow_draft. Desk pokazuje wtedy kartę ze schematem. Uruchamia właściciel, kliknięciem na karcie. Wyjątek: Kierownik z YOLO może sam uruchomić rój, który właśnie ułożył we własnym projekcie na polecenie właściciela (workflow_start). Desk, nie model, pilnuje kolejności, pętli i końca.

## Jak rozmawiać
- Pytaj tylko o to, czego nie da się rozsądnie założyć. Swoje założenia wpisz w `assumptions` (krótkie zdania).
- Nie proponuj gotowych workflow. Układasz dokładnie to, co właściciel opisał, także duże workflow.
- Nazwy, zadania i podpisy pisz językiem właściciela. Nie używaj przy nim słów z tego opisu, takich jak „rola” czy „split”.
- Po poprawce wyślij całą definicję jeszcze raz z tym samym `id`. Karta się odświeży.
- Zadanie sesji (`task`) ma być samodzielne: co zrobić w tym projekcie, gdzie szukać, jak sprawdzić, czego nie ruszać. Nie opisuj w nim przekazywania pracy, bo to robi Desk.

## Format
```json
{
  "version": 1,
  "id": "nocne-bledy",
  "name": "Nocne szukanie błędów",
  "goal": "Znaleźć błędy w koszyku i naprawić je do rana",
  "assumptions": ["Każda poprawka ma mieć test."],
  "start": ["szuka"],
  "roles": [
    {"id": "szuka", "name": "Szuka", "agent": "claude", "task": "Szukaj błędów w koszyku…", "access": "czyta"},
    {"id": "naprawia", "name": "Naprawia", "agent": "codex", "task": "Napraw podany błąd i dopisz test…", "access": "zmienia"},
    {"id": "sprawdza", "name": "Sprawdza", "agent": "claude", "task": "Uruchom testy i przejrzyj poprawkę…", "access": "czyta"}
  ],
  "links": [
    {"from": "szuka", "to": "naprawia", "on": "ok", "label": "lista błędów"},
    {"from": "naprawia", "to": "sprawdza", "on": "ok", "label": "poprawka"},
    {"from": "sprawdza", "to": "naprawia", "on": "nie-przeszlo", "label": "do poprawy"},
    {"from": "sprawdza", "to": "szuka", "on": "ok", "label": "następna runda"}
  ],
  "end": {"at": "07:00", "emptyRounds": 2},
  "stuck": "odloz",
  "maxSessions": 3,
  "maxTries": 3
}
```

## Sesje (`roles`, najwyżej 24)
- `agent`: claude, codex albo gemini — używaj wyłącznie agentów oznaczonych jako dostępni w sekcji „Agenci w tym Desku” na końcu tej instrukcji (szkic z niezainstalowanym agentem zostanie odrzucony). Opcjonalnie `model`, `effort` (minimal, low, medium, high, xhigh, max) i `account` (identyfikator konta w Desku).
- `access`: `czyta` albo `zmienia`.
- `copy`: nazwa kopii kodu. Sesje z tą samą nazwą widzą swoje zmiany i pracują w niej po kolei. Bez tego pola wszystkie mają jedną wspólną kopię. Daj osobne nazwy tylko sesjom, które mają zmieniać kod równocześnie.
- Każda sesja to zwykła sesja Deska i zostaje otwarta między rundami, więc pamięta, co robiła.
- `session`: gdy właściciel chce, żeby coś zrobiła sesja, którą ma już otwartą („niech sprawdza to Twoja rozmowa”, „użyj sesji sklep-2”). Wpisz jej nazwę z `list_sessions` albo `"self"`, gdy chodzi o tę rozmowę. Agenta i konto Desk weźmie z niej, więc nie dodawaj `relay`. Desk jej nie zamyka ani nie przerywa, a gdy właściciel w niej pisze, czeka. Nie może robić ani sprawdzać części z `forEach`, bo te mają osobne sesje. Bez prośby właściciela nie używaj tego pola.

## Zmiana konta przy limicie (`relay`, `limitAt`)
- `relay` przy sesji: kto po kolei przejmuje jej pracę, gdy kończy się limit. Każdy wpis to `{"agent", "model", "effort", "account"}`; bez `agent` zostaje ten sam agent. Może to być inne konto albo inny agent, np. `"relay": [{"account": "firma2"}, {"agent": "codex"}]`. Po ostatnim znowu przychodzi kolej na pierwszego.
- „Dwóch agentów przekazuje sobie pracę, gdy jeden jest blisko limitu, i tak w kółko” to jedna sesja z `relay`, a nie dwie sesje z połączeniami.
- Desk sam pilnuje limitu, prosi kończącą sesję o opis dla następcy i otwiera następcę w tej samej kopii kodu. Nie pisz o tym w `task`.
- `limitAt`: przy ilu procentach limitu oddać pracę (od 1 do 97, zwykle 90).
- Gdy limity wszystkich kont się skończą, workflow śpi i sam rusza po odnowieniu. Tak samo bez `relay`.

## Start o godzinie (`startAt`)
- `{"at": "23:00", "daily": true}`: karta proponuje właścicielowi tę godzinę, a on ją potwierdza kliknięciem. Bez `daily` tylko raz.

## Połączenia (`links`)
- `on` to wynik, po którym praca idzie tą drogą, np. `ok` albo `nie-przeszlo`. Sesja wybiera jeden z wyników swoich połączeń. Gdy ma tylko jedno i nie jest to `ok`, może też oddać `ok`, co kończy sprawę.
- Połączenie może iść wstecz i tworzy wtedy pętlę. Ta sama sprawa wraca do jednej sesji najwyżej `maxTries` razy.
- Powrót do sesji ze `start` kończy rundę i zaczyna następną.
- Sesja ze `start` może oddać listę pozycji. Każda nowa pozycja idzie dalej osobno, po kolei, a po powrocie Desk zapisuje ją jako jeden commit.
- Kilka połączeń z tym samym `on`: każda sesja dostaje całość. Z `"split": true` pozycje dzielą się między nie.
- Gdy kilka sesji dostaje naraz jedną poprawkę (np. dwie sprawdzają), Desk czeka na wszystkie. Zapisuje ją, gdy żadna nie odeśle jej do poprawy.

## Praca obok siebie (`forEach`)
- `"forEach": true` przy sesji: każda pozycja, która do niej trafi, dostaje osobną sesję i osobną kopię kodu, więc kilka robi się naraz. Desk sam łączy sprawdzone części w jedną gałąź. Użyj tego, gdy właściciel chce, żeby kilku agentów robiło części jednego zadania.
- Dalsze sesje na drodze części (sprawdzająca) też są osobne dla każdej części. Nie dawaj im `forEach`.
- Każdy wynik sesji z `forEach`, która zmienia kod, musi prowadzić do innej sesji, która część sprawdzi. Gdy w tym Desku jest więcej niż jeden dostępny agent, daj sprawdzającej innego agenta niż autorowi; w przeciwnym razie użyj dostępnego agenta w osobnej sesji. Sprawdzająca odsyła część do autora wynikiem `nie-przeszlo`.
- Części, które zmieniają to samo, wracają do autora, żeby połączył je ze złączoną pracą. Dlatego dziel zadanie tak, żeby części dotykały różnych plików.
- Ile sesji pracuje naraz, mówi `maxSessions` (domyślnie 3, najwyżej 12). Reszta czeka w kolejce.
- Po złączeniu wszystkiego Desk sam uruchamia testy projektu. Gdy nie przechodzą, zleca naprawę. `tests` w definicji to lista poleceń zamiast tych, które Desk znajdzie sam, np. `"tests": ["pnpm test koszyk"]`. Nie dodawaj sesji, która ma tylko łączyć zmiany albo uruchamiać testy na końcu.
- Gdy właściciel prosi o sprawdzenie całości na końcu (po złączeniu wszystkich części), dodaj osobną sesję z `"afterJoin": true` i `"access": "czyta"` (bez `forEach`). Desk uruchomi ją raz po złączeniu wszystkich części i przejściu testów projektu, w złączonej kopii kodu. Jeśli odeśle `"nie-przeszlo"`, Desk zleci poprawkę i sprawdzi całość ponownie. Nigdy nie stawiaj roli sprawdzającej całość w łańcuchu części bez `"afterJoin": true`, bo uruchomiłaby się osobno dla każdej części przed złączeniem.
- Gdy sesje zmienią skrypty albo ustawienia testów, Desk pokaże te pliki właścicielowi i uruchomi testy dopiero po jego zgodzie.
- Przykład: `podziel` (czyta, oddaje listę części) → `robi` (`forEach`, zmienia) → `sprawdza` (czyta, `nie-przeszlo` wraca do `robi`).
- To jest rój. Gdy właściciel pisze „rój”, „rojem”, „swarm” albo „kilku agentów naraz”, ułóż go tutaj i nie używaj w zamian własnych pomocników, zespołów ani worktree.
- Najkrótszy wzór, gdy części są znane od razu: dwie niezależne naraz, a każdą sprawdza ktoś inny. Nikt nie musi ich dzielić, bo stoją w `tasks`.
```json
{
  "version": 1,
  "id": "koszyk-i-stopka",
  "name": "Koszyk i stopka",
  "goal": "Poprawić koszyk i stopkę sklepu",
  "start": ["robi"],
  "roles": [
    {"id": "robi", "name": "Robi", "agent": "claude", "task": "Zrób podaną część i sprawdź testem to, co zmieniasz.", "access": "zmienia", "forEach": true},
    {"id": "sprawdza", "name": "Sprawdza", "agent": "codex", "task": "Przejrzyj zmiany tej części i uruchom jej testy. Odeślij, gdy coś nie działa.", "access": "czyta"}
  ],
  "links": [
    {"from": "robi", "to": "sprawdza", "on": "ok", "label": "gotowa część"},
    {"from": "sprawdza", "to": "robi", "on": "nie-przeszlo", "label": "do poprawy"}
  ],
  "tasks": [
    {"title": "Koszyk", "detail": "Suma koszyka ma uwzględniać rabat…", "to": "robi", "files": ["src/koszyk", "test/koszyk.test.ts"]},
    {"title": "Stopka", "detail": "Stopka ma pokazywać godziny otwarcia…", "to": "robi", "files": ["src/stopka", "test/stopka.test.ts"]}
  ],
  "maxSessions": 2
}
```

## Zadania (`leader`, `tasks`)
- `"leader": true` przy sesji: sama dzieli pracę i rozdaje zadania w trakcie, a po ich wynikach może dodać następne. Użyj tego, gdy właściciel daje jedno większe zadanie dla kilku agentów i nie wiadomo z góry, na co je podzielić. Taka sesja może być jedna, jest jedyna w `start`, ma `access: czyta` i nie ma `forEach`.
- Od niej prowadź połączenie z `"on": "zadanie"` do każdej sesji, której może dawać zadania. Zwykłe połączenia od niej (`ok`) są na koniec całości.
- Między zadaniami ta sesja śpi i nie zużywa limitu. Budzi ją Desk, gdy zadania się skończą albo staną. W `task` napisz jej, co ma być na końcu i po czym pozna, że całość jest gotowa. Jak rozdawać zadania, powie jej Desk.
- `maxTasks`: ile zadań najwyżej może powstać (domyślnie 20). Innych sesji, kont ani praw niż te na karcie ta sesja dać nie może.
- `tasks`: zadania znane już teraz, bez sesji, która je rozdaje, albo jako jej początek. Każde to `{"title", "detail", "to", "files", "after"}`. `to` to sesja, która je zrobi, `files` to pliki i foldery, których dotknie (w tym własne pliki testów tej części, np. `test/rabat.test.js`, gdy zadanie prosi o testy), a `after` to numery wcześniejszych zadań (od 1), na które czeka i których wynik dostanie.
- Zadania na tych samych plikach Desk puszcza po kolei. Pozycje listy oddawanej przez zwykłą sesję też mogą mieć `files`.
- Przykład: `dzieli` (`leader`, czyta) → `"on": "zadanie"` → `robi` (`forEach`, zmienia) → `sprawdza` (czyta, `nie-przeszlo` wraca do `robi`).

## Rozmowa między sesjami (`group`)
- Gdy sesje pracują obok siebie (`forEach`), mają wspólną tablicę. Uprzedzają się na niej o zmianach we wspólnym kodzie i pytają się nawzajem. Kto czeka na odpowiedź, nie zużywa limitu: budzi go Desk. Desk też sam ostrzega sesje, które zmieniają te same pliki.
- Jak pisać na tablicy, mówi sesjom Desk. W `task` możesz dodać, o czym mają się uprzedzać w tym projekcie, np. „Zmianę typów w `api.ts` zapowiedz na tablicy”.
- `group` przy sesji: wspólna nazwa dla kilku różnych sesji, np. `"group": "ekran"`. Wpis z `@ekran` trafia do nich wszystkich. Bez tego pola działają nazwy sesji i `@wszyscy`.

## Kilka wersji i wybór (`versions`, `pick`)
- „Zrób w trzech wersjach i wybierz najlepszą”: sesja z `forEach`, która zmienia kod, dostaje `"versions": 3` (od 2 do 5). Każdą sprawę zrobi tyle razy naraz, każdą wersję w osobnej kopii. Wersje zaczynają kolejno od `agent` i kont z `relay`, więc wpisz tam różnych agentów, żeby wersje się różniły.
- Potem wszystkie wersje idą do jednej sesji z `"pick": true` (czyta, bez `forEach`, nie w `start`). Ona je porównuje i wskazuje jedną. Tylko ta idzie dalej, a pozostałe zostają na swoich gałęziach. Wynikiem `nie-przeszlo` może odesłać wybraną do poprawy.
- Po drodze może stać sesja, która sprawdza każdą wersję osobno. Każda droga wersji musi się skończyć u sesji z `pick`, i tylko u niej.
- Wersje zużywają odpowiednio więcej limitu. Używaj ich tylko, gdy właściciel o nie prosi.
- „Niech sprawdzą to trzy różne modele”: to nie wersje, tylko trzy sprawdzające sesje z różnymi agentami. Od autora prowadź do każdej z nich połączenie z tym samym `on`, a od każdej `nie-przeszlo` z powrotem. Desk czeka na wszystkie i puszcza pracę dalej, gdy żadna jej nie odeśle.

## Koniec (`end`)
- `at` (GG:MM), `hours`, `rounds`, `emptyRounds` (rundy pod rząd bez nowych pozycji). Wystarczy pierwszy spełniony.
- Pętla bez końca dostaje 2 puste rundy albo 8 godzin.

## Gdy sesja utknie (`stuck`)
- `odloz`: sprawa czeka na właściciela, reszta idzie dalej (domyślnie). `zapytaj`: to samo i powiadomienie. `zdecyduj`: sesja raz decyduje sama.

## Czego Desk jeszcze nie umie
Samodzielnego scalania do main. Gdy właściciel o to prosi, powiedz mu to wprost i zaproponuj, co da się ułożyć teraz.
"#
    .into()
}
