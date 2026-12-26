import type { Thread } from "./chatStore";
import { latestBenchmarks, matchModelBenchmark, type ModelBenchmark } from "./modelBenchmarks";
import { threadModel } from "./tileChat";
import { fill } from "./work";

/**
 * A model is marked as pricier from this price in USD per 1M tokens of its output, whoever made it.
 * Most of what an agent costs grows with its output. The best everyday models end at 20 (Opus) and the next price is 40
 * (Fable, GPT-6.3 Astra), so 30 stands in the gap and a small change of a price moves no model over it.
 */
export const EXPENSIVE_OUTPUT_USD = 30;

/** `name`: what the list of models calls it, when that says more than the id. */
export interface ModelRef { agent: string; id: string; name?: string }
export interface ModelPrice { input: number | null; output: number }

/** Asked at each drawing of a session, and answered once for each list of prices. */
const found = new WeakMap<readonly ModelBenchmark[], Map<string, ModelPrice | null>>();

/** Per 1M tokens in USD. Null: nobody knows it. */
export function modelPrice({ agent, id, name }: ModelRef, benchmarks: readonly ModelBenchmark[] = latestBenchmarks()): ModelPrice | null {
  const known = found.get(benchmarks) ?? new Map<string, ModelPrice | null>();
  found.set(benchmarks, known);
  const key = JSON.stringify([agent, id, name]);
  let price = known.get(key);
  if (price === undefined) {
    const bench = matchModelBenchmark({ agent, id, name: name ?? id }, null, benchmarks);
    price = bench?.price1mOutput == null ? null : { input: bench.price1mInput, output: bench.price1mOutput };
    known.set(key, price);
  }
  return price;
}

/** Without a known price a model is not marked. */
export const isExpensive = (model: ModelRef, benchmarks?: readonly ModelBenchmark[]): boolean =>
  (modelPrice(model, benchmarks)?.output ?? 0) >= EXPENSIVE_OUTPUT_USD;

export function priceTip({ input, output }: ModelPrice, tr: (text: string) => string, lang: string): string {
  const [i, o] = [input ?? 0, output].map((usd) => usd.toLocaleString(lang));
  return fill(tr(input === null ? "Droższy model. Cena za 1 mln tokenów: wyjście {o} USD." : "Droższy model. Cena za 1 mln tokenów: wejście {i} USD, wyjście {o} USD."), { i, o });
}

/** "Fable 5.2" from "claude-fable-5-2[1m]". Only what the id says: without a version there is none, and a foreign id stays as it is. */
export function modelTitle(id: string): string {
  const plain = id.replace(/^.*\//, "").replace(/\[[^\]]*]$/, "").replace(/-20\d{6}$/, "");
  const [, family, major, minor] = /^(?:claude-)?([a-z]+)-(\d+)(?:-(\d{1,2}))?$/.exec(plain) ?? [];
  const [, oldMajor, oldMinor, oldFamily] = /^claude-(\d+)(?:-(\d{1,2}))?-([a-z]+)$/.exec(plain) ?? [];
  const name = family ?? oldFamily ?? /^[a-z]+$/.exec(plain)?.[0];
  if (!name) return id;
  const version = [major ?? oldMajor, minor ?? oldMinor].filter(Boolean).join(".");
  return [name[0].toUpperCase() + name.slice(1), version].filter(Boolean).join(" ");
}

/** The model to say the price of: the one the session shows, else the one that works, such as behind "Default". */
export function pricedModel({ meta, chat }: Pick<Thread, "meta" | "chat">): ModelRef | null {
  if (meta.mirror) return meta.mirrorModel ? { agent: "claude", id: meta.mirrorModel } : null;
  if (meta.autoModel && !meta.autoDecision) return null;
  const { agent, id, name } = threadModel(meta);
  const chosen = { agent, id, name };
  const works = chat.currentModel ? [{ agent, id: chat.currentModel }] : [];
  return (meta.autoModel ? [...works, chosen] : [chosen, ...works]).find((model) => modelPrice(model)) ?? null;
}
