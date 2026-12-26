# Automatyzacje: e-mail, duet i raport repozytorium

## Kanał e-mail

W `Automatyzacje i boty` otwórz `Kanały automatyzacji`. Włącz e-mail, wpisz serwer, port, sposób szyfrowania (TLS albo wymagany STARTTLS), login i adres nadawcy. Hasło jest polem zapisu i trafia wyłącznie do systemowego pęku kluczy; plik `automation-channels.json` zawiera ustawienia i identyfikator wpisu, nie hasło. Zmiana serwera lub loginu wymaga ponownego podania hasła. Na systemie bez obsługi pęku kluczy zapis zwraca błąd, nie zapisuje sekretu w pliku.

Zapis ustawień nie wysyła wiadomości. Przycisk `Wyślij wiadomość testową` wysyła jedną wiadomość tylko na wpisany adres, po osobnym kliknięciu i zapisaniu ustawień. W każdym bocie wybierz `E-mail` i odbiorcę. Zapis bota oznacza zgodę na wysyłanie jego wyników pod ten adres. Agent nie dostaje hasła ani możliwości zmiany odbiorcy. Wyłączenie kanału, zmiana odbiorcy lub usunięcie bota podczas pracy blokuje późniejsze doręczenie. SMTP nie ponawia wysyłki automatycznie, żeby uniknąć dwóch kopii. Błąd jest widoczny w historii przebiegu.

Poświadczenie jest przekazywane klientowi SMTP przez stdin, nie przez argumenty procesu ani plik. Tymczasowy plik zawiera tylko MIME wiadomości, ma prywatne uprawnienia i jest usuwany także po błędzie. Odpowiedzi serwera nie są dopisywane do komunikatu błędu.

## Claude + Grok

W kanałach można podać klucz xAI i identyfikator modelu. Po zaznaczeniu duetu dla konkretnego bota Claude wykonuje jedną pracę z dotychczasowymi uprawnieniami, a Grok dostaje tylko treść polecenia i wynik do jednego sprawdzenia. Jest to jawna płatna operacja API. Grok nie dostaje narzędzi, dostępu do plików ani pętli samodzielnych poprawek. Wynik pokazuje oddzielnie wykonanie i recenzję. Błąd recenzji nie jest przedstawiany jako sukces; pierwotny wynik zostaje widoczny.

Puste pole modelu wyłącza konfigurację recenzenta i usuwa zapisany klucz. Stare boty nie włączają automatycznie duetu ani e-maila. Konfiguracja kanałów nie jest dostępna przez MCP; istniejące narzędzia MCP zachowują ustawienia wybrane przez człowieka i nie mogą zmienić odbiorcy, włączyć ani wyłączyć e-maila.

## Zdalny raport, nie zdalny agent

Dostępny jest wyłącznie oddzielnie zatwierdzony raport z hosta już zapisanego w Desku, ręcznie albo według harmonogramu. Wybór hosta ustawia Claude w trybie `Tylko odczyt`; właściciel podaje folder repozytorium i potwierdza odczyt. Wymagany jest wcześniej zapisany klucz hosta i dostęp bez interaktywnego pytania. Nie ma `ProxyJump`, przekierowań, wykonywania lokalnego polecenia ani ponownego używania tunelu. Błąd połączenia kończy raport, a nie uruchamia innego hosta.

Raport zawiera **nazwy zmian w indeksie Git oraz ostatnie 10 commitów**. Zmiany poza indeksem, nowe pliki poza indeksem i treść plików nie są odczytywane. Celowo nie wykonuje `git status`: odczyt statusu może uruchomić filtry repozytorium. Stałe polecenia pomijają zewnętrzne programy diff/textconv, sygnatury, hooki, fsmonitor i submoduły. Timeout i rozmiar wyjścia są ograniczone. Wyjście jest traktowane jako dane, otrzymuje je dostawca Claude w celu podsumowania; proces uruchomiony na tym komputerze nie ma narzędzi.

To nie jest pełna realizacja dowolnych botów pracujących na zdalnym serwerze. Nie uruchamiamy modelu ani poleceń wybranych przez model na serwerze. Rozszerzenie wymaga osobnego zakresu i kontroli uprawnień.

