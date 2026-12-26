import type { Kind } from "./types";

type Numbers = Record<string, number | string>;
interface Said {
  pl: string;
  en: string;
}

/** What the element is called in a sentence. */
export interface Named {
  text: string;
  what: "button" | "link" | "field" | "image" | "text" | "element";
}

/** As much of a text as fits in a sentence. */
export function short(text: string): string {
  const plain = text.replace(/\s+/g, " ").trim();
  return plain.length > 60 ? `${plain.slice(0, 59).trimEnd()}…` : plain;
}

const NOUN_PL = { button: "Przycisk", link: "Link", field: "Pole", image: "Obrazek", text: "Tekst", element: "Element" };
const NOUN_EN = { button: "Button", link: "Link", field: "Field", image: "Picture", text: "Text", element: "Element" };

const pl = (n: Named) => (n.text ? `${NOUN_PL[n.what]} „${n.text}”` : NOUN_PL[n.what]);
const en = (n: Named) => (n.text ? `${NOUN_EN[n.what]} “${n.text}”` : NOUN_EN[n.what]);
/** Polish writes 2,9 and not 2.9. */
const comma = (value: number | string) => String(value).replace(".", ",");
const same = (n: Named, text: boolean): Named => (text ? { ...n, what: "text" } : n);

function one(kind: Kind, variant: string | undefined, d: Numbers, n: Named): Said {
  const text = same(n, true);
  switch (kind) {
    case "page-wide":
      return {
        pl: `Strona jest szersza od okna o ${d.over} px i trzeba ją przesuwać w bok.${n.text ? ` Rozpycha ją „${n.text}”.` : ""}`,
        en: `The page is ${d.over} px wider than the window, so it has to be moved sideways.${n.text ? ` It is pushed out by “${n.text}”.` : ""}`,
      };
    case "text-cut":
      if (variant === "hint") return { pl: `Podpowiedź w polu „${n.text}” nie mieści się i jest ucięta.`, en: `The hint in the field “${n.text}” does not fit and is cut off.` };
      if (variant === "half") return { pl: `${pl(text)} jest ucięty w połowie wysokości liter.`, en: `${en(text)} is cut through the middle of its letters.` };
      if (variant === "lines") return { pl: `${pl(text)} nie mieści się: widać tylko pierwszy wiersz.`, en: `${en(text)} does not fit: only its first line shows.` };
      return { pl: `${pl(text)} jest ucięty: brakuje ${d.lost} px z boku.`, en: `${en(text)} is cut off: ${d.lost} px are missing at the side.` };
    case "text-spill":
      return variant === "down"
        ? { pl: `${pl(text)} wychodzi ${d.over} px pod swoje pole.`, en: `${en(text)} runs ${d.over} px below its box.` }
        : { pl: `${pl(text)} wychodzi ${d.over} px poza swoje pole.`, en: `${en(text)} runs ${d.over} px out of its box.` };
    case "text-ellipsis":
      return { pl: `${pl(text)} jest skrócony wielokropkiem i nie widać, gdzie przeczytać całość.`, en: `${en(text)} is shortened with dots, and nothing shows where to read all of it.` };
    case "overlap":
      if (variant === "controls") return { pl: `${pl(n)} nachodzi na ${d.other ? `„${d.other}”` : "sąsiedni przycisk"}.`, en: `${en(n)} lies on ${d.other ? `“${d.other}”` : "the button next to it"}.` };
      if (variant === "drawing") return { pl: `Rysunek może wchodzić na tekst „${n.text}” (${d.pixels} px).`, en: `A drawing may run into the text “${n.text}” (${d.pixels} px).` };
      if (variant === "covered") return { pl: `${pl(text)} jest częściowo zasłonięty${d.other ? ` przez „${d.other}”` : ""}.`, en: `${en(text)} is partly covered${d.other ? ` by “${d.other}”` : ""}.` };
      return { pl: `Dwa teksty nachodzą na siebie: „${n.text}” i „${d.other}”.`, en: `Two texts lie on each other: “${n.text}” and “${d.other}”.` };
    case "off-screen":
      return variant === "field"
        ? { pl: `${pl(n)} jest ucięty przez krawędź i nie da się go przewinąć (nie widać ${d.hidden}%).`, en: `${en(n)} is cut by an edge and cannot be scrolled into view (${d.hidden}% is hidden).` }
        : { pl: `${pl(n)} wystaje poza ekran i nie da się do niego przewinąć (nie widać ${d.hidden}%).`, en: `${en(n)} sticks out of the screen and cannot be scrolled into view (${d.hidden}% is hidden).` };
    case "contrast": {
      if (variant === "unknown") return { pl: `${pl(text)} może być słabo widoczny: leży na zdjęciu albo na tle o wielu kolorach.`, en: `${en(text)} may be hard to read: it lies on a picture or on a background of many colours.` };
      const pale = { pl: `${pl(text)} słabo widać na tle: kontrast ${comma(d.ratio)}, a potrzeba co najmniej ${comma(d.need)}.`, en: `${en(text)} is hard to see on its background: contrast ${d.ratio}, and at least ${d.need} is needed.` };
      if (variant === "hidden") return { pl: `${pale.pl} Czytnik ekranu go pomija, więc może to być tylko ozdoba.`, en: `${pale.en} A screen reader skips it, so it may be only a decoration.` };
      return pale;
    }
    case "touch-target":
      return { pl: `${pl(n)} trudno trafić palcem: ma ${d.width} × ${d.height} px, a obok są inne. Potrzeba ${d.need} × ${d.need} px albo odstępu.`, en: `${en(n)} is hard to hit with a finger: ${d.width} × ${d.height} px with others right next to it. It needs ${d.need} × ${d.need} px or more room around.` };
    case "broken-image":
      if (variant === "icon") return { pl: `Ikona się nie wczytała (${d.file}).`, en: `An icon did not load (${d.file}).` };
      if (variant === "background") return { pl: `Obraz w tle się nie wczytał (${d.file}).`, en: `A background picture did not load (${d.file}).` };
      return { pl: `${pl({ ...n, what: "image" })} się nie wczytał (${d.file}).`, en: `${en({ ...n, what: "image" })} did not load (${d.file}).` };
    case "blank":
      return variant === "main"
        ? { pl: `Główna część ekranu jest pusta po ${d.seconds} s.`, en: `The main part of the screen is empty after ${d.seconds} s.` }
        : { pl: `Ekran jest pusty po ${d.seconds} s.`, en: `The screen is empty after ${d.seconds} s.` };
    case "loading":
      return { pl: `Ekran wczytuje się już ${d.seconds} s i nic się na nim nie pojawia.`, en: `The screen has been loading for ${d.seconds} s and nothing shows up.` };
    case "leak":
      if (variant === "key") return { pl: `Zamiast tekstu widać nazwę techniczną „${d.word}”.`, en: `A technical name shows instead of a text: “${d.word}”.` };
      if (variant === "field") return { pl: `W tekście zostało niewypełnione miejsce „${d.word}”.`, en: `A place in the text was left unfilled: “${d.word}”.` };
      return { pl: `Na stronie widać techniczne „${d.word}” zamiast prawdziwej treści.`, en: `The page shows a technical “${d.word}” instead of the real content.` };
    case "no-name":
      if (variant === "field") return { pl: "Pole nie ma nazwy: osoba z czytnikiem ekranu nie dowie się, co wpisać.", en: "A field has no name: somebody with a screen reader will not learn what to type." };
      if (variant === "link") return { pl: "Link nie ma nazwy: osoba z czytnikiem ekranu nie dowie się, dokąd prowadzi.", en: "A link has no name: somebody with a screen reader will not learn where it leads." };
      return { pl: "Przycisk nie ma nazwy: osoba z czytnikiem ekranu nie dowie się, co robi.", en: "A button has no name: somebody with a screen reader will not learn what it does." };
    case "squashed":
      return { pl: `Kółko jest spłaszczone: ma ${d.width} × ${d.height} px, bo obok zabrakło miejsca.`, en: `A circle is pressed flat: it is ${d.width} × ${d.height} px, because there was no room next to it.` };
    case "js-error":
      return { pl: `Na stronie wystąpił błąd programu: ${d.message}`, en: `A program error happened on the page: ${d.message}` };
    case "request-failed":
      return {
        pl: `Strona nie dostała danych, o które prosiła (${d.address}${d.status ? `, odpowiedź ${d.status}` : ", brak odpowiedzi"}).`,
        en: `The page did not get data it asked for (${d.address}${d.status ? `, answer ${d.status}` : ", no answer"}).`,
      };
    case "dead-click":
      return {
        pl: `Kliknięcie ${n.text ? `„${n.text}”` : "w ten element"} nic nie robi${variant === "covered" ? `, bo leży na nim coś innego (${d.cover})` : ""}.`,
        en: `Clicking ${n.text ? `“${n.text}”` : "this element"} does nothing${variant === "covered" ? `, because something else lies on it (${d.cover})` : ""}.`,
      };
  }
}

export function say(kind: Kind, variant: string | undefined, numbers: Numbers, named: Named, count = 1): Said {
  const said = one(kind, variant, numbers, named);
  if (count < 2) return said;
  return { pl: `${said.pl} Takich miejsc jest ${count}.`, en: `${said.en} There are ${count} such places.` };
}
