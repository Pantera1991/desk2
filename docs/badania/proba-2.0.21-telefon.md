# Próba na żywo: nowy wygląd telefonu (etapy 1 i 2), 2.0.21

29.12.2026, kod `eab3e4f4`. Do `3ca82150` w `apps/mobile` nic się nie zmieniło.

**Wynik: NIE WYDAWAĆ, dopóki nie zniknie T-1.** Podwójne dotknięcie „Zezwól” na Starcie zatwierdza dwie różne prośby. Resztę Androida można wydać. iPhone'a trzeba jeszcze sparować na prawdziwym telefonie.

## Jak sprawdzano

- Android: emulator `desk-test` (Android 16, 1080 × 2400), bez okna. Od 2.0.20 w telefonie zmienił się tylko JS i numery wersji.
- Obie apki (2.0.20 i 2.0.21) powstały z `desk-dev-efa7871e.apk` (28.12) przez podmianę JS, z tym samym podpisem testowym. Ta baza różni się od dzisiejszego kodu natywnego dwoma plikami dzwonienia (język ekranu dzwonienia).
- **Połączenie prawdziwe:** `remote_endpoint` z 27.12 przez iroh i prośby przez MCP Deska. Program z 28.12 zamykał apkę w „Więcej” (T-5).
- **Komputer podstawiony:** ten sam kod ekranów, a w miejscu połączenia `docs/mockups/telefon-2/computer.ts`. Tak sprawdzono rój, pytania i bardzo długie nazwy.
- iPhone: symulator „Desk QA iPhone Duo” bez okna, apka z 28.12 z podmienionym JS, wbudowany przykład bez komputera.
- Zrzuty: `/Volumes/agents/build/proba-telefon-2021/shots`. Nie udostępniać: ekran parowania pokazuje nazwę Maca.

## Lista

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| Aktualizacja 2.0.20 → 2.0.21: parowanie, język, motyw | DZIAŁA (Android) | po wgraniu na wierzch od razu połączony, polski i „Papier” zostały; `06-2020-start-pl`, `10-2021-start` |
| Start: jedno pole decyzji, także pytający rój | DZIAŁA | `30-m-start`: zgoda, pytanie i rój „Zwroty biletów” w jednej ramce |
| Start: projekt pokazuje pracującą sesję | DZIAŁA | „kwiaciarnia” pokazuje „Filtry bukietów, pracuje”, choć dwie inne czekają |
| Start: „Kończę na dziś” na dole w dzień | DZIAŁA | `12-2021-start-dol`, 8:47; po ustawieniu zegara na 17:05 stoi na górze, `71-po-17` |
| Sesje: „Czeka na Ciebie” na górze, także ze zwiniętego projektu | DZIAŁA | `31-m-zwiniety` |
| Lista nad czatem: „Czeka na Ciebie” na górze, dotknięcie otwiera pytanie | DZIAŁA | menu czatu, „Otwarte sesje”; `70-szuflada` |
| Dotknięcie otwiera pytanie, po odpowiedzi znika | DZIAŁA | odpowiedź w dzienniku (`answer`, `ask-2`), wiersz zniknął |
| Długiej prośby nie da się zatwierdzić przed końcem | DZIAŁA | „Pokaż dalej” cztery razy, dopiero potem „Zezwól”; `21-dluga`, `22-koniec`. Na Starcie długa prośba nie ma „Zezwól” |
| Drugie dotknięcie nie zatwierdza: karta prośby | DZIAŁA | trzy szybkie dotknięcia na końcu treści niczego nie zatwierdziły |
| Drugie dotknięcie nie zatwierdza: Start | **NIE DZIAŁA** | T-1, 3 na 3 próby |
| Odmowa i zezwolenie dochodzą do komputera | DZIAŁA | MCP: „Owner denied … (via phone)” oraz wpis dodany do planu |
| Makiety: przyjęcie | DZIAŁA | prawdziwe połączenie, `46-makieta-przywrocona` |
| Makiety: anulowanie i przywrócenie | DZIAŁA częściowo | właściwe żądania wychodzą (`cancelled`, `null`), ekran anulowanej jest poprawny. Zapisu na prawdziwym komputerze NIE SPRAWDZONO: anulowanie jest nowe w 2.0.21, a oba programy pokazowe (27 i 28.12) są starsze. Apka poprawnie pisze wtedy „Ta funkcja wymaga nowszego Deska na komputerze” |
| Czat: wysyłanie, cytat, usunięcie z kolejki, załącznik | DZIAŁA | prawdziwe połączenie; `51-wyslane`, `52-zalacznik`, `53-po-zalaczniku` |
| Boty, limity, lista kont, terminal | DZIAŁA | otwierają się; polecenie w terminalu wysłane. Samej zmiany konta i uruchomienia bota NIE SPRAWDZONO |
| Jasny i ciemny motyw, angielski, bardzo długie nazwy | DZIAŁA | `T-dl`, `T-dark`, `T-dk` |
| Duże litery | DZIAŁA przy 130%, przy 200% T-3 | `T-dl13`, `T-dl2`, dla porównania `T-old2` |
| Zgodność z makietą | DZIAŁA, poza T-2 | porównanie z opisami w `telefon-2/notes.js`, nie nakładane piksel w piksel |
| Listy nie skaczą, gdy agenci pracują | DZIAŁA | sześć zrzutów co sekundę: zmienia się tylko znikający pasek przewijania. Dane komputera przy tym się nie zmieniały |
| Zamknięcia apki i błędy w logcat | DZIAŁA | w 2.0.21 zero zamknięć i zero błędów JS; jedyne zamknięcie było w 2.0.20 (T-5) |
| Procesor przy bezczynnej apce nie większy niż w 2.0.20 | DZIAŁA | średnio 1,36% w 2.0.21 i 1,52% w 2.0.20, tabela niżej |
| Zmiana sparowanego komputera | DZIAŁA | apka pyta, czy zastąpić poprzedni, i łączy się z nowym |
| iPhone: wygląd, zgoda, pisanie z klawiaturą | DZIAŁA | wbudowany przykład, jasny i ciemny; `ios45`, `ios6` |
| iPhone: parowanie, aktualizacja, długa prośba | **NIE SPRAWDZONE** | symulator odmawia apce bez pełnej kompilacji dostępu do pęku kluczy (`-34018`) |

