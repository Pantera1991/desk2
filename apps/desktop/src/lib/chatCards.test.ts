import { describe, expect, it } from "vitest";
import {
  CHAT_CARDS_PROMPT_EN,
  CHAT_CARDS_PROMPT_PL,
  CHAT_CARD_LIMITS,
  cardCopyText,
  chatCardsPrompt,
  computeWykresScale,
  formatDuration,
  formatMinutesClock,
  formatSprawyReply,
  formatWykresTable,
  hasUnclosedCardFence,
  hasUnsafeCardText,
  isSafeCardImageRef,
  parseChatCard,
  rysunekStrokePath,
  stripChatCardsForPlainText,
  summarizeOs,
  summarizePrace,
  userSketchPath,
  type OsCard,
  type PraceCard,
  type RysunekCard,
  type SchematCard,
  type SprawyCard,
  type WykresCard,
} from "@desk2/protocol";

export const SAMPLE_CARDS = {
  sprawy: {
    karta: "sprawy",
    tytul: "Co czeka na Ciebie",
    pozycje: [
      { id: "filtr", gdzie: "Filtry zamówień", pytanie: "Czy filtr po dacie wysyłki ma działać też w archiwum?", krotko: "Filtr w archiwum", opcje: ["Tak", "Nie"] },
      { id: "blat", gdzie: "Stolik na stronie", pytanie: "Jaki blat pokazać na głównym zdjęciu?", krotko: "Blat na zdjęciu", opcje: ["Dąb", "Orzech", "Biały"] },
      { id: "galezie", gdzie: "Porządki w repozytorium", pytanie: "Usunąć 14 gałęzi bez zmian od trzech miesięcy?", krotko: "Usunąć stare gałęzie", opcje: ["Tak", "Nie"] },
    ],
  } satisfies SprawyCard,
  prace: {
    karta: "prace",
    tytul: "Stan prac",
    pozycje: [
      { nazwa: "Koszyk na telefonie", kto: "claude", model: "Model A", stan: "stoi", kroki: [2, 5], teraz: "Stoi od 25 min. Brakuje cennika dostawy." },
      { nazwa: "Filtry zamówień", kto: "codex", model: "Model B", stan: "trwa", kroki: [4, 6], teraz: "Pisze testy filtra." },
      { nazwa: "Faktury PDF", kto: "codex", model: "Model B", stan: "trwa", kroki: [1, 4], teraz: "Czyta wzór faktury." },
      { nazwa: "Strona kontaktu", kto: "claude", model: "Model A", stan: "gotowe", kroki: [3, 3], teraz: "Formularz wysyła wiadomość." },
      { nazwa: "Kolejka webhooków", kto: "claude", model: "Model A", stan: "gotowe", kroki: [5, 5], teraz: "Brak duplikatów zamówień." },
    ],
  } satisfies PraceCard,
  wykres: {
    karta: "wykres",
    tytul: "Czas sprawdzania zmian",
    jednostka: "min",
    os: ["10 gru", "11 gru", "12 gru", "13 gru", "14 gru", "15 gru", "16 gru", "17 gru", "18 gru", "19 gru", "20 gru", "21 gru"],
    serie: [
      { nazwa: "Budowanie", v: [9.2, 9.6, 9.1, 9.8, 10.4, 10.1, 10.6, 6.2, 5.9, 5.4, 5.6, 5.1] },
      { nazwa: "Testy", v: [3.1, 3.3, 3.2, 3.6, 3.5, 3.9, 4.0, 4.1, 3.8, 3.4, 2.9, 2.8] },
    ],
    uwaga: [7, "pamięć podręczna"],
  } satisfies WykresCard,
  os: {
    karta: "os",
    tytul: "Jak szła praca nad filtrem",
    data: "20 grudnia",
    od: 600,
    do: 740,
    pozycje: [
      { nazwa: "Plan", od: 602, do: 611, rodzaj: "praca" },
      { nazwa: "Kod", od: 611, do: 648, rodzaj: "praca" },
      { nazwa: "Czeka na Ciebie", od: 648, do: 683, rodzaj: "czeka" },
      { nazwa: "Poprawki", od: 683, do: 709, rodzaj: "praca" },
      { nazwa: "Testy", od: 709, do: 728, rodzaj: "praca" },
    ],
  } satisfies OsCard,
  porownanie: {
    karta: "porownanie",
    tytul: "Koszyk przed i po",
    przed: "docs/before.png",
    po: "artifact:demo-cart-v2",
    zmiany: [
      "Podsumowanie stoi obok produktów.",
      "Koszt dostawy widać od razu.",
      "Przycisk Zapłać ma pełną szerokość.",
    ],
  },
  schemat: {
    karta: "schemat",
    tytul: "Droga powiadomienia",
    wezly: [
      { id: "desk", nazwa: "Desk", ikona: "laptop", opis: "Wykrywa koniec pracy agenta." },
      { id: "serwer", nazwa: "Serwer powiadomień", ikona: "server", opis: "Przekazuje ogólny tekst bez treści rozmowy." },
      { id: "telefon", nazwa: "Telefon", ikona: "phone", opis: "Pobiera szczegóły bezpośrednio z Deska." },
    ],
    linie: [
      ["desk", "serwer", "ogólny tekst"],
      ["serwer", "telefon", "powiadomienie"],
    ],
    powrot: ["telefon", "desk", "szczegóły i Twoja odpowiedź"],
  } satisfies SchematCard,
  rysunek: {
    karta: "rysunek",
    tytul: "Stolik z szufladą i półką",
    w: 640,
    h: 372,
    opis: "Stolik 60 na 40 cm, wysoki na 45 cm.",
    kreski: [
      ["p", 170, 130, 230, 90, 510, 90, 450, 130, 170, 130],
      ["l", 450, 130, 450, 142],
      ["o", 310, 164, 5],
      ["m", 184, 336, 436, 336],
      ["t", 310, 356, "60 cm", "middle"],
      ["s", 310, 202, 310, 184],
    ],
  } satisfies RysunekCard,
};

