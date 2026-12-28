# Desk steruje Deskiem na drugim komputerze

Stan kodu: `02fb9ef4`, 28.12.2026. To rozpoznanie i propozycja, żadna część nie jest zbudowana. Niczego nie sprawdzano między dwoma prawdziwymi komputerami.

Ścieżki bez folderu są w `apps/desktop/src-tauri/src`. **Kod** znaczy: przeczytane w źródle. **Przypuszczenie** znaczy: trzeba sprawdzić.

## Wniosek

1. Połączenie telefonu nadaje się na podstawę. Ma szyfrowanie, parowanie, prawa i cofanie dostępu, a po stronie komputera działa też na Windowsie.
2. Najważniejsze ograniczenie: **na Windowsie zdalnie działa czat, a terminal nie.** Podgląd i pisanie do terminala wymagają tmux, a Windows go nie ma. Pierwszy etap ma więc obsłużyć sesje w czacie.
3. Agenci i testy działają w Desku na PC, więc rozłączenie Maca ich nie zatrzymuje. Zatrzymuje je zamknięcie Deska na PC.
4. „Serwery Desk” to inna droga: sam terminal przez SSH i `apps/serve`, na Linuksie i macOS (`serve.rs:1`). Nie łączymy ich z tą funkcją.

## Jak działa dziś połączenie telefonu (kod)

| Część | Co robi | Gdzie |
| --- | --- | --- |
| Transport | iroh (QUIC), wprost w sieci domowej, przez internet albo przez przekaźnik; jedna prośba i jedna odpowiedź JSON na strumień | `remote.rs:1`, `remote.rs:2520` |
| Strona pytająca w Ruście | funkcja `call` jest w Desku; w telefonie robi to osobna biblioteka | `remote.rs:2555`, `apps/mobile/native/desk-iroh/src/lib.rs` |
| Rozmowy, boty, czat w kafelku | Rust pyta otwarte okno Deska i czeka na odpowiedź | `phone_window.rs:58`, `apps/desktop/src/phone/bridge.ts:147` |
| Limity | odpowiedź do 1 MB, 16 strumieni naraz, wiadomość do 8 KB, plik do podglądu 400 KB, załącznik 40 MB | `remote.rs:37`, `remote.rs:41`, `phone.rs:284`, `phone.rs:815`, `phone.rs:883` |
| Odświeżanie | telefon pyta co chwilę; Desk nie wypycha treści rozmowy | `apps/mobile/src/desk/usePoll.ts:7`, `phone.rs:509` (`only_new`) |
| Jeden komputer naraz | nowe parowanie zastępuje poprzednie | `apps/mobile/src/useDeskTransport.ts:220` |

## Ekrany

„Działa” znaczy, że komputer z Deskiem już dziś odpowiada na taką prośbę. Na Macu nie ma jeszcze żadnego ekranu, który by o to pytał: to brakuje wszędzie.

