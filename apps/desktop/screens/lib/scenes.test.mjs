import { describe, expect, it } from "vitest";
import { SCREEN_ROUTE } from "@/lib/nav";
import { SCENES } from "../scenes/index.mjs";
import { agree, compare, doubtful } from "./compare.mjs";
import { html, text } from "./report.mjs";
import { LANGS, SIZES, THEMES, allVariants, usualVariants } from "./shoot.mjs";

describe("the scenes", () => {
  it("show every screen of the application, also a new one", () => {
    const shown = new Set(SCENES.map((scene) => scene.screen));
    expect(Object.keys(SCREEN_ROUTE).filter((screen) => !shown.has(screen))).toEqual([]);
  });

  it("have names of their own", () => {
    const names = SCENES.map((scene) => scene.id);
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
  });

  it("have at least twenty paths with steps", () => {
    expect(SCENES.filter((scene) => scene.kind === "path").length).toBeGreaterThanOrEqual(20);
  });
});

describe("the usual six combinations", () => {
  const met = (a, b) => new Set(usualVariants().map((v) => `${v[a]} ${v[b]}`)).size;
  it("bring every pair of width, language and theme together", () => {
    const [sizes, langs, themes] = [Object.keys(SIZES).length, LANGS.length, Object.keys(THEMES).length];
    expect([met("size", "lang"), met("size", "theme"), met("lang", "theme")]).toEqual([sizes * langs, sizes * themes, langs * themes]);
    expect(allVariants()).toHaveLength(sizes * langs * themes);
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
    expect(html(found, side("a"), side("b"))).toContain("&lt;b&gt;title&lt;/b&gt;");
  });
});
