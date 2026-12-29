# Makieta: praca na drugim komputerze

Prawdziwe okno Deska na zmyślonych danych, zbudowane sposobem z `../wyglad-2`. Kod aplikacji jest nietknięty: nowe części wchodzą dopiero przy budowaniu makiety.

| Plik | Co robi |
| --- | --- |
| `scenes.js` | stany, dane PC i opisy |
| `peer.tsx`, `peer.css` | nowe części: wiersz wyboru, pasek, okna parowania, „Twoje komputery”, ekrany bez połączenia |
| `plugin.mjs` | wstawia je w prawdziwe ekrany; zatrzymuje budowanie, gdy miejsce w kodzie się zmieniło |
| `build.mjs` | jeden plik HTML (ok. 3 MB, poza repozytorium); `PLAIN=1` buduje dzisiejszego Deska |
| `look.mjs` | zrzuty wszystkich stanów pod zakazami artefaktu, Chrome bez okna |
| `try.mjs` | klika ścieżki i sprawdza, że Sesje z jednym komputerem są takie jak dziś |

```sh
node docs/mockups/drugi-komputer/build.mjs /tmp/pc/po /tmp/pc/makieta.html
PLAIN=1 node docs/mockups/drugi-komputer/build.mjs /tmp/pc/dzis /tmp/pc/dzis.html
node docs/mockups/drugi-komputer/look.mjs /tmp/pc/makieta.html /tmp/pc/foto . obsidian,light 1440x900,900x700
node docs/mockups/drugi-komputer/try.mjs /tmp/pc/makieta.html /tmp/pc/dzis.html
```

`peer.tsx` to rysunek, nie kod do przeniesienia. Napisy są tylko po polsku.