describe("chatCards protocol validation & limits", () => {
  it("parses all 7 mockup card kinds cleanly", () => {
    for (const [key, sample] of Object.entries(SAMPLE_CARDS)) {
      const res = parseChatCard(JSON.stringify(sample));
      expect(res.status, key).toBe("ok");
      if (res.status === "ok") {
        expect(res.card.karta).toBe(key);
        expect(res.empty).toBe(false);
      }
    }
  });

  it("marks empty cards as empty rather than invalid", () => {
    const res = parseChatCard(JSON.stringify({ karta: "prace", tytul: "Prace", pozycje: [] }));
    expect(res.status).toBe("ok");
    if (res.status === "ok") expect(res.empty).toBe(true);

    const emptyDraw = parseChatCard(JSON.stringify({ karta: "rysunek", tytul: "Szkic", w: 400, h: 300, opis: "Pusty", kreski: [] }));
    expect(emptyDraw.status).toBe("ok");
    if (emptyDraw.status === "ok") expect(emptyDraw.empty).toBe(true);
  });

  it("rejects HTML tags, event handlers, and network URLs anywhere in card fields", () => {
    expect(hasUnsafeCardText("<b>hi</b>")).toBe(true);
    expect(hasUnsafeCardText("https://example.test/img.png")).toBe(true);
    expect(hasUnsafeCardText("javascript:alert(1)")).toBe(true);
    expect(hasUnsafeCardText("a < b && c > d")).toBe(false);

    const withHtml = parseChatCard(JSON.stringify({ ...SAMPLE_CARDS.prace, tytul: "<script>alert(1)</script>" }));
    expect(withHtml.status).toBe("invalid");

    const withUrl = parseChatCard(JSON.stringify({ ...SAMPLE_CARDS.porownanie, przed: "https://example.test/a.png" }));
    expect(withUrl.status).toBe("invalid");

    const withTraversal = parseChatCard(JSON.stringify({ ...SAMPLE_CARDS.porownanie, po: "../../etc/passwd" }));
    expect(withTraversal.status).toBe("invalid");

    expect(isSafeCardImageRef("docs/screen.png")).toBe(true);
    expect(isSafeCardImageRef("artifact:demo-1")).toBe(true);
    expect(isSafeCardImageRef("artifact:demo-1/v2")).toBe(true);
    expect(isSafeCardImageRef("file:///etc/passwd")).toBe(false);
    expect(isSafeCardImageRef("//cdn.example.test/a.png")).toBe(false);
    expect(isSafeCardImageRef("data:image/png;base64,abc")).toBe(false);
  });

  it("rejects unknown kinds, broken JSON, and out-of-limit data with safe fallback text", () => {
    const unknown = parseChatCard(JSON.stringify({ karta: "nieznana", tytul: "Test", tekst: "Fallback z karty" }));
    expect(unknown.status).toBe("invalid");
    if (unknown.status === "invalid") expect(unknown.fallbackText).toBe("Fallback z karty");

    const broken = parseChatCard('{"karta":"prace","tytul":"X","tekst":"Prosty opis po awarii",');
    expect(broken.status).toBe("invalid");
    if (broken.status === "invalid") expect(broken.fallbackText).toBe("Prosty opis po awarii");

    const noTekst = parseChatCard(JSON.stringify({ karta: "nieznana", tytul: "Zapas", liczba: 42 }));
    expect(noTekst.status).toBe("invalid");
    if (noTekst.status === "invalid") {
      expect(noTekst.fallbackText).toContain("tytul: Zapas");
      expect(noTekst.fallbackText).toContain("liczba: 42");
    }

    const tooMany = parseChatCard(JSON.stringify({
      karta: "sprawy",
      tytul: "Za dużo",
      pozycje: Array.from({ length: CHAT_CARD_LIMITS.sprawy.maxItems + 1 }, (_, i) => ({
        id: `p${i}`, gdzie: "A", pytanie: "B", opcje: ["Tak"],
      })),
    }));
    expect(tooMany.status).toBe("invalid");

    const huge = parseChatCard(JSON.stringify({ karta: "prace", tytul: "X", tekst: "a".repeat(CHAT_CARD_LIMITS.maxJsonChars) }));
    expect(huge.status).toBe("invalid");
  });

  it("handles streaming card splits at every character boundary", () => {
    const full = `Krótkie zdanie.\n\n\`\`\`desk-karta\n${JSON.stringify(SAMPLE_CARDS.prace)}\n\`\`\`\n\nKoniec.`;
    const fenceStart = full.indexOf("```desk-karta");
    const fenceEnd = full.indexOf("\n```\n", fenceStart) + 4;
    for (let i = 1; i <= full.length; i += 7) {
      const slice = full.slice(0, i);
      const unclosed = hasUnclosedCardFence(slice);
      if (i > fenceStart + 13 && i < fenceEnd) {
        expect(unclosed, `offset ${i}`).toBe(true);
      } else if (i >= fenceEnd) {
        expect(unclosed, `offset ${i}`).toBe(false);
      }
    }
    expect(hasUnclosedCardFence(full)).toBe(false);
  });

  it("strips desk-karta blocks into plain text for older clients", () => {
    const md = `Dwie gotowe.\n\n\`\`\`desk-karta\n${JSON.stringify(SAMPLE_CARDS.prace)}\n\`\`\`\n`;
    const stripped = stripChatCardsForPlainText(md, "pl");
    expect(stripped).not.toContain("```desk-karta");
    expect(stripped).toContain("Stan prac (2 gotowe, 2 w toku, 1 stoi)");
    expect(stripped).toContain("Koszyk na telefonie");
  });
});

