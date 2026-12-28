# Własne workflow, etap 3 (rój): silnik. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Jedno zadanie dzieli jedna sesja, kilka robi części w osobnych kopiach, inny agent sprawdza każdą, a Desk łączy je w jedną gałąź i oddaje dopiero po zielonych testach.

**Architecture:** Ten sam silnik `flow/`. Sprawa dostaje *część* (`Part`): numer, własną kopię i gałąź zbiorczą. Sesje pracujące nad częścią to osobne wpisy w `run.roles` pod kluczem `rola~numer`, więc konta, sen, nadzór i restart działają dla nich bez zmian. Łączenie, kolejność plików, tablica i budzenie to stany i zdarzenia w `Run`; git, testy, zużycie i zamykanie sesji robi `Host`.

**Tech Stack:** Rust (Tauri 2), `packages/protocol`, React 19 (tylko odporność obecnego ekranu).

**Spec:** `docs/superpowers/specs/2026-12-22-wlasne-workflow-design.md` (etap 3)

## Global Constraints

- `run.rs` zostaje czystą maszyną stanów bez zegara i plików. Kolejności, limitów, pętli i końca pilnuje program.
- Zapisane przebiegi i definicje z etapów 1 i 2 działają dalej, skrót starej definicji się nie zmienia (`4981e64b…`). Zachowanie bez nowych pól zostaje takie samo.
- Domyślnie 3 sesje naraz, najwyżej 12 na tym komputerze (łącznie we wszystkich przebiegach).
- Start tylko po kliknięciu na karcie. Rozdający zadania nie przekroczy liczby zadań, sesji, agentów, praw ani końca z karty.
- Tekst od agenta i z tablicy to dane w ogrodzeniu, autora wpisu podaje Desk.
- Scalanie do main: kliknięcie właściciela, zielone testy, lokalnie, bez push.
- Czego nie wiadomo, jest `null`, nie zero.
- Ekranu nie przebudowujemy. Stary silnik (`orchestrator.rs`, `workflow.rs`, `manager.rs`) zostaje.

## Decyzje