| Ekran | Dziś | Czego brakuje | Gdzie |
| --- | --- | --- | --- |
| Sesje: lista i stany | działa, także z Windowsa | tytuł i ostatnie słowa sesji w terminalu na Windowsie | `phone_host.rs:396`, `lib.rs:468` |
| Sesje: czat w kafelku | działa: treść, wysłanie, zatrzymanie, kolejka, model, uprawnienia, konto | pełna treść kroków (dziś 30 ostatnich tur i 200 wierszy zmian na plik) | `phone.rs:293`, `phone.rs:627`, `apps/desktop/src/phone/phoneChat.ts:41` |
| Sesje: terminal | macOS i Linux: ostatnie wiersze i wybrane klawisze. **Windows: odmowa** „remote access needs tmux sessions” | odczyt i pisanie do ConPTY po nazwie sesji, ciągły strumień zamiast zdjęć | `backend.rs:246`, `backend.rs:275`, `backend.rs:280`, `phone_host.rs:92` |
| Nowa sesja | działa: projekt, agent, gałąź, konto, pierwsze zadanie | na Windowsie zadanie dojdzie pewnie tylko do sesji w czacie, a dziś nowa sesja domyślnie jest terminalem | `phone_host.rs:726`, `phone_host.rs:802`, `apps/desktop/src/lib/tileChat.ts:58` |
| Projekty | działa: do 60 projektów | grupy, kolory, ukrywanie, zakładanie nowego projektu | `phone_host.rs:698` |
| Prośby o zgodę i pytania | działa | pokazanie prośby na Macu i nazwy komputera | `remote.rs:2347`, `phone.rs:176` (`Answer`) |
| Rozmowy | działa: lista, nowa, nazwa, przeniesienie, usunięcie | karty tymczasowe, pełna historia | `phone.rs:185` (`Talks`) |
| Pliki | tylko podgląd listy i tekstu, bez plików ukrytych i kluczy | zapis, szukanie, podgląd stron | `phone.rs:852`, `phone.rs:870` |
| Powiadomienia | działa: skrzynka i odpowiedzi | pobieranie jej w tle, gdy na ekranie jest Mac | `phone_host.rs:108` |
| Start | częściowo: skrzynka, limity, sesje, „Kończę na dziś” | złożenie ekranu | `phone_host.rs:107`, `phone_host.rs:134` |
| Konta i limity | działa odczyt | logowanie i dodawanie kont: celowo nie zdalnie | `phone_host.rs:858` |
| Boty | działa: lista, zapis, uruchomienie, pamięć | dziennik i kanały | `phone.rs:196` (`Bots`) |
| Makiety | działa: podgląd i decyzja | zapis wersji | `phone_host.rs:114` |
| Rój | działa: lista, plan, start, pauza, scalenie | schemat na żywo | `phone.rs:274` (`Swarms`) |
| Przegląd (git), Workflow, Docker, Serwery, Skille, Automatyzacje | brakuje | żadna akcja telefonu tego nie obejmuje, poza sprawdzaniem frontu | `phone.rs:135` (`Action`) |
| Przeglądarka agenta | brakuje | strona działa w oknie na PC; obraz trzeba by przesyłać | `phone.rs:135` |
| Ekran, mysz, odblokowanie komputera | **nie da się na Windowsie**, tylko macOS | nie jest potrzebne do tej funkcji | `screen/mod.rs:213`, `screen/mod.rs:244`, `screen/mod.rs:265` |
| Budzenie komputera | tylko macOS podaje adres do budzenia | adres karty sieciowej z Windowsa | `phone_host.rs:267` |
| Głos i gesty, Opcje | nie ma sensu zdalnie | zawsze dotyczą komputera, przy którym się siedzi | decyzja w makiecie |

### Czego jeszcze brakuje między dwoma Deskami (kod)

- Desk nie ma strony pytającej: listy zapamiętanych komputerów, klucza do nich i ekranów na cudzych danych.
- Odpowiedź o komputerze nie zawiera wersji Deska ani listy umiejętności (`remote.rs:482`, `phone_host.rs:248`).
- Sparowanie nie pyta osoby przy komputerze. Wystarczy ważny kod (`remote.rs:1981`).
- Widok sesji w terminalu nie przełącza się zdalnie na czat (`apps/desktop/src/phone/bridge.ts:397`).

## Praca po rozłączeniu

- **Kod:** strumień i prośba kończą się same, a agent zostaje w Desku na PC. Wyłączenie zdalnego dostępu kończy tylko rozmowy głosowe (`remote.rs:1804`).
- **Kod:** na Windowsie sesje kończą się z Deskiem (`native.rs:1`). Na macOS i Linuksie z tmux zostają (`backend.rs:117`).
- **Kod:** po restarcie zdalny dostęp wraca sam, gdy jest sparowane urządzenie, a Desk nie był zablokowany (`remote.rs:3002`). Sam Desk musi ktoś włączyć: nie znalazłem w kodzie uruchamiania razem z systemem.
- **Kod:** Desk umie nie dopuścić do uśpienia Windowsa (`coffee.rs:378`).
- **Przypuszczenie:** zminimalizowane okno na Windowsie może odpowiadać wolniej, bo czat obsługuje strona w oknie. Trzeba to zmierzyć na maszynie z Windowsem przed pierwszym etapem.

