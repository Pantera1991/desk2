/**
 * Deterministic math for Live Board comparisons and slider scale geometry.
 * Numbers are ALWAYS computed by code from structured formula fields (fixed + perUnit * quantity)
 * or explicit numeric values — never by evaluating strings as code.
 */
import type { BoardCompareBetter, BoardCompareElement, BoardCompareItem, BoardSliderElement, ComparePricing } from "./types";

export interface EvaluatedCompareItem {
  id: string;
  label: string;
  detail?: string;
  pricing: ComparePricing;
  value: number;
  /** Percentage of the highest bar (12..100), so bars remain clearly legible. */
  percent: number;
  isWinner: boolean;
  isChosen: boolean;
}

export interface EvaluatedComparison {
  quantity: number | null;
  unit: string;
  better: BoardCompareBetter;
  items: EvaluatedCompareItem[];
  maxValue: number;
  winnerId: string | null;
  runnerUpId: string | null;
  /** Positive gap between the best bar and the runner-up; 0 on a tie or when better === "none". */
  savings: number;
  isTie: boolean;
  /** True if formula items had neither a slider nor an explicit quantity. */
  missingQuantity: boolean;
}

const CURRENCY_UNITS = new Set([
  "zł",
  "zl",
  "pln",
  "eur",
  "€",
  "usd",
  "$",
  "gbp",
  "£",
  "chf",
  "czk",
  "kč",
  "sek",
  "nok",
  "dkk",
  "jpy",
  "¥",
]);

/** True when `unit` denotes money/currency so "Najtańsza" / "Cheapest" makes sense. */
export function isCurrencyUnit(unit: string): boolean {
  const cleaned = unit.trim().toLowerCase().replace(/\./g, "");
  return CURRENCY_UNITS.has(cleaned);
}

/** Label for the winning bar depending on comparison direction and unit. */
export function winnerBadgeLabel(
  better: BoardCompareBetter,
  unit: string,
  locale: "pl" | "en" = "pl",
): string {
  const pl = locale === "pl";
  if (better === "none") return "";
  if (better === "higher") return pl ? "Najwięcej" : "Highest";
  return isCurrencyUnit(unit)
    ? (pl ? "Najtańsza" : "Cheapest")
    : (pl ? "Najmniej" : "Lowest");
}

/** Suffix for the bracket difference between winner and runner-up. */
export function diffSuffixLabel(
  better: BoardCompareBetter,
  locale: "pl" | "en" = "pl",
): string {
  const pl = locale === "pl";
  if (better === "none") return "";
  if (better === "higher") return pl ? "więcej" : "more";
  return pl ? "mniej" : "less";
}

/** Normalized 0..1 position of a slider tick along [min, max]. */
export function computeSliderTickRatio(tick: number, min: number, max: number): number {
  if (!Number.isFinite(tick) || !Number.isFinite(min) || !Number.isFinite(max) || max <= min) return 0;
  return Math.max(0, Math.min(1, (tick - min) / (max - min)));
}

export function computeOfferValue(pricing: ComparePricing, quantity: number): number {
  if (pricing.kind === "formula") {
    return Math.round((pricing.fixed + pricing.perUnit * quantity) * 100) / 100;
  }
  return Math.round(pricing.value * 100) / 100;
}

export function evaluateComparison(
  compare: BoardCompareElement,
  sliders: ReadonlyMap<string, BoardSliderElement>,
): EvaluatedComparison {
  const slider = compare.sliderId ? sliders.get(compare.sliderId) : undefined;
  const quantity = slider ? slider.value : (compare.quantity ?? null);
  const unit = compare.unit ?? "zł";
  const better: BoardCompareBetter = compare.better ?? "lower";

  const hasFormula = compare.items.some((i) => i.pricing.kind === "formula");
  const missingQuantity = hasFormula && quantity === null;

  if (missingQuantity) {
    return {
      quantity: null,
      unit,
      better,
      items: compare.items.map((item) => ({
        id: item.id,
        label: item.label,
        detail: item.detail,
        pricing: item.pricing,
        value: item.pricing.kind === "value" ? computeOfferValue(item.pricing, 0) : 0,
        percent: 12,
        isWinner: false,
        isChosen: compare.chosenId === item.id,
      })),
      maxValue: 1,
      winnerId: null,
      runnerUpId: null,
      savings: 0,
      isTie: false,
      missingQuantity: true,
    };
  }

  const effectiveQty = quantity ?? 0;
  const raw = compare.items.map((item: BoardCompareItem) => ({
    item,
    value: computeOfferValue(item.pricing, effectiveQty),
  }));

  const maxValue = Math.max(1, ...raw.map((r) => Math.abs(r.value)));

  let winnerId: string | null = null;
  let runnerUpId: string | null = null;
  let savings = 0;
  let isTie = false;

  if (better !== "none") {
    const sorted = [...raw].sort((a, b) => (better === "higher" ? b.value - a.value : a.value - b.value));
    const best = sorted[0] ?? null;
    const second = sorted[1] ?? null;
    isTie = Boolean(best && second && best.value === second.value);
    if (best && second && !isTie) {
      savings = Math.round(Math.abs(second.value - best.value) * 100) / 100;
      winnerId = best.item.id;
      runnerUpId = second.item.id;
    } else if (best && !second) {
      winnerId = best.item.id;
    }
  }

  const items: EvaluatedCompareItem[] = raw.map(({ item, value }) => ({
    id: item.id,
    label: item.label,
    detail: item.detail,
    pricing: item.pricing,
    value,
    percent: Math.max(12, Math.min(100, Math.round((Math.abs(value) / maxValue) * 100))),
    isWinner: winnerId === item.id,
    isChosen: compare.chosenId === item.id,
  }));

  return {
    quantity,
    unit,
    better,
    items,
    maxValue,
    winnerId,
    runnerUpId,
    savings,
    isTie,
    missingQuantity: false,
  };
}

/** Format a Polish/European-style spaced number + unit (e.g. "3 500 zł", "200 zł mniej"). */
export function formatBoardAmount(value: number, unit = "zł"): string {
  const rounded = Math.round(value * 100) / 100;
  const [intPart, decPart] = String(rounded).split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0");
  const num = decPart ? `${grouped},${decPart}` : grouped;
  return unit ? `${num}\u00a0${unit}` : num;
}

/** Human-readable formula caption (e.g. "100 zł + 12 zł / szt."). */
export function formatPricingFormula(pricing: ComparePricing, unit = "zł", perLabel = "szt."): string {
  if (pricing.kind === "value") return formatBoardAmount(pricing.value, unit);
  return `${formatBoardAmount(pricing.fixed, unit)} + ${formatBoardAmount(pricing.perUnit, unit)} / ${perLabel}`;
}