| Sprawa | Rozstrzygnięcie |
|---|---|
| „Dla każdego” | `forEach: true` przy sesji. Każda sprawa, która do niej trafi, staje się częścią: kopia `<sesja>--<nr>`, gałąź `wf/<przebieg>/<sesja>--<nr>` z czubka gałęzi zbiorczej (`copy` tej sesji). Kolejne sesje na drodze sprawy pracują w tej samej kopii, każda jako osobna sesja `sesja~nr`. |
| Sprawdzanie | Definicja, w której zmiana kodu z części może się skończyć bez innej sesji, jest odrzucana. Przy pierwszym posadzeniu sprawdzającego Desk wybiera z jego kont innego agenta niż autor. Ten sam agent u obu: ostrzeżenie na karcie. |
| Łączenie | Commit w kopii części, potem `merge --no-ff` w kopii zbiorczej, po jednej części naraz. Konflikt: kopia zbiorcza czysta, w kopii części leży rozpoczęte złączenie ze znacznikami, sprawa wraca do autora i znów do sprawdzenia, najwyżej `maxTries` razy, potem pytanie. |
| Testy po złączeniu | Uruchamia je Desk w kopii zbiorczej, gdy nic innego nie jest w toku, przez kolejkę „Płynnej pracy”, hamulec i czyste środowisko (`proof::runner::execute`). Polecenia: pole `tests` z karty albo rozpoznane w projekcie. Czerwone: nowa część naprawcza, po `maxTries` pytanie. Rozdający czeka na nią jak na zadanie, ale nie liczy się ona do `maxTasks`. Projekt bez testów: przebieg mówi wprost „niesprawdzone testami”. |
| Zgoda na testy | Karta pokazuje polecenia, które Desk uruchomi po złączeniu. Sesje mogą mieć ograniczone prawa, a testy Deska ich nie mają. Dlatego gdy praca sesji zmieni to, co te polecenia uruchamiają (skrypty i konfiguracja testów w każdym pakiecie, także niezapisane w commicie), Desk najpierw pyta właściciela. Nowe zależności ze zwykłego rejestru nie pytają; adres spoza niego w `package.json`, `Cargo.toml` albo w pliku blokady pyta. To nie jest piaskownica: same testy też są kodem sesji i karta to mówi. Bez zgody wynik jest „niesprawdzony testami”. Test, który przekroczył czas, jest czerwony. |
| Rozdawanie zadań | `leader: true` (jedna sesja, startowa, tylko czyta). Połączenie `on: "zadanie"` mówi, komu może dawać zadania. `maxTasks` 1–100, domyślnie 20. Gdy zadania trwają, jej sprawa czeka (`waiting`), nie zajmuje miejsca i nie zużywa tokenów. Budzi ją Desk, gdy nic już samo nie idzie dalej: zadania są zrobione, złączone i sprawdzone testami albo stoją i czekają na właściciela. Przebieg z rozdającym ma jedną rundę: całość kończy jego wynik. |
| Tablica | Wpisy `post` w `run.bus`, tylko dopisywane, najwyżej 20 na sprawę. `@nazwa`, `@nazwa-2`, `@grupa`, `@wszyscy`. Sesja, która czeka (`wait`), wraca do pracy po wzmiance. Po 10 minutach ciszy budzi ją Desk, za drugim razem pyta właściciela. |
| Wspólne pliki | `files` przy zadaniu lub pozycji. Części z tymi samymi ścieżkami idą po kolei. Co 30 s Desk czyta z gita, co się w kopiach zmieniło; wejście w cudze pliki daje wpis Deska i wiadomość do obu. |
| Trzy wersje | `versions: 3` przy sesji „dla każdego” i `pick: true` przy wybierającej. Wersje powstają obok siebie, łączona jest tylko wybrana, gałęzie pozostałych zostają. |
| Trzy modele sprawdzają | Trzy połączenia z tym samym `on` (już jest); w kopii części sprawdzający czytają równocześnie. |
| Otwarta sesja | `session: "<slug>"`. Dostaje ścieżkę kopii w poleceniu i pracuje w niej, jej własnego folderu Desk nie rusza, nie zamyka jej i nie budzi po limicie. |
| Zużycie | `run.sessions[slug]`: rola, agent, konto, tokeny. Claude z zapisu rozmowy (bez powtórzeń po `message.id`), Codex z `token_count`, inni `null`. Udział sesji w limicie konta: `null`, bo na jednym koncie pracuje kilka sesji i nie ma z czego go uczciwie policzyć. |
| Zatrzymanie jednej | `flow_stop_session`: tura przerwana, sprawa i jej kopia czekają nietknięte (`stopped: true`), miejsce bierze następna. `flow_resume_session` daje ją dalej od tego miejsca, bez pytania. |
| Zatrzymanie wszystkich | W przebiegu z `forEach` pauza przerywa trwające tury, a „Wznów” rusza je od tego samego miejsca. Zatrzymana wcześniej pojedynczo stoi dalej. Zwykłe workflow: tury się dokańczają, jak dotąd. |
| Main | `flow_merge`: tylko po końcu przebiegu. Gdy main się nie ruszył i testy są zielone, przesunięcie do przodu; inaczej próba w osobnej kopii z testami. Każda przeszkoda: nic się nie zmienia i jest powód. |
| Cofnięcie | `flow_unmerge`: main wraca na commit sprzed scalenia tylko wtedy, gdy stoi dokładnie na scalonym i nie ma niezapisanych zmian w tych plikach. Inaczej odmowa z powodem. |
| Poprawka gotowej zmiany | `flow_fix`: skończony przebieg rusza dalej z nową częścią (słowa właściciela), kopia zbiorcza zostaje ta sama. |
| Podział przed startem | `tasks` w definicji: te same zadania, które dałaby rozdająca sesja, znane już na karcie. Bez tego pola podział powstaje w trakcie. |
| Liczby z karty | `flow_run` przyjmuje `maxSessions` i `endAt` na ten przebieg. Nowa wersja definicji przynosi swoje. |
| Przebieg od początku do końca | `run.log`: po każdym zdarzeniu silnik porównuje, co robi każda sesja, i dopisuje wpis, gdy to się zmieniło. Najwyżej 2000 wpisów. |
| Kłopot | `Job.trouble`: test, sprawdzenie albo konflikt, próba i z ilu; znika po oddaniu poprawki. |
| Wynik | `run.outcome` na koniec: zdanie, lista zrobionych spraw, kto sprawdził i ile zwrócił, pliki z liczbą linii. Liczba testów, gdy da się ją odczytać z wyjścia, inaczej `null`. |