## Boty budzone zdarzeniem

Kod: `automations/wakes.rs` (kiedy bot rusza), `automations/folder.rs` (pliki), `automations/events.rs` (źródła), `automations/webhook.rs`.

- **Źródło tylko porównuje.** Zna nazwy, rozmiary, daty i numery. Agent startuje dopiero wtedy, gdy coś na niego czeka, więc samo pilnowanie nie zużywa limitu. Treści z zewnątrz (tytuł PR, ciało webhooka) nie trafiają do polecenia.
- **Wyzwalacz `fileChange`**: `glob` względem `folder`, a bez niego względem projektu. `added`: tylko nowe pliki. `task`: co bot ma z nimi zrobić. Pomijane są `.git`, `node_modules`, ukryte i tymczasowe nazwy; najwyżej 20 000 plików.
- **Obraz źródła** leży w `automations/events/<skrót>.json`. Dlatego plik, który przyszedł, gdy Desk był zamknięty albo Mac spał, jest widać przy pierwszym sprawdzeniu. Sprawdzenie jest po sygnale systemu i co 2 minuty. Pierwsze po zapisaniu rutyny albo po przerwie tylko zapamiętuje stan. Razem z nim zapamiętuje, dokąd folder naprawdę prowadzi: gdy dowiązanie zostanie podmienione, bot staje i mówi o tym, zamiast czytać inne miejsce. Wzorzec też nie wyprowadzi go poza folder.
- **Kolejka** jest w `automations.json` (`wakes`). Zdarzenie jest zapisane, zanim cokolwiek ruszy, a przebieg zabiera je w tym samym zapisie, w którym powstaje. Ten sam klucz nie budzi drugi raz. Jeden przebieg bierze do 50 zdarzeń.
- **Kiedy rusza** decyduje jedna funkcja `hold`, z której korzysta też ekran. Kolejność: trzy nieudane prace z rzędu, limit dnia, noc, trwająca praca, tempo, łączenie (2 minuty, dłużej gdy plik wciąż się zapisuje, najwyżej 4).
- **Ustawienia** są wspólne dla bota: `wake: { pace: now | hourly | daily, limit: 10, night: true }`. Starszy `dailyLimit` działa dalej i liczy wszystkie przebiegi.
- **Noc** to cisza po „Kończę na dziś” albo godziny ciszy z ustawień telefonu (zwykle 22–7), także gdy sama cisza jest wyłączona.
- **Zmiany samego bota**: Desk nie odróżni ich od plików właściciela. Plik, który przyszedł w trakcie pracy, budzi bota jeszcze raz, a to, co przyjdzie podczas tej drugiej pracy, czeka na następne obudzenie.
- **Źródło nie działa**: stan widać od razu, powiadomienie jest raz (po trzeciej próbie), kolejne próby są co minutę i coraz rzadziej, najwyżej co godzinę. „Sprawdź ponownie” pyta od razu.
- **„Obudź teraz”** i **„Spróbuj teraz”** omijają noc, limit i przerwę po błędach. Po błędach oddają botowi też to, co miały nieudane prace.
- **Czego nie ma**: czytania plików od obcych osób bez narzędzi i haseł. Dlatego formularz nie zapisze folderu, do którego wkładają pliki inni, a agent (`create_bot`, `update_bot`) wskaże tylko folder wewnątrz znanego projektu. Rutyny właściciela na innym folderze może zostawić albo usunąć, ale nie zmienić. Folder spoza projektu dodaje właściciel w Rutynach.

## Weryfikacja

Testy używają pamięciowego pęku kluczy, atrap transportu SMTP i xAI oraz konfiguracji hosta `.test`. Nie wysyłają e-maila, nie wykonują SSH i nie uruchamiają modeli. Pełne wyniki bramek i lista ograniczeń są w raporcie zadania. Rzeczywista dostawa SMTP, systemowy pęk kluczy, API recenzenta i połączenie z docelowym serwerem wymagają osobnego odbioru przez właściciela.
