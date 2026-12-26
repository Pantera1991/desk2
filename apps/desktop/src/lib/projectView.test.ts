import { describe, expect, it } from "vitest";
import type { Project, SessionInfo, SessionState } from "@desk2/protocol";
import { hexColor, PROJECT_COLOR_ORDER, PROJECT_COLORS, projectColor, projectStatus } from "./projectView";

const sess = (slug: string, path: string): SessionInfo => ({ slug, path, agent: "claude", instance: 1 });
const st = (slug: string, state: SessionState["state"]): SessionState => ({
  slug, state, event: "", ts: 0, message: null, sessionId: null,
});

describe("projectStatus", () => {
  it("is none without sessions", () => {
    expect(projectStatus("/a", [], [])).toBe("none");
  });
  it("prefers waiting over working over idle", () => {
    const sessions = [sess("s1", "/a"), sess("s2", "/a")];
    expect(projectStatus("/a", sessions, [st("s1", "working"), st("s2", "waiting")])).toBe("waiting");
    expect(projectStatus("/a", sessions, [st("s1", "working"), st("s2", "idle")])).toBe("working");
    expect(projectStatus("/a", sessions, [])).toBe("idle");
  });
  it("works in the background when a session at rest still has something on", () => {
    const sessions = [sess("s1", "/a"), sess("s2", "/a")];
    const left = { ...st("s1", "idle"), background: [{ id: "b1", name: "Build" }] };
    expect(projectStatus("/a", sessions, [left])).toBe("background");
    expect(projectStatus("/a", sessions, [], new Set(["s2"]))).toBe("background");
    expect(projectStatus("/a", sessions, [left, st("s2", "working")])).toBe("working");
    expect(projectStatus("/b", sessions, [], new Set(["s2"]))).toBe("none");
  });
  it("ignores other projects", () => {
    expect(projectStatus("/b", [sess("s1", "/a")], [st("s1", "waiting")])).toBe("none");
  });
});

describe("a color of one's own", () => {
  it("goes before the one of the list, and a broken one is left out", () => {
    const crm = { path: "/crm", name: "crm" } as Parameters<typeof projectColor>[0];
    expect(projectColor(crm, { "/crm": 12 }, { "/crm": "#12AB34" })).toBe("#12AB34");
    expect(projectColor(crm, { "/crm": 12 }, { "/crm": "red;background:url(x)" })).toBe(PROJECT_COLORS[12]);
  });

  it("is read with or without #, short or long", () => {
    expect(hexColor("#12ab34")).toBe("#12AB34");
    expect(hexColor(" 12ab34 ")).toBe("#12AB34");
    expect(hexColor("#fa0")).toBe("#FFAA00");
    for (const bad of ["", "#12ab3", "czerwony", "#12ab3g", "#12ab3456"]) expect(hexColor(bad)).toBeNull();
  });
});

describe("project colors", () => {
  it("shows every color once in the picker", () => {
    expect([...PROJECT_COLOR_ORDER].sort((a, b) => a - b)).toEqual(PROJECT_COLORS.map((_, i) => i));
    expect(new Set(PROJECT_COLORS).size).toBe(PROJECT_COLORS.length);
  });
  it("keeps automatic colors within the first six and uses a picked one", () => {
    const project = (name: string) => ({ name, path: `/${name}` }) as Project;
    for (const name of ["desk2", "elite-frontend", "shopmm-frontend", "crm", "a", "b", "c"]) {
      expect(PROJECT_COLORS.slice(0, 6)).toContain(projectColor(project(name), {}));
    }
    expect(projectColor(project("crm"), { "/crm": 12 })).toBe(PROJECT_COLORS[12]);
  });
});
