import { useTr } from "@/dc/useTr";
import type { ModelBenchmark } from "@/lib/modelBenchmarks";
import { isExpensive, modelPrice, priceTip, type ModelRef } from "@/lib/modelPrice";
import { usePrefs } from "@/state/prefs";
import "./priceMark.css";

/** Says that a model is pricier than most, with its price in the tooltip. Nothing for the others and when the price is not known. */
export function PriceMark({ model, benchmarks }: { model: ModelRef | null | undefined; benchmarks?: readonly ModelBenchmark[] }) {
  const tr = useTr();
  const { lang } = usePrefs();
  const price = model && isExpensive(model, benchmarks) ? modelPrice(model, benchmarks) : null;
  return price && <span className="price-mark" title={priceTip(price, tr, lang)}>{tr("droższy")}</span>;
}