## Usterki

### T-1. Podwójne „Zezwól” na Starcie zatwierdza dwie prośby. BLOKUJE

1. Na Starcie czekają dwie krótkie prośby, jedna pod drugą.
2. Dotknij dwa razy „Zezwól” przy pierwszej, w odstępie 0,3, 0,6 albo 1,0 s.
3. Komputer dostaje zgodę na obie: 3 na 3 próby.

Po pierwszej zgodzie druga prośba wskakuje dokładnie pod palec. `WaitRow` w `apps/mobile/src/desk/Home.tsx` odlicza 700 ms tylko od chwili, gdy wiersz się pojawił, a ten wiersz był na ekranie już wcześniej. Ekran Powiadomień ma właściwy wzór: `Inbox.tsx`, około wiersza 97, czeka, aż ustali się kolejność.

W 2.0.20 jest tak samo (sprawdzone na żywo). Błąd nie jest więc nowy, ale CHANGELOG 2.0.21 obiecuje, że drugie dotknięcie niczego nie zatwierdzi.

### T-2. Podświetlenie wybranej zakładki ma ostre rogi. Drobna, nowa w 2.0.21

Android: po dotknięciu dowolnej zakładki na dole tło ikony jest prostokątem bez zaokrągleń (`zakladki.png`). Zaraz po starcie apki jest dobrze, na iPhonie też. Miejsce: `tabIcon` w `ListScreens.tsx`; 2.0.20 miała tam ramkę. Przyczyny nie potwierdzono.

### T-3. Przy literach 200% plakietki i liczniki są obcięte od dołu. Drobna, stara

„pracuje”, „gotowe”, „Do oceny” i liczby na zakładkach. W 2.0.20 tak samo.

### T-4. Czat czasem otwiera się na początku rozmowy zamiast na końcu. Średnia, stara

Pracujący czat, otwarcie z Sesji: 1 na 4 w 2.0.21 i 1 na 3 w 2.0.20 (`op.jpg`, `czat-praca-2021`).

### T-5. Program pokazowy zamyka apkę w „Więcej”. Nie dotyczy użytkowników

`remote_endpoint` odpowiada `{}` na pytanie o roje, a apka czyta `swarms.plans.length`. Prawdziwy Desk zawsze wysyła listę. Zamknięcie widziano w 2.0.20; w 2.0.21 ten sam wiersz jest w `App.tsx:1474`. Poprawiona, nieskompilowana kopia programu: `/Volumes/agents/build/proba-telefon-2021/remote_endpoint.rs`.

## Procesor

Procent jednego rdzenia, ekran Start, na przemian obie wersje.

| Chwila | 2.0.20 | 2.0.21 |
| --- | --- | --- |
| 45 s po starcie, 25 s pomiaru | 1,64 i 1,40 | 1,16 i 1,56 |
| 23 s po starcie, 12 s pomiaru | 2,75 i 3,33 | 3,83 i 3,83 |
| 9 s po starcie, 12 s pomiaru | 3,58 i 5,83 | 6,58 i 5,25 |

Po rozgrzaniu różnicy nie widać. W pierwszych 20–30 s po starcie 2.0.21 wypada nieco wyżej, ale przy dwóch próbach i takim rozrzucie to niepewne. Pamięć: 88–90 MB w obu.

## Czego nie sprawdzono

- iPhone: parowanie, aktualizacja z zachowaniem danych, długa prośba, załączniki.
- Prawdziwy telefon: dzwonienie, powiadomienia w tle, gest cofania, płynność przewijania, bateria.
- Połączenie z prawdziwym Deskiem 2.0.21: komputerem był program pokazowy z 27.12.
- Zapis anulowania i przywrócenia makiety na komputerze, zmiana konta, uruchomienie bota, zmiana trybu wiadomości w kolejce.
