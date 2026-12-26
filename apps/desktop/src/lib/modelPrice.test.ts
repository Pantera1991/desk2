import { afterEach, describe, expect, it } from "vitest";
import { makeTr } from "@/i18n/tpl";
import { emptyChat } from "./chatModel";
import type { Thread } from "./chatStore";
import { FALLBACK_BENCHMARKS, type ModelBenchmark } from "./modelBenchmarks";
import { EXPENSIVE_OUTPUT_USD, isExpensive, modelPrice, modelTitle, pricedModel, priceTip } from "./modelPrice";

const claude = (id: string) => ({ agent: "claude", id });

describe("which model is marked as pricier", () => {
  it("goes by the price of the output and not by a name", () => {
    expect(["claude-fable-5-2", "claude-fable-5-2[1m]", "fable"].map((id) => isExpensive(claude(id)))).toEqual([true, true, true]);
    expect(["claude-opus-5-6", "opus", "claude-sonnet-5-6", "sonnet", "claude-haiku-5-5", "haiku"].filter((id) => isExpensive(claude(id)))).toEqual([]);
    const others = { codex: ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra"], gemini: ["gemini-4-carbon-high", "gemini-4-neon"], opencode: ["openai/gpt-6.3-astra", "anthropic/claude-fable-5-2", "anthropic/claude-opus-5-6"] };
    expect(Object.entries(others).flatMap(([agent, ids]) => ids.filter((id) => isExpensive({ agent, id })))).toEqual(["gpt-6.3-astra", "openai/gpt-6.3-astra", "anthropic/claude-fable-5-2"]);
  });

  it("the limit stands in a gap of the known prices, so no model is close to it", () => {
    const prices = FALLBACK_BENCHMARKS.flatMap((b) => b.price1mOutput ?? []);
    expect([Math.max(...prices.filter((p) => p < EXPENSIVE_OUTPUT_USD)), Math.min(...prices.filter((p) => p >= EXPENSIVE_OUTPUT_USD))]).toEqual([20, 40]);
  });

  it("without a known price there is no mark", () => {
    for (const model of [claude("claude-fable-9"), claude("default"), claude(""), { agent: "opencode", id: "", name: "Model domyślny" }, { agent: "opencode", id: "ollama/my-own" }]) {
      expect([modelPrice(model), isExpensive(model)], model.id).toEqual([null, false]);
    }
    const free = FALLBACK_BENCHMARKS.map((b): ModelBenchmark => ({ ...b, price1mOutput: null }));
    expect(isExpensive(claude("claude-fable-5-2"), free)).toBe(false);
    // New prices count at once.
    expect(isExpensive(claude("claude-opus-5-6"), FALLBACK_BENCHMARKS.map((b) => ({ ...b, price1mOutput: 30 })))).toBe(true);
  });

  it("says the price in both languages", () => {
    const price = modelPrice(claude("claude-fable-5-2"))!;
    expect(price).toEqual({ input: 8, output: 40 });
    expect(priceTip(price, makeTr("pl"), "pl")).toBe("Droższy model. Cena za 1 mln tokenów: wejście 8 USD, wyjście 40 USD.");
    expect(priceTip({ input: 7.5, output: 40 }, makeTr("en"), "en")).toBe("A pricier model. Price per 1M tokens: input 7.5 USD, output 40 USD.");
    expect(priceTip({ input: null, output: 40 }, makeTr("pl"), "pl")).toBe("Droższy model. Cena za 1 mln tokenów: wyjście 40 USD.");
    expect(makeTr("en")("droższy")).toBe("pricier");
  });
});

it("a model has a readable name, and a version only when it was said", () => {
  const names = { "claude-fable-5-2": "Fable 5.2", "claude-opus-5-6[1m]": "Opus 5.6", "claude-opus-4-5-20251101": "Opus 4.5", "claude-sonnet-6": "Sonnet 6", "claude-3-5-haiku-20241022": "Haiku 3.5", fable: "Fable", "anthropic/claude-opus-5-6": "Opus 5.6", "my-own:7b": "my-own:7b" };
  expect(Object.keys(names).map(modelTitle)).toEqual(Object.values(names));
});

describe("the model of a session", () => {
  const thread = (meta: object, currentModel: string | null = null) => ({ meta: { modelIdx: 0, ...meta }, chat: { ...emptyChat(), currentModel } }) as unknown as Thread;
  const model = (id: string, name = id) => ({ agent: "claude", id, name, efforts: [], effort: null });
  const id = (t: Thread) => pricedModel(t)?.id;

  it("is the chosen one, and the one that works where the choice has no price", () => {
    expect(id(thread({ selectedModel: model("fable") }, "claude-opus-5-6"))).toBe("fable");
    expect(id(thread({ selectedModel: model("default", "Default") }, "claude-fable-5-2"))).toBe("claude-fable-5-2");
    expect(id(thread({ mirror: true, mirrorModel: "claude-fable-5-2" }))).toBe("claude-fable-5-2");
    expect(id(thread({ mirror: true }))).toBeUndefined();
    expect(id(thread({ autoModel: true, selectedModel: model("fable") }))).toBeUndefined();
    expect(id(thread({ autoModel: true, autoDecision: { reason: "" }, selectedModel: model("fable") }, "claude-opus-5-6"))).toBe("claude-opus-5-6");
  });
});
