# Desk na telefonie: dziś i po zmianie (próba na prawdziwej aplikacji)

Zaakceptowana 28.12.2026. Kod próby: `archiwum/wyglad-telefon`, stan wyjściowy f434f456. Artefakt w Desku: „Desk na telefonie: dziś i po zmianie”.

## Etapy

| Etap | Stan |
| --- | --- |
| 1. Kolory, rogi, pismo, reakcja na dotknięcie | w kodzie |
| 2. Kto czeka, stoi na górze | w kodzie |
| 3. Czat: zgoda, pytanie, praca | niezaczęty |
| 4. Boty, rój, terminal | niezaczęty |

Jak podzielono to, co należało do dwóch etapów naraz:

- Znaczenie kolorów jest w etapie 1 wszędzie, także w czacie, roju i przy botach. Inaczej zielony znaczyłby na liście „pracuje”, a w roju „skończone”.
- Wielkość pól dotyku jest w etapie 1 wszędzie, także w roju i terminalu.
- Etapowi 3 zostają: kolejność Zezwól, Zawsze, Odrzuć w jednym rzędzie, przyciski na stałe nad klawiaturą, zielona kropka zamiast kółka i migającego napisu, spokojniejsze „Zobacz zmiany”, bursztynowa ramka prośby.
- Etapowi 4 zostają: podpis „Uruchom ponownie”, wypełniony znak „Zatrzymaj”, nazwa roju w dwóch wierszach.

Zasada „czego nie widać w całości, tego nie można zaakceptować” działa już teraz, niezależnie od etapów, i to przy każdej prośbie, nie tylko przy klawiaturze (`useSeen` w `AskCard.tsx`). Do końca treści przycisk nazywa się „Pokaż dalej” i przewija o jedną stronę. „Pokaż całość” z próby zamykało klawiaturę i przyjdzie z układem etapu 3.

Kółko przy sesji, która pracuje, na telefonie stoi, jak w makiecie. Na komputerze od 2.0.20 kręci się znowu.

Makieta to cała aplikacja `apps/mobile` uruchomiona w przeglądarce (react-native-web), z podstawionym zmyślonym komputerem w miejscu połączenia iroh.

| Plik | Co robi |
| --- | --- |
| `telefon-2/computer.ts` | zmyślony komputer: odpowiada na prawdziwe żądania aplikacji |
| `telefon-2/stubs/` | podstawki pod moduły telefonu; klawiatura, duże pismo, bezpieczne obszary, „Wstecz” |
| `telefon-2/scenes.js`, `notes.js` | telefony, ekrany, droga do każdego i opisy zmian |
| `telefon-2/build.mjs` | buduje jedną wersję aplikacji jako skrypt (ok. 1,3 MB) |
| `telefon-2/shots.mjs` | zdjęcia obu wersji obok siebie, do oglądania w trakcie pracy |
| `telefon-2/check.mjs` | porównuje przyciski obu wersji; mierzy pola dotyku, kontrast i wystawanie; błąd, gdy czegoś brakuje |
| `telefon-2/rules.mjs` | przeklikuje długą prośbę do „Zezwól” i sprawdza, czy listy w spoczynku stoją |
| `telefon-2/pack.mjs`, `page.html`, `docs.html` | składają stronę (ok. 1,2 MB, poza repozytorium) |
| `telefon-2/look.mjs` | otwiera gotową stronę pod zakazami artefaktu |

Zbudowanie od nowa: w folderze roboczym poza repozytorium `npm install react-native-web@0.21` (w `tools/`), `git archive <stan wyjściowy> apps/mobile packages/protocol` rozpakowane do `dzis/` (dla makiety f434f456, dla etapów 1 i 2 f32829c7), potem `build.mjs` dla obu wersji, `check.mjs … p1.json 1` i `check.mjs … p2.json 2`, `pack.mjs`, `look.mjs`.

## Do zrobienia przy wdrożeniu

- Próba na prawdziwym Androidzie i iPhonie: klawiatura, duże pismo, gest cofania, płynność listy.
- `LiveBoard` ma własne rogi i pismo: to rysunek z osobną makietą.
- Etap 3: `MotionPulse` ma zostać tylko przy rysowaniu obrazu; wskaźniki wczytywania zostają.
- Etap 3: przy dużym piśmie i otwartej klawiaturze przyciski zgody są dziś pod treścią i trzeba do nich przewinąć.
