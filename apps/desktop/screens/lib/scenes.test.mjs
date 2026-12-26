import { describe, expect, it } from "vitest";
import { SCREEN_ROUTE } from "@/lib/nav";
import { SCENES } from "../scenes/index.mjs";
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
