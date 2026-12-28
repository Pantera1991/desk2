# Wygląd i ruch Deska

> Zaakceptowane przez właściciela 28.12.2026 (makieta „Desk: wygodniej i spokojniej”). Obowiązuje każdy nowy element. Stare ekrany przechodzą na te zasady etapami: etapy 1 (kolory, rogi, pismo) i 2 (zwykłe części, ruch) są w kodzie. `styles/kit-ai.css`, `styles/kit-affect.css`, `components/kit/ai` i `components/kit/affectui` przychodzą z etapem 3. Rogów, pisma i nowych ręcznych kolorów pilnuje `apps/desktop/src/lib/layoutSpacing.test.ts`.

Zasady dla każdego nowego elementu w oknie na komputerze. Odstępy i układ są w [LAYOUT.md](LAYOUT.md). Pasek nad systemem i telefon mają własne makiety.

## Zanim dodasz coś nowego

1. Sprawdź, czy Desk nie ma już takiej części w `components/ui` albo w `styles/kit-coss.css`. Użyj jej. Ekran podaje tylko jej rozmiar i miejsce: kolor, ramka, róg, cień i ruch są we wspólnej definicji.
2. Każda ikona, której znaczenia nie zgadnie nowa osoba, ma obok słowo. Gdy brakuje miejsca, najpierw znika słowo, nigdy przycisk.
3. Tego, co robi się codziennie, nie chowaj pod najechaniem myszą. Może być spokojniejsze, ale ma być widoczne.
4. Ta sama czynność ma wszędzie to samo słowo, tę samą kolejność i ten sam kolor. Zgoda to zawsze: Zezwól, Zawsze, Odrzuć.
5. Narysuj też stan pusty, błąd, wczytywanie, długi tekst i wąskie okno.

## Kolory

Kolor bierze się tylko z roli. Wartości dla 12 motywów są w `styles/desk-proto.css` i nigdzie indziej.

| Rola | Do czego |
| --- | --- |
| `--stage`, `--canvas`, `--rail` | podkład okna, płótno ekranu, paski z boku |
| `--elevated`, `--elevated-2` | karta, pole, menu; to, co wskazane albo wybrane |
| `--hairline`, `--hairline-strong` | podział; ramka kontrolki |
| `--fg`, `--fg-muted`, `--fg-subtle` | tytuł i treść; opis; godzina i ścieżka |
| `--accent` | fokus i włączony tryb |
| `--cta-bg`, `--cta-fg` | jeden główny przycisk w grupie |
| `--emerald` | pracuje, działa, dodane wiersze |
| `--amber` | czeka na człowieka, limit się kończy. Nic innego |
| `--rose` | błąd, zatrzymanie, usunięte wiersze |

- Tło, wybranie i cień kontrolki to `--control`, `--control-hover`, `--control-on`, `--control-field`, `--shadow-control`, `--shadow-menu`, `--shadow-dialog` i `--scrim`. Liczą się z ról, więc nowy motyw ich nie podaje.
- Przezroczystość stanu: `color-mix(in oklab, var(--amber) 12%, transparent)`, nie własne `rgba`.
- Kolor nigdy nie jest jedyną wskazówką. Obok stoi kształt albo słowo.
- Tekst ma kontrast co najmniej 4,5 : 1. Pilnuje tego `themeContrast.test.ts`.
- Bez gradientów i poświat jako ozdoby.

## Rogi

| Wartość | Do czego |
| --- | --- |
| 4 | skrót klawiszowy, plakietka |
| 8 | przycisk, pole, wiersz listy, pozycja menu |
| 12 | karta, menu, prośba o zgodę |
| 16 | okno, pole pisania, duża karta |
| pełne | kropka, przełącznik, pasek postępu |

Wewnątrz zaokrąglonej karty róg jest mniejszy o odstęp od jej brzegu.

## Pismo

Rozmiary: 11 dopisek, 12 przycisk i opis, 13 lista i nazwy, 14 treść rozmowy i nagłówek grupy, 16 nazwa w panelu, 18 nagłówek okienka, 24 tytuł ekranu. Liczby, które się zmieniają, mają `font-variant-numeric: tabular-nums`.

## Ruch