## Bezpieczeństwo

### Jak jest i co proponuję

| Pytanie | Dziś dla telefonu (kod) | Dla drugiego komputera (propozycja) |
| --- | --- | --- |
| Kto może się połączyć | urządzenie z jednorazowym kodem: 128 bitów, 5 minut, jedno użycie (`remote.rs:1342`). Potem poznaje się je po kluczu (`remote.rs:1999`) | to samo **i pytanie na PC** z krótkimi znakami do porównania, bo kod przechodzi przez schowek |
| Prawa | sześć osobnych: sesje, zgody, ekran, zasilanie, odblokowanie, pliki (`phone.rs:15`). Sprawdzane przy każdej prośbie (`remote.rs:2018`) | trzy: sesje, zgody, pliki. Bez ekranu, zasilania i odblokowania hasłem |
| Cofnięcie | działa od następnej prośby. Wynik rozpoczętej jest wstrzymany, gdy prawo zabrano w trakcie (`remote.rs:1910`, `remote.rs:2031`) | to samo, z PC. Zgubiony Mac: odłączyć go na PC |
| Blokada Deska na PC | zatrzymuje sesje, zgody i pliki (`remote.rs:2024`) | to samo. Blokada samego Windowsa nie przeszkadza (przypuszczenie, do sprawdzenia) |
| Blokada Deska na Macu | nie dotyczy | musi zasłonić także pracę na PC i wstrzymać prośby z Maca |
| Zgody | liczy się odpowiedź na dokładnie tę prośbę; spóźniona dostaje „stale” (`remote.rs:2354`) | prośba jest na obu ekranach, liczy się pierwsza odpowiedź |
| Hamulec | sprawdza polecenie tam, gdzie działa agent (`docs/SAFETY_BRAKE.md`) | **na PC**, niezależnie od Maca. Karta na Macu tylko pokazuje i odpowiada |
| Zgoda dana wcześniej w pytaniu | odpowiedź z telefonu z prawem do zgód liczy się jak przytrzymany przycisk (`brake/consent.rs:225`) | Mac ma wymagać przytrzymania i dopiero wtedy wysłać odpowiedź. Program na Macu nie może jej podrobić |

**Trzeba powiedzieć wprost:** prawo do sesji i zgód daje w praktyce wszystko, co może konto użytkownika na PC, bo agent uruchamia tam polecenia. Dlatego okno na PC mówi „łącz tylko swój komputer”.

### Co nigdy nie idzie przez połączenie

- Hasła do kont i komputera, tokeny, klucze API, pliki logowania agentów, klucz połączenia (`remote-key`). Agenci używają kont zalogowanych na PC.
- Odblokowanie komputera hasłem. Telefon ma taką akcję (`phone.rs:217`); drugi komputer ma jej nie dostać nawet na prośbę.
- Pliki ukryte, klucze i `credentials`: dzisiejszy filtr zostaje (`phone.rs:824`).
- Dowolna komenda okna. Nowe akcje dopisujemy po nazwie, każda z własnym prawem, tak jak dziś w `phone.rs:319`.

Granica tej obietnicy: filtr patrzy na nazwy plików. Jeśli agent sam wypisze sekret w rozmowie albo w wyniku polecenia, tekst przejdzie razem z rozmową. Dziś jest tak samo na telefonie. Treść jest szyfrowana między urządzeniami, więc przekaźnik jej nie czyta.

## Propozycja techniczna

