import { describe, expect, it } from "vitest";
import { statusSegments, validateRoutingRules } from "./routing";
import { draftFromSpec, specFromDraft } from "../routes/automationsModel";
import { AGENTS as WORKFLOW_AGENTS, fromTemplate, patchNode, TEMPLATES } from "../routes/workflowModel";

describe("Auto and the real status bar", () => {
  it("keeps manual models, Auto, and token budgets when editing a bot", () => {
    const d = draftFromSpec("/project");
    const s = specFromDraft({ ...d, agent: "auto", model: "sonnet", effort: "high", tokenBudget: "1000" });
    expect(s).toMatchObject({ agent: "auto", model: "sonnet", effort: "high", tokenBudget: 1000 });
    expect(draftFromSpec("/project", s)).toMatchObject({ model: "sonnet", effort: "high", tokenBudget: "1000" });
  });
  it("does not invent empty status readings or treat an available update as downloaded", () => {
    expect(statusSegments({ usage: [], active: 0, coffee: "off", ports: [], servers: 0, containers: 0, downloaded: null })).toEqual([]);
    const segs = statusSegments({
      usage: [
        { agent: "claude", windows: [{ label: "5h", usedPercent: 30, resetsAt: 0 }, { label: "7d", usedPercent: 45, resetsAt: 0 }] },
        { agent: "claude", windows: [{ label: "5h", usedPercent: 82, resetsAt: 1735000000 }] },
        { agent: "agy", windows: [{ label: "5h", usedPercent: 70, resetsAt: 999 }] },
      ],
      active: 2, coffee: "awake", ports: [3000], servers: 1, containers: 3, downloaded: "2.1.0",
    });
    expect(segs.map(s => s.id)).toEqual(["usage-claude", "usage-agy", "coffee", "active", "ports", "servers", "docker", "update"]);
    expect(segs[0]).toMatchObject({ agent: "claude", maxPercent: 82, text: "5h 82%" });
    expect(segs[0].title).toContain("claude #1");
    expect(segs[0].title).toContain("claude #2");
  });
  it("labels every reported window for every agent and never invents a missing window", () => {
    const segs = statusSegments({
      usage: [
        { agent: "claude", windows: [{ label: "5h", usedPercent: 4, resetsAt: 0 }, { label: "7d", usedPercent: 45, resetsAt: 0 }] },
        { agent: "codex", windows: [{ label: "7d", usedPercent: 2, resetsAt: 0 }, { label: "5h", usedPercent: 12, resetsAt: 0 }] },
        { agent: "agy", windows: [{ label: "5h", usedPercent: 9, resetsAt: 0 }, { label: "7d", usedPercent: 60, resetsAt: 0 }] },
      ],
      active: 0, coffee: "off", ports: [], servers: 0, containers: 0, downloaded: null,
    });
    expect(segs.map(s => [s.agent, s.text, s.maxPercent])).toEqual([
      ["claude", "5h 4% · 7d 45%", 45],
      ["codex", "5h 12% · 7d 2%", 12],
      ["agy", "5h 9% · 7d 60%", 60],
    ]);

    const single = statusSegments({
      usage: [
        { agent: "codex", windows: [{ label: "7d", usedPercent: 100, resetsAt: 0 }] },
      ],
      active: 0, coffee: "off", ports: [], servers: 0, containers: 0, downloaded: null,
    });
    expect(single[0]).toMatchObject({ agent: "codex", text: "7d 100%", maxPercent: 100 });
  });
  it("names the Antigravity quota shown on the bar and lists both groups with their own numbers", () => {
    const [agy] = statusSegments({
      usage: [{ agent: "agy", windows: [
        { label: "5h", group: "Gemini", usedPercent: 6, resetsAt: 0 },
        { label: "7d", group: "Gemini", usedPercent: 29, resetsAt: 0 },
        { label: "5h", group: "Claude and GPT", usedPercent: 100, resetsAt: 0 },
        { label: "7d", group: "Claude and GPT", usedPercent: 62, resetsAt: 0 },
      ] }],
      active: 0, coffee: "off", ports: [], servers: 0, containers: 0, downloaded: null,
    });
    expect(agy).toMatchObject({ text: "Gemini 5h 6% · 7d 29%", maxPercent: 29 });
    expect(agy.title).toContain("Gemini 5h 6%");
    expect(agy.title).toContain("Claude and GPT 5h 100%");
  });
  it("rejects malformed or option-like routing rules", () => {
    expect(() => validateRoutingRules(JSON.stringify([{ agent: "claude", model: "--bad" }]))).toThrow();
    expect(validateRoutingRules(JSON.stringify([{ agent: "claude", model: "sonnet", effort: "high" }]))[0].model).toBe("sonnet");
  });
  it("retains workflow model, effort and both budgets without changing approval or permissions", () => {
    const wf = { ...fromTemplate(TEMPLATES[0], "/project", "project"), tokenBudget: 50_000 };
    const previous = wf.nodes[0];
    const next = patchNode(wf, previous.id, { agent: "auto", model: "", effort: "", tokenBudget: 20_000 });
    expect(next.tokenBudget).toBe(50_000);
    expect(next.nodes[0]).toMatchObject({ agent: "auto", tokenBudget: 20_000, mode: previous.mode, requireApproval: previous.requireApproval });
    expect(WORKFLOW_AGENTS.map(a => a.id)).toContain("auto");
  });
  it("does not drop an explicitly chosen account while editing a bot", () => {
    const spec = specFromDraft({ ...draftFromSpec("/project"), accountId: "claude-studio" });
    expect(specFromDraft(draftFromSpec("/project", spec)).accountId).toBe("claude-studio");
    expect(specFromDraft({ ...draftFromSpec("/project", spec), agent: "auto" }).accountId).toBe("");
  });
});