describe("chatCards deterministic calculations & geometry", () => {
  it("computes work counters with Polish plurals", () => {
    const summary = summarizePrace(SAMPLE_CARDS.prace, "pl");
    expect(summary).toMatchObject({ gotowe: 2, trwa: 2, stoi: 1, total: 5 });
    expect(summary.text).toBe("2 gotowe, 2 w toku, 1 stoi");

    const one = summarizePrace({ ...SAMPLE_CARDS.prace, pozycje: [SAMPLE_CARDS.prace.pozycje[3]!] }, "pl");
    expect(one.text).toBe("1 gotowa");

    const five = summarizePrace({
      ...SAMPLE_CARDS.prace,
      pozycje: Array.from({ length: 5 }, (_, i) => ({
        nazwa: `T${i}`, stan: "gotowe" as const, kroki: [1, 1] as [number, number], teraz: "",
      })),
    }, "pl");
    expect(five.text).toBe("5 gotowych");
  });

  it("computes timeline durations, clock formatting, and chart scales", () => {
    expect(formatMinutesClock(602)).toBe("10:02");
    expect(formatDuration(35, "pl")).toBe("35 min");
    expect(formatDuration(75, "pl")).toBe("1 godz. 15 min");

    const os = summarizeOs(SAMPLE_CARDS.os);
    expect(os.totalWorkMin).toBe(9 + 37 + 26 + 19);
    expect(os.totalWaitMin).toBe(35);
    expect(os.totalSpanMin).toBe(140);
    expect(os.ticks.length).toBeGreaterThanOrEqual(2);

    const scale = computeWykresScale(SAMPLE_CARDS.wykres);
    expect(scale.min).toBe(0);
    expect(scale.max).toBeGreaterThanOrEqual(10.6);
    expect(scale.ticks[0]).toBe(0);
    expect(scale.ticks.at(-1)!).toBeGreaterThanOrEqual(10.6);
  });

  it("formats sprawy replies and chart copy tables", () => {
    expect(formatSprawyReply(SAMPLE_CARDS.sprawy, { filtr: "Tak", blat: "Dąb" })).toEqual([
      "Filtr w archiwum: tak",
      "Blat na zdjęciu: dąb",
    ]);

    const table = formatWykresTable(SAMPLE_CARDS.wykres, "pl");
    expect(table).toContain("Dzień\tBudowanie, min\tTesty, min");
    expect(table).toContain("10 gru\t9,2\t3,1");
    expect(cardCopyText(SAMPLE_CARDS.wykres, "pl")).toBe(table);
  });

  it("generates deterministic SVG paths for rysunek strokes and user sketches", () => {
    expect(rysunekStrokePath(["l", 10, 20, 100, 20], 0)).toMatch(/^M10 20Q/);
    expect(rysunekStrokePath(["o", 50, 50, 10], 1)).toBe("M60 50a10 10 0 1 1 0 -0.1");
    expect(rysunekStrokePath(["s", 0, 0, 10, 0], 2)).toContain("M");
    expect(userSketchPath({ t: "pioro", p: [[1, 2], [3, 4], [5, 6]] })).toBe("M1 2L3 4L5 6");
    expect(userSketchPath({ t: "strzalka", p: [[0, 0], [50, 0]] })).toMatch(/^M0 0L50 0M/);
  });

  it("keeps agent instructions concise (<= 1200 chars) in both languages", () => {
    expect(CHAT_CARDS_PROMPT_PL.length).toBeLessThanOrEqual(1200);
    expect(CHAT_CARDS_PROMPT_EN.length).toBeLessThanOrEqual(1200);
    expect(chatCardsPrompt("pl")).toBe(CHAT_CARDS_PROMPT_PL);
    expect(chatCardsPrompt("en")).toBe(CHAT_CARDS_PROMPT_EN);
  });
});
