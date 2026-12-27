/** Deterministic math, labels, fallback text, and SVG path geometry shared by desktop and mobile cards. */
import { formatBoardAmount } from "../liveBoard/math";
import { pluralPl } from "../liveBoard/plurals";
import type {
  ChatCard,
  OsCard,
  PraceCard,
  RysunekCard,
  RysunekStroke,
  SprawyCard,
  UserSketchStroke,
  WykresCard,
} from "./types";

export type CardLocale = "pl" | "en";

const STATUS_LABELS: Record<"gotowe" | "trwa" | "stoi", Record<CardLocale, string>> = {
  gotowe: { pl: "Gotowe", en: "Done" },
  trwa: { pl: "W toku", en: "In progress" },
  stoi: { pl: "Stoi", en: "Blocked" },
};

export function pracaStatusLabel(stan: "gotowe" | "trwa" | "stoi", locale: CardLocale = "pl"): string {
  return STATUS_LABELS[stan][locale];
}

export function formatCardNumber(value: number, unit = "", locale: CardLocale = "pl"): string {
  const formatted = formatBoardAmount(value, unit);
  return locale === "en" ? formatted.replace(",", ".") : formatted;
}

export function formatCardDecimal1(value: number, locale: CardLocale = "pl"): string {
  const s = value.toFixed(1);
  return locale === "pl" ? s.replace(".", ",") : s;
}

export interface PraceSummary {
  gotowe: number;
  trwa: number;
  stoi: number;
  total: number;
  text: string;
}

export function summarizePrace(card: PraceCard, locale: CardLocale = "pl"): PraceSummary {
  let gotowe = 0;
  let trwa = 0;
  let stoi = 0;
  for (const item of card.pozycje) {
    if (item.stan === "gotowe") gotowe += 1;
    else if (item.stan === "trwa") trwa += 1;
    else stoi += 1;
  }
  const parts: string[] = [];
  if (gotowe > 0) {
    parts.push(
      locale === "pl"
        ? `${gotowe} ${pluralPl(gotowe, "gotowa", "gotowe", "gotowych")}`
        : `${gotowe} done`,
    );
  }
  if (trwa > 0) {
    parts.push(locale === "pl" ? `${trwa} w toku` : `${trwa} in progress`);
  }
  if (stoi > 0) {
    parts.push(
      locale === "pl"
        ? `${stoi} ${pluralPl(stoi, "stoi", "stoją", "stoi")}`
        : `${stoi} blocked`,
    );
  }
  return { gotowe, trwa, stoi, total: card.pozycje.length, text: parts.join(", ") };
}

export function formatMinutesClock(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  const h = Math.floor(safe / 60) % 24;
  const m = safe % 60;
  return `${h}:${String(m).padStart(2, "0")}`;
}

export function formatDuration(minutes: number, locale: CardLocale = "pl"): string {
  const safe = Math.max(0, Math.round(minutes));
  if (safe < 60) return `${safe} min`;
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  if (locale === "en") return m === 0 ? `${h} h` : `${h} h ${m} min`;
  return m === 0 ? `${h} godz.` : `${h} godz. ${m} min`;
}

export interface OsSummary {
  totalWorkMin: number;
  totalWaitMin: number;
  totalSpanMin: number;
  rangeStart: number;
  rangeEnd: number;
  ticks: number[];
}

export function summarizeOs(card: OsCard): OsSummary {
  let totalWorkMin = 0;
  let totalWaitMin = 0;
  for (const p of card.pozycje) {
    const dur = Math.max(0, p.do - p.od);
    if (p.rodzaj === "czeka") totalWaitMin += dur;
    else totalWorkMin += dur;
  }
  const rangeStart = card.od;
  const rangeEnd = Math.max(card.do, card.od + 1);
  const span = rangeEnd - rangeStart;
  const stepCandidates = [5, 10, 15, 20, 30, 60, 120, 180, 240, 360, 720, 1440];
  const step = stepCandidates.find((s) => span / s <= 6) ?? 1440;
  const firstTick = Math.ceil(rangeStart / step) * step;
  const ticks: number[] = [];
  for (let t = firstTick; t <= rangeEnd; t += step) {
    if (t === firstTick || (rangeEnd - t) >= step * 0.15 || t === rangeEnd) ticks.push(t);
  }
  if (!ticks.length) ticks.push(rangeStart, rangeEnd);
  return {
    totalWorkMin,
    totalWaitMin,
    totalSpanMin: Math.round(span),
    rangeStart,
    rangeEnd,
    ticks,
  };
}

