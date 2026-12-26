/**
 * Deterministic math for Live Board comparisons.
 * Numbers are ALWAYS computed by code from structured formula fields (fixed + perUnit * quantity)
 * or explicit numeric values — never by evaluating strings as code.
 */
import type { BoardCompareElement, BoardCompareItem, BoardSliderElement, ComparePricing } from "./types";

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
  items: EvaluatedCompareItem[];
  maxValue: number;
  winnerId: string | null;
  runnerUpId: string | null;
  /** Positive savings of the cheapest offer over the second cheapest; 0 on a tie. */
  savings: number;
  isTie: boolean;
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
  const quantity = slider ? slider.value : null;
  const effectiveQty = quantity ?? 1;
  const unit = compare.unit ?? "zł";

  const raw = compare.items.map((item: BoardCompareItem) => ({
    item,
    value: computeOfferValue(item.pricing, effectiveQty),
  }));

  const maxValue = Math.max(1, ...raw.map((r) => Math.abs(r.value)));
  const sorted = [...raw].sort((a, b) => a.value - b.value);

  const best = sorted[0] ?? null;
  const second = sorted[1] ?? null;
  const isTie = Boolean(best && second && best.value === second.value);
  const savings = best && second && !isTie ? Math.round((second.value - best.value) * 100) / 100 : 0;
  const winnerId = best && !isTie ? best.item.id : null;
  const runnerUpId = second && !isTie ? second.item.id : null;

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
    items,
    maxValue,
    winnerId,
    runnerUpId,
    savings,
    isTie,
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
