# Co Desk na komputerze wysyła na zewnątrz

Ten plik opisuje funkcje Deska na komputerze, które same wysyłają coś poza Maca. Na razie jest tu jedna: obrazki w rozmowie.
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