export function osRatio(minute: number, rangeStart: number, rangeEnd: number): number {
  if (!Number.isFinite(minute) || !Number.isFinite(rangeStart) || !Number.isFinite(rangeEnd) || rangeEnd <= rangeStart) {
    return 0;
  }
  return Math.max(0, Math.min(1, (minute - rangeStart) / (rangeEnd - rangeStart)));
}

export interface WykresScale {
  min: number;
  max: number;
  ticks: number[];
}

function niceStep(range: number, targetTicks: number): number {
  if (range <= 0 || !Number.isFinite(range)) return 1;
  const rough = range / Math.max(1, targetTicks);
  const pow = Math.pow(10, Math.floor(Math.log10(rough)));
  const frac = rough / pow;
  const nice = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 2.5 ? 2.5 : frac <= 4 ? 4 : frac <= 5 ? 5 : 10;
  return nice * pow;
}

export function computeWykresScale(card: WykresCard): WykresScale {
  const all: number[] = [];
  for (const s of card.serie) {
    for (const v of s.v) {
      if (Number.isFinite(v)) all.push(v);
    }
  }
  if (!all.length) return { min: 0, max: 10, ticks: [0, 5, 10] };
  const rawMin = Math.min(...all);
  const rawMax = Math.max(...all);
  const baseMin = rawMin >= 0 ? 0 : rawMin;
  const span = Math.max(rawMax - baseMin, Math.abs(rawMax) * 0.1, 1);
  const step = niceStep(span, 3);
  const min = rawMin >= 0 ? 0 : Math.floor(rawMin / step) * step;
  const max = Math.ceil(rawMax / step) * step;
  const safeMax = max <= min ? min + step : max;
  const ticks: number[] = [];
  for (let v = min; v <= safeMax + step * 0.001; v += step) {
    ticks.push(Math.round(v * 1000) / 1000);
  }
  return { min, max: safeMax, ticks };
}

export function formatSprawyReply(card: SprawyCard, choices: Record<string, string>): string[] {
  const lines: string[] = [];
  for (const item of card.pozycje) {
    const picked = choices[item.id];
    if (!picked) continue;
    const label = item.krotko || item.gdzie;
    lines.push(`${label}: ${picked.toLowerCase()}`);
  }
  return lines;
}

export function formatWykresTable(card: WykresCard, locale: CardLocale = "pl"): string {
  const dayHeader = locale === "pl" ? "Dzień" : "Label";
  const unitSuffix = card.jednostka ? `, ${card.jednostka}` : "";
  const headers = [dayHeader, ...card.serie.map((s) => `${s.nazwa}${unitSuffix}`)];
  const rows = card.os.map((label, idx) => [
    label,
    ...card.serie.map((s) => {
      const val = s.v[idx];
      return Number.isFinite(val) ? formatCardDecimal1(val, locale) : "—";
    }),
  ]);
  const lines = [
    card.tytul,
    headers.join("\t"),
    ...rows.map((r) => r.join("\t")),
  ];
  return lines.join("\n");
}

export function formatCardFallbackText(card: ChatCard, locale: CardLocale = "pl"): string {
  switch (card.karta) {
    case "sprawy":
      return [
        card.tytul,
        ...card.pozycje.map((p, i) => `${i + 1}. ${p.gdzie}: ${p.pytanie} (${p.opcje.join(" / ")})`),
      ].join("\n");
    case "prace": {
      const summary = summarizePrace(card, locale);
      return [
        summary.text ? `${card.tytul} (${summary.text})` : card.tytul,
        ...card.pozycje.map(
          (p) =>
            `- ${p.nazwa}${p.model ? ` (${p.model})` : ""}: ${pracaStatusLabel(p.stan, locale).toLowerCase()}, ${locale === "pl" ? "krok" : "step"} ${p.kroki[0]} ${locale === "pl" ? "z" : "of"} ${p.kroki[1]}. ${p.teraz}`,
        ),
      ].join("\n");
    }
    case "wykres":
      return formatWykresTable(card, locale);
    case "os":
      return [
        card.tytul,
        ...card.pozycje.map(
          (p) => `- ${formatMinutesClock(p.od)}–${formatMinutesClock(p.do)} ${p.nazwa}, ${formatDuration(p.do - p.od, locale)}`,
        ),
      ].join("\n");
    case "porownanie":
      return [card.tytul, ...card.zmiany.map((z) => `- ${z}`)].join("\n");
    case "schemat":
      return [
        card.tytul,
        ...card.wezly.map((w, i) => `${i + 1}. ${w.nazwa}. ${w.opis}`),
      ].join("\n");
    case "rysunek":
      return [card.tytul, card.opis].filter(Boolean).join("\n");
  }
}

