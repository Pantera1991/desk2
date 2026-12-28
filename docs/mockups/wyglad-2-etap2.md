# Wygląd, etap 2: zwykłe części i spokojny ruch

Zrobione:

- [x] Jedna wspólna definicja części w `styles/kit-coss.css`; kopie wyglądu usunięte z arkuszy ekranów i z `desk-proto.css`.
- [x] Wspólna podpowiedź `components/kit/Tooltips.tsx` z testem nazwy dla czytnika ekranu.
- [x] Stare animacje usunięte: zostaje jeden znak przy piszącym agencie, wczytywanie, głos i dzwonienie.
- [x] Przyciski porównane programem na 1932 widokach (`wyglad-2/all-buttons.mjs`): nic nie znikło.
- [x] `docs/UI.md`, licencja coss ui, ręczne kolory poza motywami 249 → 147.

- [x] Zdjęcia przed i po (327 stanów, ciemny, jasny, wąskie okno) obejrzane. Na żywej stronie: 18 ekranów bez pętli, w rozmowie z pracującym agentem rusza się jeden znak, przy „Ogranicz ruch” żaden.

Zostało:

- [ ] WebKit i zbudowana aplikacja: pasek stanu, prawdziwy terminal, okna natywne, rozmowa głosowa, czytnik ekranu.
- [ ] Etap 3: czat, prośba o zgodę („Zatwierdź” jest jeszcze bursztynowe), pole pisania.
- [ ] Etap 4: osobne kolory „pracuje” i „czeka” na liście sesji. Znak „pracuje” już się nie kręci, ale nadal jest bursztynowy.
- [ ] Etap 6: własne przyciski i plakietki w Botach, Przeglądarce i Dockerze; pozostałe 147 ręcznych kolorów, połowa w `live-voice.css`.