- Ten sam transport, magazyn urządzeń i prawa. Do urządzenia dochodzi rodzaj: telefon albo komputer.
- Właścicielem rozmowy zostaje okno na PC, tak jak przy telefonie. Mac nie prowadzi drugiej kopii, więc nie ma sporu o kolejkę i zgody.
- Akcja `Chat` dostaje pole „pełna treść”: PC oddaje tury w swoim kształcie, a Mac rysuje je tym samym czatem co lokalne. Do tego czekanie na zmianę zamiast pytania co 2 s.
- Nie przekazujemy w ciemno wszystkich komend okna. `lib.rs` rejestruje ich ponad 500 i wiele daje pełny dostęp do dysku.

## Etapy, każdy to osobne wydanie

| Etap | Co daje | Nowy Desk |
| --- | --- | --- |
| **1. Zlecam na PC** | Parowanie z pytaniem na PC, wybór komputera, lista projektów i sesji, nowa sesja w czacie, rozmowa z załącznikami, zatrzymanie, model, zgody i pytania, powiadomienia z PC, wszystkie stany łącza | na obu |
| **2. Reszta dnia** | Rozmowy, podgląd plików, Start, limity, makiety, boty. Większość akcji już jest | na Macu; na PC, gdy dojdzie nowa akcja |
| **3. Terminal i zmiany** | Terminal na żywo także z Windowsa (ConPTY), Przegląd zmian i git, zapis plików | na obu |
| **4. Wygoda** | Budzenie PC z sieci, start Deska z systemem, odłączenie z telefonu, Rój i workflow | na obu |

Pierwszy etap wystarcza koledze: wybiera projekt na PC, zleca zadanie, odpowiada na zgody, zamyka Maca i wraca. Czego nie zrobi: nie otworzy terminala PC i nie przejrzy całego repozytorium.

Sesja otwarta na PC jako terminal będzie w etapie 1 na liście, ale zamiast treści pokaże „Ta sesja jest w terminalu. Otwórz ją na PC albo zacznij nową w czacie”. Przyciski, których etap 1 nie obsługuje na PC (Rój, Wytrwały, panel po prawej), zostają na miejscu, są nieaktywne i mówią dlaczego.

### Gdy wersje się różnią

- Każdy Desk od etapu 1 podaje wersję i listę umiejętności w odpowiedzi `Computer`. Ekran pokazuje się, gdy obie strony go znają.
- Brak wersji w odpowiedzi znaczy: Desk sprzed etapu 1. Mac pokazuje „Zaktualizuj Deska na PC” i nic nie próbuje robić. Dokładnego numeru starego Deska nie poda, bo ten go nie wysyła.
- Nieznana akcja jest dziś odrzucana jako `bad_request`, bez skutków ubocznych (`remote.rs:2496`). Nowszy Mac nie popsuje więc starszego PC.
- Gdy starszy jest Mac, ten sam ekran prowadzi do aktualizacji na Macu.
- Telefony działają bez zmian: nowe pola są dodatkowe.

## Do sprawdzenia przed budową

1. Mac i Windows w jednej sieci oraz przez internet (maszyna OSMates): czat, opóźnienie, 30 minut bez Maca, powrót.
2. Zminimalizowane okno i zablokowany Windows: czy czat dalej odpowiada.
3. Długa rozmowa przy limicie 1 MB na odpowiedź.
4. Dwa urządzenia naraz (telefon i Mac): 16 strumieni jest wspólnych dla wszystkich.

## Makieta

Artefakt „Desk: praca na drugim komputerze”. Źródło i sposób budowania: `docs/mockups/drugi-komputer/README.md`.

Przy okazji: w układzie Windows skrót `Ctrl+Shift+1` nie zostawia miejsca na nazwę karty sesji. Widać to w podglądzie z platformą `Win32`, także bez zmian z tej makiety. W aplikacji na Windowsie nie sprawdzano.
