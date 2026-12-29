# Próba na żywo przed wydaniem 2.0.21 (macOS)

28/29.12.2026, 23:30–00:10, maszyna „Desk Mac” (macOS 27.3.1, 6 rdzeni, 12 GB). Desk Dev zbudowany z `93026b4b`, podpis Developer ID poprawny. Porównanie: wydane 2.0.20 z GitHuba. Agentem był udawany `claude`, prawdziwego konta nie użyto. Zrzuty: `/Volumes/agents/przeglad-zrzuty/mac-2021/`.

**Uwaga: ta ocena dotyczy commita `93026b4b`. Wersji z nowym wyglądem Sesji (`22860663`) nie udało się sprawdzić, patrz niżej.**

**Ocena: nie znaleziono błędu blokującego ani niczego, co zepsuło się od 2.0.20.** Jeden punkt zlecenia nie jest jednak spełniony: „zaznacz wszystko” nie kopiuje całej długiej rozmowy (P-1). Ten błąd jest już w 2.0.20. Przy zasadzie „tylko w 100% działające” decyzja o wydaniu należy do właściciela.

## Wyniki

| Punkt | Wynik | Co widać |
| --- | --- | --- |
| **Pisanie** | | |
| Szybkie pisanie, gdy agent odpowiada (rozmowa 220 tur) | DZIAŁA | Cały tekst w polu, żadnego zacięcia w czujniku |
| Autokorekta i szybki Enter | DZIAŁA | 5 z 5 wiadomości poprawionych i wysłanych raz, także przy podwójnym Enterze (sprawdzone w dzienniku agenta) |
| Szkic po zmianie sesji i restarcie | DZIAŁA | Dwa różne szkice wróciły. Kursor staje na początku, P-3 |
| Puste pole po wysłaniu i restarcie | DZIAŁA | Po wymuszonym zamknięciu sekundę po wysłaniu (1 próba) |
| Menu „/”, strzałki, Tab | DZIAŁA | Polecenie wstawione, dalszy tekst zostaje |
| Menu „@” | CZĘŚCIOWO | Klik wstawia plik, klawiaturą się nie da, P-2 |
| Wklejony obrazek, spinacz | DZIAŁA | Oba dotarły do agenta |
| **Sesje** | | |
| Szybkie przełączanie, siatka (Stos, Rząd, Karty), karty na górze | DZIAŁA | Przy sześciu pracujących sesjach |
| Doczytywanie starszych tur | CZĘŚCIOWO | Po restarcie dochodzi od 220 do 1, treść nie rusza się bez przewijania. Zaraz po pierwszym otwarciu rozmowy z Claude kończy się na turze 181, P-1 |
| Cmd+A, Cmd+C kopiuje wszystkie tury | NIE DZIAŁA | 40 z 220, po restarcie 30 z 220. Po ręcznym przewinięciu do początku 220 z 220, P-1 |
| „Pracuje … s” | DZIAŁA | Liczy w nagłówku i w odpowiedzi |
| Kółka i buźki po przewinięciu listy | DZIAŁA | Kręcą się po powrocie (trzy kadry) |
| Terminal po szybkim przełączaniu | DZIAŁA | Treść jest, przyjmuje polecenia; Escape przerywa agenta |
| Przełączenie tej samej sesji terminal ↔ czat | NIESPRAWDZONE | Nie znaleziono takiego przełącznika, w szablonie ekranu też go nie ma, tak samo w 2.0.20. Zmiany w `mirror_open` i `mirror_interrupt` nie zostały więc sprawdzone |
| **Nowy czat** | | |
| Zgoda nad polem: Rozmowy, duży i niski kafelek, Start | DZIAŁA | We wszystkich czterech miejscach |
| Zezwól, Zawsze, Odrzuć | DZIAŁA | Dwie prośby naraz: odmowa trafiła do pierwszej, „zawsze” do drugiej |
| Pełne żądanie | DZIAŁA | Polecenie z 42 linii da się przewinąć do końca |
| Hamulec | DZIAŁA | Wypchnięcie tagu: karta „Hamulec” bez „Zawsze”. `git push origin main` dostał zwykłą kartę z „Zawsze”; tak opisuje to `SAFETY_BRAKE.md` |
| Plan, kroki, trzech pomocników, kontekst, kondensacja | DZIAŁA | Stan na żywo i na końcu; kontekst 14% → 5% |
| Kopiuj, cytat, „Nowa rozmowa stąd” | DZIAŁA | Po cytacie trzeba kliknąć pole, P-5 |
| Kolejka, Stop | DZIAŁA | Dwie wiadomości, każda raz i w kolejności |
| Jasny i ciemny motyw | DZIAŁA | „Obsydian” i „Papier” |
| **Przeniesione z głównego wątku** | | |
| Układ i Opcje po restarcie | DZIAŁA | Karty, motyw, przełącznik powiadomień, rozmiar okna |
| Plik: otwarcie, zapis, edytor, Finder | DZIAŁA | Zapis potwierdzony na dysku |
| Link zewnętrzny, gałęzie, nowy projekt | DZIAŁA | Chrome otworzył stronę, git jest na nowej gałęzi, projekt ma repozytorium i sesję |
| Escape zatrzymuje pracę | CZĘŚCIOWO | W terminalu tak. W zwykłym czacie Escape nic nie przerywa, działa przycisk Stop; tak jest w kodzie |
| **Makiety** | DZIAŁA | „Anuluj makietę”, filtr „Anulowane”, „Przywróć”. Liczniki 2 → 1 → 0 → 1 na ekranie, dzwonku i ikonie. Filtr bywa zasłonięty, P-4 |
| **Reszta aplikacji** | DZIAŁA | 13 zakładek Opcji i 13 innych ekranów bez błędu. Sprawdzono otwarcie, nie każdą funkcję |
| **Aktualizacja starego profilu** | DZIAŁA | Profil z 2.0.19 z 54 sesjami otworzył się w całości, 4 stare rozmowy kliknięte |

