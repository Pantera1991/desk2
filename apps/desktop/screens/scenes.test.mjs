import { describe, expect, it } from "vitest";
import { SCREEN_ROUTE } from "@/lib/nav";
import { allVariants, mistakes } from "@desk2/front-shots";
import { DESK } from "./project.mjs";
import { SCENES } from "./scenes/index.mjs";

describe("the scenes", () => {
  it("show every screen of the application, also a new one", () => {
    const shown = new Set(SCENES.map((scene) => scene.screen));
    expect(Object.keys(SCREEN_ROUTE).filter((screen) => !shown.has(screen))).toEqual([]);
    expect([...shown].filter((screen) => !(screen in DESK.screens)), "without a name on the wall").toEqual([]);
  });

  it("are a description that the engine understands: only data, and names of their own", () => {
    expect(mistakes(DESK, SCENES)).toEqual([]);
  });

  it("have at least twenty paths with steps", () => {
    expect(SCENES.filter((scene) => scene.kind === "path").length).toBeGreaterThanOrEqual(20);
  });
});

describe("the usual six combinations", () => {
  it("bring every pair of width, language and theme together", () => {
    const met = (a, b) => new Set(DESK.usual.map((v) => v.split("-")).map((v) => `${v[a]} ${v[b]}`)).size;
    expect([met(0, 1), met(0, 2), met(1, 2)]).toEqual([6, 6, 4]);
    expect(allVariants(DESK)).toHaveLength(12);
  });
});
