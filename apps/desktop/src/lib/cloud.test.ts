import { describe, expect, it } from "vitest";
import { stillActive } from "./cloud";

describe("the selected session", () => {
  const here = [{ slug: "shop-claude-1" }, { slug: "shop-codex-1" }];

  it("moves to the neighbour of the closed one, in its own folder first", () => {
    const list = [["a", "/p"], ["b", "/q"], ["c", "/q"], ["d", "/p"], ["e", "/q"]].map(([slug, path]) => ({ slug, path }));
    const without = (...gone: string[]) => list.filter((s) => !gone.includes(s.slug));
    const after = (slug: string, gone: string[] = [slug]) => stillActive(null, without(...gone), [], { slug, list });
    expect(after("c")).toBe("e");
    expect(after("e")).toBe("c");
    expect(after("d")).toBe("a");
    expect(after("c", ["b", "c", "e"])).toBe("d");
  });

  it("moves to the first one when it closed", () => {
    expect(stillActive("shop-codex-1", here)).toBe("shop-codex-1");
    expect(stillActive("gone", here)).toBe("shop-claude-1");
    expect(stillActive(null, here)).toBe("shop-claude-1");
    expect(stillActive("gone", [])).toBeNull();
  });

  it("stays on one in the cloud, which is never among the sessions of this computer", () => {
    expect(stillActive("cloud:cloud-1", here)).toBe("cloud:cloud-1");
    expect(stillActive("cloud:cloud-1", [])).toBe("cloud:cloud-1");
  });

  it("stays on a visible sleeping session without bouncing back to the first awake one", () => {
    const slept = [{ slug: "shop-claude-slept" }];
    expect(stillActive("shop-claude-slept", here, slept)).toBe("shop-claude-slept");
    expect(stillActive("shop-claude-slept", here, [])).toBe("shop-claude-1");
    expect(stillActive("gone", here, slept)).toBe("shop-claude-1");
  });
});