## Płynność

Sześć czatów pisało bez przerwy, po minucie na pomiar. Procesor jako procent jednego rdzenia.

| Widok | Wersja | Okno (WebContent) | Desk | GPU | Pamięć okna |
| --- | --- | --- | --- | --- | --- |
| Jedna sesja | 2.0.20 | 40,7% | 11,5% | 12,9% | 343 MB |
| Jedna sesja | nowa | **25,0%** | 9,6% | 11,7% | 278 MB |
| Siatka | 2.0.20 | 92,4% | 8,1% | 11,4% | 515 MB |
| Siatka | nowa | **38,7%** | 7,9% | 7,0% | 407 MB |

To pojedyncze pomiary. Siatki nie były identyczne: w 2.0.20 był jeden projekt (8 sesji), w nowej dwa (10 sesji) i niższe kafelki. W 2.0.20 siatkę mierzono po restarcie, na dłuższych rozmowach. Różnicy w siatce nie należy więc brać co do procenta.

**Czujnik zacięć**, cała próba w nowej wersji: 10 prawdziwych wpisów, wszystkie `window`, żadnego `main` ani `command`.

| Kiedy | Ile | Długość |
| --- | --- | --- |
| Dwie serie 9 kliknięć po sesjach bez żadnej przerwy | 8 | 344–1128 ms |
| Otwarcie okna wyboru pliku | 1 | 608 ms |
| Podczas przewijania długiej rozmowy | 1 | 334 ms |

Klikanie co 0,15 s i pisanie nie dały żadnego wpisu. Sztuczne zatrzymanie procesu okna na 2 s zostało zanotowane (1365 ms, `tick`). Nowych raportów awarii nie ma.

## Błędy

Wszystkie są też w 2.0.20, sprawdzone tymi samymi krokami.

