import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { chromeOptions } from "../src/browser.mjs";
import { agree, allVariants, compare, doubtful, html, mistakes, nameOf, text } from "../src/index.mjs";

/** A shop that the engine has never heard of. */
const PROJECT = {
  id: "shop", name: "Shop", entry: "/index.html", clock: { now: "2026-01-05T09:00:00Z", zone: "UTC", locale: "en-GB" },
  axes: [
    { id: "size", name: "Width", values: { normal: { name: "Laptop", window: [1280, 800] }, phone: { name: "Phone", window: [390, 844] } } },
    { id: "lang", name: "Language", values: { pl: { name: "Polish" } } },
    { id: "theme", name: "Theme", still: true, values: { dark: { name: "Dark", scheme: "dark" }, light: { name: "Light", scheme: "light" } } },
  ],
  home: "normal-pl-dark", usual: ["phone-pl-light", "normal-pl-dark"],
};
const scene = (more) => ({ id: "cart", kind: "screen", group: "screens", screen: "cart", states: [{ name: "empty" }], ...more });

describe("the engine", () => {
  it("knows nothing about any project", () => {
    const dir = path.resolve(import.meta.dirname, "../src");
    const files = fs.readdirSync(dir, { recursive: true }).filter((f) => /\.(mjs|js|css)$/.test(f));
    expect(files.length).toBeGreaterThan(8);
    expect(files.filter((f) => /desk|tauri|chatSeed|obsidian/i.test(fs.readFileSync(path.join(dir, f), "utf8")))).toEqual([]);
  });
});

describe("Chrome", () => {
  it("leaves no copy of itself on a Mac, and keeps what Playwright turns off", async () => {
    const { args, ignoreDefaultArgs } = await chromeOptions();
    const off = args.filter((a) => a.startsWith("--disable-features="));
    expect(off).toHaveLength(1);
    expect(ignoreDefaultArgs).toHaveLength(1);
    expect(off[0]).toBe(`${ignoreDefaultArgs[0]},MacAppCodeSignClone`);
    expect(ignoreDefaultArgs[0]).toContain("PaintHolding");
  });
});

describe("a description", () => {
  it("gives every variant, with the one of the steps last", () => {
    expect(allVariants(PROJECT)).toEqual(["normal-pl-light", "phone-pl-dark", "phone-pl-light", "normal-pl-dark"]);
    expect(nameOf("phone-pl-dark", PROJECT)).toBe("Phone, Polish, Dark");
  });
  it("is fine when it says all that is needed", () => {
    expect(mistakes(PROJECT, [scene({ states: [{ name: "full", steps: [{ act: "click", target: "Add" }, { act: "wait", value: 100 }] }] })])).toEqual([]);
  });
  it("is told what is wrong with it, before anything is opened", () => {
    expect(mistakes({ ...PROJECT, usual: ["huge-pl-dark"] }, [])).toEqual(['there is no variant "huge-pl-dark"', 'the last of the usual variants has to be "normal-pl-dark"']);
    expect(mistakes(PROJECT, [scene(), scene()])).toEqual(['two scenes are called "cart"']);
    expect(mistakes(PROJECT, [scene({ states: [{ name: "a", steps: [{ act: "press", target: "Add" }, { act: "click" }] }, { name: "a" }] })]))
      .toEqual(['cart / a: there is no step "press"', 'cart / a: "click" needs target', 'cart: two states are called "a"']);
    expect(mistakes(PROJECT, [scene({ setup: { answer: () => 1 } })])).toEqual(["the description holds something that is not data"]);
  });
});

describe("two lists of pictures", () => {
  const run = (states, problems = []) => ({ errors: [], problems, states: Object.fromEntries(states.map((name) => [name, { scene: name.split(" / ")[0], pictures: { a: name } }])) });
  const names = (found) => found.states.map((s) => `${s.change}: ${s.name}`);
  it("say what appeared and what is gone", async () => {
    expect(names(await compare(run(["docker / a", "docker / b"]), run(["docker / b", "docker / c"]), "/none"))).toEqual(["gone: docker / a", "new: docker / c"]);
  });
  it("say nothing about what a scene did not reach because it was cut short", async () => {
    const found = await compare(run(["docker / a", "skille / a"]), run([], [{ scene: "docker", text: "gave up" }]), "/none");
    expect(names(found)).toEqual(["gone: skille / a"]);
    expect(found.problems).toEqual([{ scene: "docker", text: "gave up", side: "po" }]);
  });
});

describe("a second look", () => {
  const run = (pictures, failed) => ({ errors: [], problems: [], states: { "docker / a": { scene: "docker", pictures, ...(failed && { failed }) } } });
  const pictures = (r) => r.states["docker / a"].pictures;
  it("takes back a difference that does not come again, and keeps the one that does", () => {
    const [a, b] = [run({ dark: "same", light: "old" }), run({ dark: "blurred", light: "new" })];
    agree(a, b, run({ dark: "same", light: "old" }), run({ dark: "same", light: "new" }));
    expect([pictures(a), pictures(b)]).toEqual([{ dark: "same", light: "old" }, { dark: "same", light: "new" }]);
  });
  it("does not keep a step as failed when it can be done", async () => {
    const [a, b] = [run({ dark: "same" }), run({}, "there is no button")];
    expect(doubtful(await compare(a, b, "/none"))).toEqual(["docker"]);
    agree(a, b, run({ dark: "same" }), run({ dark: "same" }));
    expect((await compare(a, b, "/none")).states).toEqual([]);
  });
  it("forgets that a scene was cut short when it is not the second time", async () => {
    const [a, b] = [run({ dark: "same" }), { errors: [], states: {}, problems: [{ scene: "docker", text: "gave up" }] }];
    expect(doubtful(await compare(a, b, "/none"))).toEqual(["docker"]);
    agree(a, b, run({ dark: "same" }), run({ dark: "same" }));
    expect(await compare(a, b, "/none")).toMatchObject({ states: [], problems: [] });
  });
});

describe("the report", () => {
  const side = (name) => ({ name, code: name, title: "<b>title</b>" });
  const pair = { before: "aa", after: "bb", w: 100, h: 100, pixels: 5, boxes: [{ x: 0, y: 0, w: 10, h: 10 }] };
  const seen = [{ variant: "normal-pl-dark", pair, news: pair.boxes }];
  const about = { scene: "docker", screen: "docker" };
  const found = {
    all: 9, errors: [], problems: [],
    states: [
      { ...about, name: "docker / główny", change: "changed", seen, best: seen[0], of: 6, number: 1, strip: "001.png" },
      { ...about, name: "docker / obrazy", change: "changed", seen, of: 6, like: "docker / główny" },
      { ...about, name: "docker / logi", change: "gone", pictures: { a: "cc" }, why: "there is no \"Logi\"" },
    ],
  };
  it("describes the same change once and names what can no longer be done", () => {
    const list = text(found, side("a"), side("b"), "/r");
    expect(list).toContain("Zmienione: 2 (różnych zmian: 1)");
    expect(list).toContain("to samo w 1 innych stanach");
    expect(list).toContain("docker / logi: there is no \"Logi\"");
  });
  it("shows names as text, not as part of the page", () => {
    expect(html(found, side("a"), side("b"), PROJECT)).toContain("&lt;b&gt;title&lt;/b&gt;");
  });
});