## Review Focus

1. Desk ginie między złączeniem w gicie a zapisem przebiegu: część jest złączona raz (Task 1).
2. Autor zostawia znaczniki konfliktu i oddaje „ok”: nie wchodzą do gałęzi zbiorczej (Task 1).
3. Rozdający oddaje „ok”, gdy zadania trwają albo testy są czerwone: przebieg nie jest gotowy (Task 2).
4. Wszyscy czekają na siebie: Desk budzi, zamiast stać bez powodu (Task 3).
5. Właściciel ma niezapisane zmiany w plikach, które zmienia scalanie do main: nic nie ginie, jest powód (Task 4).

## Pliki

| Plik (`apps/desktop/src-tauri/src/flow/`) | Za co odpowiada |
|---|---|
| `def.rs`, `guide.rs` (nowy) | nowe pola i ich sprawdzanie; przewodnik dla agenta |
| `run/parts.rs` (nowy) | części, kopie, łączenie, testy po złączeniu, wersje |
| `run/leader.rs` (nowy) | rozdawanie zadań i czekanie na nie |
| `run/board.rs` (nowy) | tablica, wzmianki, cisza, wspólne pliki |
| `run/swarm.rs`, `run/chaos.rs` | testy roju, losowe przebiegi |
| `copies.rs` | kopia z innej gałęzi, złączenie, konflikt, sprzątanie, main |
| `checks.rs` (nowy) | testy projektu w tle |
| `spent.rs` (nowy) | tokeny z zapisów rozmów |
| `runner.rs`, `host.rs`, `tools.rs`, `prompt.rs` | nowe skutki, narzędzia, treści |
| `packages/protocol/src/index.ts`, `lib/api.ts`, `routes/flow/flowModel.ts` | typy, dwie komendy, odporność ekranu |

---

### Task 1: „Dla każdego”, łączenie, sprawdzanie, testy

**Produces:** `Role.for_each`, `Definition.tests`, `def::base(id) -> &str`, `run::Part { no, copy, into, author, files, touched }`, `Job.part`, `JobState::Merging`, `CopyRun { into, tests, untested }`, `Effect::{Merge, Close, DropCopy}`, `Event::{Merged, Conflict, Dropped, Tested}`, `Host::{merge, close, drop_copy, test}`, `copies::{make_from, merge, drop_merged}`.

- [x] Testy: dwie części naraz w osobnych kopiach; limit sesji; konflikt wraca do autora i przechodzi przez sprawdzenie; `maxTries` konfliktów kończy się pytaniem; zielone testy → koniec, czerwone → naprawa → pytanie, brak testów → powód; restart w stanie `Merging` i w trakcie testów; sprawdzający z innym agentem.
- [x] `copies`: złączenie dwa razy daje jeden commit; konflikt zostawia kopię zbiorczą czystą; pozostawione znaczniki; kopia z niezapisaną pracą zostaje.
- [x] Kod, chaos z częściami, commit.

### Task 2: Rozdawanie zadań