### P-1. Z długiej rozmowy widać i kopiuje się tylko część — PRZESZKADZA
- Kroki: Start → rozmowa Claude z 220 turami → kliknij treść → Cmd+A, Cmd+C.
- Miało być: 220 pytań. Jest: 40 (od 181). Po restarcie Deska: 30 (od 191). Nic nie mówi, że reszty brakuje.
- Zaraz po pierwszym otwarciu nie da się też przewinąć wyżej niż tura 181, a nad nią stoi „Start w …”. Na dysku jest całość; po restarcie przewijanie działa.
- Jak często: kopiowanie 2 z 2, brak starszych tur 2 z 2; w 2.0.20 po 1 z 1.
- Prawdopodobna przyczyna: `apps/desktop/src/components/chat/chat.logic.ts:616` bierze tylko tury już wczytane i nie pyta o resztę z dysku (`hasMoreHistory`). Brak przewijania: po pierwszym imporcie okno nie wie o starszych turach (`apps/desktop/src/lib/keptChats.ts`), to hipoteza.
- Przy okazji: pierwsze otwarcie zostawia w `chat-history` pusty folder `….corrupt-<czas>` (3 z 3, także 2.0.20).
- Zrzuty: `01-poczatek-na-turze-181.jpg`, `02-to-samo-w-2020.jpg`.

### P-2. Enter w menu „@” wysyła niedokończoną wiadomość — PRZESZKADZA
- Kroki: wpisz „zobacz @not”, menu pokazuje `notatka.txt` → Enter.
- Miało być: plik wstawiony, jak w menu „/”. Jest: agent dostaje „zobacz @not”. Strzałka w dół nic nie wybiera, a menu zasłania pisany tekst.
- Jak często: 2 z 2, w 2.0.20 1 z 1. Zrzut: `03-malpa-enter-wysyla-surowe.jpg`.

### P-3. Po powrocie do sesji kursor stoi na początku szkicu — PRZESZKADZA
- Kroki: wpisz szkic → inna sesja → wróć → pisz dalej.
- Miało być: dopisek na końcu. Jest: przed szkicem („po szybkim przelaczaniuSZKIC alfa…”). Po restarcie kursor też stoi na początku.
- Jak często: 2 z 2, w 2.0.20 1 z 1. Zrzut: `04-dopisek-przed-szkicem.jpg`.

### P-4. Pasek „Czeka: N” zasłania filtry makiet — PRZESZKADZA
- Kroki: jedna makieta czeka na ocenę → Makiety → chcesz kliknąć „Zaakceptowane” albo „Anulowane”.
- Jest: pasek leży na filtrach i wyborze projektu, nie da się go zamknąć. Panel powiadomień odsłania je, ale pierwszy klik tylko zamyka panel. Nowy filtr „Anulowane” jest więc niedostępny myszą, dopóki coś czeka.
- Jak często: za każdym razem; w 2.0.20 karty zasłaniają te same filtry. Zrzut: `05-pasek-czeka-zaslania-filtry.jpg`.

### P-5. Drobne — DROBNE
- Po „Odpowiedz cytatem” pole nie dostaje klawiatury, tekst przepada, a Escape przenosi wtedy na Start.
- Przyciski mają dwa dymki naraz, Deska i systemowy (`10-dwa-dymki.jpg`).
- „Zawsze” pokazuje surowy zapis `[{"ruleContent":"ls:*",…}]`. Porównania z 2.0.20 nie robiono.
- Przy 9 kliknięciach bez przerwy dwie sesje zamieniły się miejscami (2 z 2); przy przerwie 0,15 s nie. Kod przeciągania jest ten sam co w 2.0.20, ale w krótszej próbie 2.0.20 tego nie było.

## Wersja 22860663 (nowy wygląd Sesji): NIESPRAWDZONA

29.12.2026, 00:20–01:35. Paczka `wersja-2/Desk-Dev-22860663.zip` nie trafiła do maszyny. OSMates pyta człowieka przy Macu o zgodę na kopiowanie z folderu `wersja-2`, a przez ponad godzinę nikt nie odpowiedział. Paczki nie przełożono do folderu z wcześniejszą zgodą, bo byłoby to obejście pytania.