export function cardCopyText(card: ChatCard, locale: CardLocale = "pl"): string {
  if (card.karta === "wykres") return formatWykresTable(card, locale);
  if (card.tekst && card.tekst.trim()) return card.tekst.trim();
  return formatCardFallbackText(card, locale);
}

/** Deterministic wobble matching the mockup's hand-drawn aesthetic. */
function fala(n: number): number {
  return (Math.sin(n * 12.9898) * 43758.5453) % 1;
}

function wobbleLine(x1: number, y1: number, x2: number, y2: number, n: number): string {
  const d = Math.hypot(x2 - x1, y2 - y1);
  if (d < 0.001) return `L${x2} ${y2}`;
  const o = fala(n) * Math.min(2.2, d / 60);
  const cx = ((x1 + x2) / 2 - ((y2 - y1) / d) * o).toFixed(1);
  const cy = ((y1 + y2) / 2 + ((x2 - x1) / d) * o).toFixed(1);
  return `Q${cx} ${cy} ${x2} ${y2}`;
}

export function arrowHeadPath(x1: number, y1: number, x2: number, y2: number, r = 8): string {
  const a = Math.atan2(y2 - y1, x2 - x1);
  const pt = (b: number) => `${(x2 - r * Math.cos(a + b)).toFixed(1)} ${(y2 - r * Math.sin(a + b)).toFixed(1)}`;
  return `M${pt(0.5)}L${x2} ${y2}L${pt(-0.5)}`;
}

export function rysunekStrokePath(stroke: RysunekStroke, index: number): string {
  const kind = stroke[0];
  if (kind === "l") {
    return `M${stroke[1]} ${stroke[2]}${wobbleLine(stroke[1], stroke[2], stroke[3], stroke[4], index)}`;
  }
  if (kind === "p") {
    const coords = stroke.slice(1) as number[];
    let d = `M${coords[0]} ${coords[1]}`;
    for (let j = 2; j < coords.length; j += 2) {
      d += wobbleLine(coords[j - 2]!, coords[j - 1]!, coords[j]!, coords[j + 1]!, index + j);
    }
    return d;
  }
  if (kind === "o") {
    const [, cx, cy, r] = stroke;
    return `M${cx + r} ${cy}a${r} ${r} 0 1 1 0 -0.1`;
  }
  if (kind === "s") {
    return `M${stroke[1]} ${stroke[2]}${wobbleLine(stroke[1], stroke[2], stroke[3], stroke[4], index)}${arrowHeadPath(stroke[1], stroke[2], stroke[3], stroke[4])}`;
  }
  if (kind === "m") {
    return `M${stroke[1]} ${stroke[2]}L${stroke[3]} ${stroke[4]}${arrowHeadPath(stroke[1], stroke[2], stroke[3], stroke[4])}${arrowHeadPath(stroke[3], stroke[4], stroke[1], stroke[2])}`;
  }
  return "";
}

export function userSketchPath(stroke: UserSketchStroke): string {
  if (stroke.p.length < 2) return "";
  if (stroke.t === "strzalka") {
    const start = stroke.p[0]!;
    const end = stroke.p[stroke.p.length - 1]!;
    return `M${start[0]} ${start[1]}L${end[0]} ${end[1]}${arrowHeadPath(start[0], start[1], end[0], end[1], 13)}`;
  }
  return `M${stroke.p.map(([x, y]) => `${x} ${y}`).join("L")}`;
}

export function rysunekCardHasData(card: RysunekCard): boolean {
  return card.kreski.length > 0;
}