**Produces:** `Role.leader`, `Definition.max_tasks`, `Task { title, detail, to, files, after }`, `Event::Tasks`, `JobState::Waiting`, narzędzie `workflow_add_tasks`.

- [x] Testy: tylko ta sesja; limity z karty; `after`; czeka bez zajmowania miejsca; budzi się po ostatnim zadaniu z wynikami; „ok” przy trwających zadaniach odrzucone; restart.
- [x] Kod, przewodnik, commit.

### Task 3: Tablica i wspólne pliki

**Produces:** `BusKind::Post`, `BusMsg.mentions`, `Event::{Board, Told, Touched}`, `Effect::Tell`, `Host::touched`, narzędzie `workflow_board`.

- [x] Testy: wzmianki i grupy; podszycie się pod właściciela lub Deska jest tylko tekstem; czekający bez tur; cisza; wszyscy czekają; te same pliki po kolei; wejście w cudze pliki.
- [x] Kod, przewodnik, commit.

Decyzje: wzmianka to klucz sesji (`robi~2`), jej rodzaj (`robi`) albo `*`; grupa zamienia się na rodzaje przy zapisie. Pracująca sesja dostaje wpisy najwyżej co 30 s, w jednej wiadomości. Cisza to 10 minut: jedna tura na dokończenie bez odpowiedzi, potem pytanie do właściciela. Gdy nic poza czekaniem się nie rusza, ta tura przychodzi od razu, po jednej sesji naraz. Najwyżej 20 wpisów na sprawę.

### Task 4: Wzory, otwarta sesja, zużycie, zatrzymywanie, main

**Produces:** `Role.{versions, pick, session, group}`, `Run.{sessions, main, log, outcome}`, `Job.trouble`, `Event::{Usage, StopRole, ResumeRole, Main, Fix}`, komendy `flow_stop_session`, `flow_resume_session`, `flow_merge`, `flow_unmerge`, `flow_fix`, `flow_diff`.

- [ ] Testy dla każdego punktu, restart w trakcie, chaos z wersjami i zatrzymywaniem. `log` po restarcie jest ciągły; cofnięcie po nowym commicie na main odmawia.
- [ ] Uprawnienia komend, zgodność z typami (`packages/protocol`, `api.ts` są gotowe; `flowModel.ts` należy do sesji ekranu), commit.

**Stan przy wstrzymaniu (2026-12-27).** Z Taska 4 gotowe są: zatrzymywanie i wznawianie, opcje startu, wersje, otwarta sesja. Braki:

- `run/story.rs` (zużycie, dziennik, kłopot, wynik) i `run/home.rs` (scalanie, cofnięcie, poprawka) to szkice: niepodłączone w `run.rs`, nigdy nie kompilowane. Aplikacja ich nie używa.
- Brak pól `sessions`, `log`, `outcome`, `main` w `Run`, czytnika tokenów (`spent.rs`), części gitowej w `copies.rs` oraz komend `flow_merge`, `flow_unmerge`, `flow_fix`, `flow_diff` z uprawnieniami.
- Otwarta sesja, trzy uwagi z przeglądu do naprawy przed wydaniem: (1) `Flows::open_already` porównuje samo `flow_id`, więc ten sam workflow w innym projekcie może zająć tę samą sesję, a sprawdzenie nie jest pod tą samą blokadą co dodanie przebiegu; (2) przy starcie i otwarciu sprawdzany jest agent, a nie konto; (3) sesja może należeć do innego projektu.
- Ekran musi rozróżnić przegraną wersję (`FlowJob.version.state = lost`) od dołączonej części: obie mają stan `done`.

### Task 5: Próba i sprawdzenie całości

- [ ] `cargo test --lib`, `FLOW_SEEDS=5000`, clippy, `pnpm check`, testy JS na Colabie.
- [ ] Próba na prawdziwych agentach (najwyżej 4) na sztucznym repozytorium, bez okien. Sprzątanie.
- [ ] Odhaczenie etapu 3 w specyfikacji.