Czasy i krzywe są w `styles/motion.css` (`--m-fast`, `--m-base`, `--m-enter`, `--m-ease-out`).

- Każdy przycisk odpowiada na naciśnięcie: `scale: 0.97`, 140 ms. Robi to sam, nic nie trzeba dopisywać. Szeroki wiersz odpowiada tłem (`--press: 1`), bo skalowanie za bardzo by nim ruszyło.
- Czasy: 140 ms naciśnięcie i najechanie, 200 ms menu, 240 ms okno i nowa karta.
- Rusza się tylko `transform`, `scale`, `translate` i `opacity`. Nigdy `transition: all`.
- Menu wychodzi z przycisku, który je otworzył. Róg bierze się ze stylu `right:` i `bottom:` menu; gdy miejsce ustawia klasa, dopisz ją przy `--from` w `kit-coss.css`. Okno pojawia się na środku.
- Bez animacji: przełączanie ekranów, wchodzenie list i kart przy otwarciu ekranu, szukanie, paleta, wszystko, co uruchamia klawiatura.
- **Nic nie porusza się samo z siebie poza jednym znakiem: `.typing` przy słowach agenta, który właśnie pisze.** Wyjątki:
  - krótkie wczytywanie: ikona z klasą `.is-loading-icon`. Praca agenta to nie wczytywanie,
  - głos, gdy ktoś mówi albo Desk słucha,
  - dzwonienie, dopóki nikt nie odbierze.
- `prefers-reduced-motion`: znika przesuwanie, skalowanie i kręcenie, zostaje przenikanie.

## Podpowiedzi

Wystarczy zwykły `title`: `components/kit/Tooltips.tsx` pokaże go w wyglądzie Deska, także przy brzegu okna. Ikona bez słowa ma mieć `aria-label`. Gdy go nie ma, podpowiedź na czas pokazania sama nim zostaje, żeby czytnik ekranu nie zgubił nazwy.

## Prośba o zgodę

To jedyne miejsce, w którym wygląd wpływa na bezpieczeństwo.

- Prośba stoi nad polem pisania, wszędzie tak samo.
- Kolejność: pytanie, co dokładnie, odpowiedzi w jednym rzędzie.
- Gdy hamulec coś zatrzymał, tytuł mówi co. Zwykłe pytanie nie może go zastąpić (`askTitle`).
- Pełne żądanie wolno zwinąć tylko wtedy, gdy krótki tekst niczego nie pomija (`askNeedsRaw`).
- Długie polecenie przewija się w środku, a przyciski zawsze widać.

## Skąd bierzemy elementy

Domyślnie element pochodzi z zestawu i dostaje nasze role kolorów, nasze rozmiary i polskie słowa. Własny robimy tylko wtedy, gdy zamiana zabrałaby funkcję albo wygodę, i zapisujemy powód.

| Zestaw | Do czego | Gdzie w kodzie |
| --- | --- | --- |
| [coss ui](https://github.com/cosscom/ui), MIT | zwykłe części: przycisk, menu, okno, zakładki, lista, przełącznik, pole, podpowiedź, powiadomienie, paleta, plakietka | `styles/kit-coss.css`, `components/kit/Tooltips.tsx` |
| [AI Elements](https://github.com/vercel/ai-elements), Apache-2.0 | rozmowa: wiadomość, pole pisania, krok, plan, kolejka, zgoda, pytanie, kontekst, testy | `styles/kit-ai.css`, `components/kit/ai` |
| [AffectUI](https://github.com/flohoeller/affectui), MIT, bez „Pro” | linia pracy, skrzynka decyzji, kroki postępu, ikona kopiowania | `components/kit/affectui`, `styles/kit-affect.css` |

- Skopiowany kod ma na górze pliku źródło, licencję i to, co zmieniliśmy, oraz wpis w `THIRD_PARTY_NOTICES.md`.
- Zachowanie (klawisze, Escape, fokus) jest nasze. Nowa biblioteka wymaga zgody właściciela.
- Aktualna lista z powodami: `docs/mockups/wyglad-2/origin.js`.

## Jak to sprawdzić

`pnpm screens:diff main --only "<ekrany>"` pokaże, co się zmieniło. Obejrzyj ciemny, jasny i wąskie okno, także po angielsku.
