# Co Desk na komputerze wysyła i zapisuje

Ten plik opisuje, co nowsze funkcje Deska na komputerze wysyłają na zewnątrz i co zostawiają na dysku: obrazki w rozmowie, sprawdzanie ekranów i praca na drugim komputerze.
Aplikacja na telefon ma osobną politykę: [`play-store/privacy-policy.pl.md`](play-store/privacy-policy.pl.md).

## Obrazki w rozmowie

Agent może poprosić Deska o ilustrację (narzędzie `make_picture`). Desk robi ją programem, który masz już na komputerze, na Twoim koncie i z Twojego limitu.

| Kto rysuje | Kiedy | Dokąd trafia opis |
| --- | --- | --- |
| Antigravity | najpierw on | Google |
| Codex | gdy nie ma Antigravity, nie jest zalogowany albo skończył mu się limit | OpenAI, na konto z planem ChatGPT |

**Co wychodzi z komputera**

- opis obrazka, który napisał agent, i proporcje,
- obrazek-wzór, tylko gdy agent wskazał go w folderze swojej sesji. Desk zapisuje go od nowa jako JPEG, więc miejsce i aparat zapisane w zdjęciu nie wychodzą.

**Co nie wychodzi**

- reszta rozmowy, kod i inne pliki projektu. Program pracuje w nowym, pustym folderze i nie dostaje ścieżki projektu.

Opis pisze agent, a on zna rozmowę. Desk prosi go, żeby nie wpisywał nazwisk ani prywatnych szczegółów, ale nie sprawdza tego za niego. Opis zobaczysz przy obrazku w Artefaktach.

**Co zostaje na dysku**

- obrazek i jego opis w Artefaktach Deska, a po „Zapisz w projekcie” także kopia w projekcie,
- liczba obrazków każdej rozmowy w `pictures.json` w folderze Deska, usuwana po 30 dniach bez nowego obrazka,
- własna kopia programu, który rysował: Antigravity trzyma ją w `~/.gemini/antigravity-cli/brain/`, a Codex w `~/.codex/generated_images/`. Desk bierze stamtąd tylko ten jeden plik, nie czyta innych rozmów i niczego tam nie usuwa.

**Jak to wyłączyć:** Opcje → Czat i głos → Obrazki. Tam jest też limit na jedną rozmowę (na początku 5). Po wyłączeniu agenci nie widzą tego narzędzia. Gdy Desk jest zablokowany, nie zamawia obrazków.

## Sprawdzanie ekranów

Desk uruchamia front projektu i ogląda jego ekrany na Twoim komputerze. Samo sprawdzanie nie używa modelu AI, niczego nie wysyła i nie zbiera statystyk. Rusza dopiero po Twojej zgodzie dla danego projektu.

**Co może wyjść z komputera**

- Do agenta, na którym pracujesz: opis problemu i wycinek zdjęcia, gdy klikniesz „Napraw”, gdy działa automatyczna poprawka przed „gotowe” (wyłączysz ją dla projektu) albo gdy agent sam zapyta o problemy w swoim folderze.
- Na Twój sparowany telefon, szyfrowanym połączeniem: tylko projekt, który tam otworzysz. Bez ścieżek plików, numerów linii, kroków i logu serwera, ze zmniejszonymi zdjęciami.

Przeglądarka bez okna łączy się tylko z lokalnym serwerem projektu (`127.0.0.1`, jeden port). Inne adresy są zablokowane.

**Co zostaje na dysku**

Wszystko leży w folderze Deska `front/`, dostępnym tylko dla Twojego konta. W folderze projektu Desk nic nie zapisuje.

| Plik | Co w nim jest | Jak długo |
| --- | --- | --- |
| `consent.json` | zgody na projekty, skróty SHA-256 polecenia startowego i konfiguracji, wybór automatycznej poprawki | do cofnięcia zgody |
| `workspaces/<skrót>/map.json`, `meta.json` | mapa ekranów, problemy, czas ostatniego obejrzenia | do usunięcia worktree albo przekroczenia limitu miejsca |
| `workspaces/<skrót>/shots/` | zdjęcia ekranów: najnowsze i poprzednie | jak wyżej; razem najwyżej 2 GB, najdawniej oglądane znikają pierwsze |
| `mocks/<skrót>.json` | zmyślone odpowiedzi serwera, przygotowane po kliknięciu | razem z projektem |
| `pids.json` | programy uruchomione na czas sprawdzania | do ich zakończenia |
| `copies/` (albo `.desk-front-copies/` na dysku z worktree) | kopia projektu na czas sprawdzania, bez plików `.env*` | do końca sprawdzania |

## Uwagi z rozmowy na żywo

Rozmowa uruchomiona falą w czacie sesji zbiera uwagi do tej sesji.

**Co wychodzi z komputera**

- głos: do wybranego rozmówcy, jak w każdej rozmowie na żywo,
- uwagi i ich zdjęcia: do agenta tej sesji, dopiero po „wyślij”, przycisku „Wyślij” albo zakończeniu rozmowy przez Ciebie. Gdy rozmowa się zerwie albo Desk się zablokuje, nic nie wychodzi.

**Co zostaje na dysku**

- niewysłane uwagi i zdjęcia w folderze `remarks` w danych Deska. Usunięta uwaga traci zdjęcie od razu. Uwagi zamkniętej sesji znikają po 30 dniach, pozostałe po 90,
- kopie wysłanych zdjęć w folderze `pasted`, przez 30 dni, żeby agent mógł je otworzyć.

Zdjęcie powstaje, gdy zaczynasz mówić, bo dopiero koniec zdania mówi, czy to uwaga. Do tego czasu jest tylko w pamięci, a gdy to nie uwaga, znika. Desk trzyma tak najwyżej trzy ostatnie. Okien menedżerów haseł na nim nie ma, a zablokowany Desk zdjęć nie robi.

## Praca na drugim komputerze

Działa dopiero, gdy połączysz dwa swoje komputery w „Zdalnie i telefon”, „Twoje komputery”.

**Co idzie między komputerami**

- lista projektów i sesji, rozmowy z sesji razem z krokami agentów, prośby o zgodę, nazwy kont i modeli,
- Twoje wiadomości, odpowiedzi na zgody i załączniki, które sam dodasz.

Połączenie jest szyfrowane od komputera do komputera. Gdy nie da się połączyć wprost, dane idą przez przekaźnik iroh, który ich nie odczyta. Widzi za to, że dwa komputery są połączone, z jakich adresów IP i ile danych przeszło. W ustawieniach zdalnego dostępu możesz podać własny przekaźnik.

**Co nie wychodzi:** hasła, tokeny, klucze i pliki logowania, ukryte pliki, ekran, schowek i pliki projektów poza obrazkami z rozmowy. Jeśli jednak agent sam wypisze sekret w rozmowie, tekst przejdzie razem z nią.

**Co zostaje na dysku**

| Plik | Co w nim jest | Jak długo |
| --- | --- | --- |
| `peer-computers.json`, `peer-key` | nazwy połączonych komputerów i własny klucz do nich | wpis do odłączenia |
| `remote-devices.json` na komputerze, który pracuje | kto ma dostęp i jaki | do odłączenia |
| `phone-files/` na komputerze, który pracuje | załączniki przysłane z telefonu i z drugiego komputera | do usunięcia |
| pamięć okna | wiadomość, która czeka na połączenie; numery ostatnich 300 wiadomości, żeby żadna nie poszła dwa razy | do wysłania; numery: najnowsze 300 |

Rozmowy zostają na komputerze, na którym pracuje agent. Drugi ich nie zapisuje.
