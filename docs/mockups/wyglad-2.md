# Desk: wygodniej i spokojniej (próba na prawdziwych szablonach)

Gałąź próbna `wf/pomysly/wyglad-opus`, stan wyjściowy 2.0.19 (77c90455). Nie do wydania w całości: po akceptacji każdy etap idzie osobno.

## Co tu jest

| Plik | Co robi |
| --- | --- |
| `wyglad-2/scenes.js` | ekrany makiety, kroki i opisy zmian |
| `wyglad-2/docs.html` | zakładki: wygoda, przyciski, plan, zestaw |
| `wyglad-2/build-page.mjs`, `vite.config.mjs` | buduje całe okno Deska jako jeden skrypt, na danych z `pnpm screens` |
| `wyglad-2/pack.mjs` | składa obie wersje w jeden plik HTML (ok. 3 MB, poza repozytorium) |
| `wyglad-2/buttons.mjs` | zbiera przyciski z obu wersji; błąd, gdy któregoś dzisiejszego brakuje |
| `wyglad-2/all-buttons.mjs` | to samo na wszystkich ekranach z `pnpm screens`, dla dwóch wersji Deska |
| `wyglad-2/look.mjs` | otwiera makietę pod zakazami artefaktu i robi zdjęcia (Chrome albo WebKit) |
| `wyglad-2/origin.js` | lista elementów: z którego zestawu, gdzie i dlaczego nasze; z niej są znaczniki i tabela |
| `wyglad-2/marks.mjs` | sprawdza, że każdy element z listy widać na którymś ekranie |

Zbudowanie od nowa: `build-page.mjs` dla kopii 77c90455 (`dzis`) i dla tej gałęzi (`po`), potem `pack.mjs <folder> <plik> <buttons.json>`.

## Gdzie są zmiany w kodzie próby

- `styles/desk-proto.css`: zaakceptowane kolory z c56a6074, bez zmian. Rogi, pismo i kolory stanów w pozostałych stylach zamieniono skryptem.
- `styles/look.css`: ruch, pole pisania, wiadomości, zgoda, lista sesji, Start, rój. Przy wdrożeniu reguły przechodzą do arkuszy swoich części, a ten plik znika.
- `styles/kit-coss.css`, `styles/kit-ai.css`, `styles/kit-affect.css`, `components/kit`: elementy z zestawów. Licencje w `THIRD_PARTY_NOTICES.md` i `licenses/Apache-2.0.txt`.
- `chat.tpl.html`, `sessions.tpl.html`, `rozmowa.tpl.html`, `startView.tsx`: słowa, spinacz, „Czeka na Ciebie”, kolejność na Starcie.
- `chatModel.ts`: `askTitle` i `askNeedsRaw`, wspólne dla Rozmów i Sesji, z testami.

## Do zrobienia przy wdrożeniu

- Płynność listy przy ponad stu sesjach: nie była mierzona.
- `look.css` nadpisuje stare animacje zamiast je usuwać, więc szkic testu zgłasza jeszcze stare pętle i ręczne kolory.
- Podpowiedzi (`Tooltips.tsx`) zdejmują na chwilę atrybut `title`. Sprawdzić z czytnikiem ekranu.
- Boty, Przeglądarka i Docker mają jeszcze własne przyciski i plakietki.
- Pasek stanu, prawdziwy terminal i strony w przeglądarce trzeba obejrzeć w zbudowanej aplikacji.