Niesprawdzone są więc wszystkie trzy dodatkowe punkty („Czeka na Ciebie”, przeciąganie i układ, kolory) oraz powtórka Sesji i pisania. Wyniki wyżej dotyczą `93026b4b` i nie obejmują nowego wyglądu Sesji.

W czasie czekania sprawdzono na `93026b4b` rzeczy spoza Sesji. Doszły dwa błędy:

### P-6. Rozmowa tymczasowa pomija „Pytaj o zgodę” i działa w YOLO — PRZESZKADZA, dotyczy bezpieczeństwa
- Kroki: uprawnienia „Pytaj o zgodę” → Rozmowy → „Tymczasowa” → agent chce uruchomić `rm plik`.
- Miało być: karta zgody. Jest: polecenie dostaje zgodę samo, a pod polem stoi „YOLO”. Zwykła „Nowa rozmowa” obok ma „Pytaj o zgodę”.
- Jak często: 2 z 2 (agent był udawany, żaden plik nie zniknął; zgoda jest w jego dzienniku).
- Przyczyna w kodzie: `apps/desktop/src/routes/rozmowa.tsx:104` nie podaje `perm`, więc wchodzi wartość domyślna z `chatStore.ts:1073`. Ta sama linia jest w 2.0.20 i w `7b96fd25`; w 2.0.20 nie klikano.
- Zrzut: `12-tymczasowa-yolo-rm.jpg`.

### P-7. Autokorekta zmienia polecenia powłoki po „!” — PRZESZKADZA
- Kroki: w polu czatu `! echo zrodlo bardoz jutor` → Enter.
- Miało być: polecenie bez zmian. Jest: wykonało się `echo źródło bardzo jutro`. Z nazwą pliku trafiłoby w inny plik.
- Jak często: 2 z 2. `apps/desktop/src/lib/autocorrect.ts` nie ma wyjątku dla „!”, w 2.0.20 też nie; w 2.0.20 nie klikano.

Działa poza tym: „!” pokazuje wynik i kod wyjścia, rozmowa tymczasowa odpowiada i ma przycisk „Zachowaj”.

## Głośnik przy bezczynnym Desku

`pmset -g assertions`, 29.12.2026 ok. 01:47, Desk na ekranie Start, nic nie gra.

| Wersja | Wpis `coreaudiod` („audio-in audio-out”) |
| --- | --- |
| Bez Deska | nie ma |
| 2.0.20 | jest, od ok. 3 s po starcie; trzyma go `com.apple.WebKit.GPU`. Po zamknięciu Deska znika |
| `93026b4b` | jest tak samo; po 10 min 34 s bezczynności nadal trwa |
| `22860663` | NIESPRAWDZONE, paczka nie trafiła do maszyny |

Wpis nie pozwala Macowi zasnąć samemu. Naprawa `98e8df58` weszła już po paczce `22860663`, więc należy się go w niej spodziewać.

## Przed wydaniem

- Gałąź `merge/desk2-2.0.21` jest już na `7b96fd25`, dalej niż paczka. Są tam poprawki do P-1 i P-2 (`8c991e5c`, `4ac05926`), dźwięku i tmux oraz przygotowanie numeru 2.0.21. Nie były próbowane na żywo. Do próby najlepiej zbudować paczkę z ostatniego commita, bo to on ma być wydany.

- Aplikacja przedstawia się jako **2.0.20**, a „Co nowego” kończy się na 2.0.20. Trzeba podnieść numer i dodać wpis.
- Nie sprawdzano prawdziwego konta Claude, innych agentów, głosu ani telefonu.

## Maszyna po próbie

Zatrzymana. Profil testera, jego rozmowy i prawdziwy `claude` wróciły na miejsce, projekty próbne i 2.0.20 są usunięte. W `/Applications` jest Desk Dev z tej próby, poprzedni leży w `/Users/Shared/odlozone/Desk Dev 2.0.19.app`. Udawany agent: `/Volumes/agents/build/proba-2021-mac/narzedzia/claude.js`; wskazanego w zleceniu folderu `proba-evening` nie było.
