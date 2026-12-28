# Desk na telefonie: dziś i po zmianie (próba na prawdziwej aplikacji)

Gałąź próbna `wf/pomysly/wyglad-telefon`, stan wyjściowy f434f456. Nie do wydania w całości: po akceptacji każdy etap idzie osobno. Artefakt w Desku: „Desk na telefonie: dziś i po zmianie”.

Makieta to cała aplikacja `apps/mobile` uruchomiona w przeglądarce (react-native-web), z podstawionym zmyślonym komputerem w miejscu połączenia iroh.

| Plik | Co robi |
| --- | --- |
| `telefon-2/computer.ts` | zmyślony komputer: odpowiada na prawdziwe żądania aplikacji |
| `telefon-2/stubs/` | podstawki pod moduły telefonu; klawiatura, duże pismo, bezpieczne obszary, „Wstecz” |
| `telefon-2/scenes.js`, `notes.js` | telefony, ekrany, droga do każdego i opisy zmian |
| `telefon-2/build.mjs` | buduje jedną wersję aplikacji jako skrypt (ok. 1,3 MB) |
| `telefon-2/shots.mjs` | zdjęcia obu wersji obok siebie, do oglądania w trakcie pracy |
| `telefon-2/check.mjs` | porównuje przyciski obu wersji; mierzy pola dotyku, kontrast i wystawanie; błąd, gdy czegoś brakuje |
| `telefon-2/pack.mjs`, `page.html`, `docs.html` | składają stronę (ok. 1,2 MB, poza repozytorium) |
| `telefon-2/look.mjs` | otwiera gotową stronę pod zakazami artefaktu |

Zbudowanie od nowa: w folderze roboczym poza repozytorium `npm install react-native-web@0.21` (w `tools/`), `git archive f434f456 apps/mobile packages/protocol` rozpakowane do `dzis/`, potem `build.mjs` dla obu wersji, `check.mjs … p1.json 1` i `check.mjs … p2.json 2`, `pack.mjs`, `look.mjs`.

## Do zrobienia przy wdrożeniu

- Próba na prawdziwym Androidzie i iPhonie: klawiatura, duże pismo, gest cofania, płynność listy.
- `MotionPulse` został tylko przy rysowaniu obrazu; wskaźniki wczytywania zostają.
- `LiveBoard` ma własne rogi i pismo: to rysunek z osobną makietą.
- Prośba o zgodę: test na „Pokaż całość” (`AskCard`, `onWhole`), gdy treść nie mieści się nad klawiaturą.
