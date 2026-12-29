# Makieta: skille i połączenia, to samo u wszystkich agentów

Prawdziwe okno Deska na zmyślonych danych, zbudowane sposobem z `../wyglad-2`. Kod aplikacji jest nietknięty: przy budowaniu makiety `parts.tsx` wchodzi w miejsce `routes/skills.tsx`. Opis i plan: `../../badania/skille-mcp-wspolne.md`.

| Plik | Co robi |
| --- | --- |
| `scenes.js` | stany i opisy |
| `parts.tsx`, `parts.css` | cały ekran, po polsku i angielsku |
| `page.html` | strona wokół okna i pytania do właściciela |
| `build.mjs` | jeden plik HTML (ok. 3 MB, poza repozytorium) |
| `look.mjs` | zrzuty wszystkich stanów pod zakazami artefaktu, Chrome bez okna |

```sh
node docs/mockups/wspolne-skille/build.mjs /tmp/sk/b /tmp/sk/makieta.html
node docs/mockups/wspolne-skille/look.mjs /tmp/sk/makieta.html /tmp/sk/foto . obsidian,light 1440x900,900x700 pl
```

`parts.tsx` to rysunek, nie kod do przeniesienia.
