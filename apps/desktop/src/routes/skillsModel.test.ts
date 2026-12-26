import { describe, expect, it } from "vitest";
import type { DiscoveredMcpServer, DiscoveredSkill } from "@desk2/protocol";
import { buildServerRows, buildSkillRows } from "./skillsModel";

const skill = (over: Partial<DiscoveredSkill>): DiscoveredSkill => ({
  id: "x", name: "crm-db-rules", description: "d", path: "~/.claude/skills/crm-db-rules/SKILL.md", source: "claude-global",
  projectPath: null, hasScripts: true, syncedAgents: ["claude", "codex", "grok"], injectMode: "auto-inject", ...over,
});

describe("skills model", () => {
  it("a skill of Desk can be switched for every agent and carries its text", () => {
    const [own, desk] = buildSkillRows([skill({}), skill({ source: "desk-builtin", content: "# Text", syncedAgents: ["claude", "agy", "mistral-vibe"] })]);
    expect(desk).toMatchObject({ builtin: true, content: "# Text", access: "001001" });
    expect(desk.writableAgents).toEqual(["claude", "codex", "gemini", "agy", "grok", "opencode", "mistral-vibe"]);
    expect(own.builtin).toBe(false);
    expect(own.writableAgents).not.toContain("mistral-vibe");
  });

  it("maps synced agents to the codex/gemini/agy/grok/opencode/vibe switches", () => {
    const [row] = buildSkillRows([skill({})]);
    expect(row.access).toBe("100100");
    expect(row.source).toBe("~/.claude/skills/crm-db-rules");
    expect(row.scripts).not.toBe("");
    expect(row.mode).toBe("Natywnie (SKILL.md)");
  });

  it("maps servers: claude is always on, http/sse show as HTTP, wireguard as route", () => {
    const server = { name: "crm", transport: "sse", syncedAgents: ["gemini"], enabled: true, useWireGuard: true } as DiscoveredMcpServer;
    const [row] = buildServerRows([server]);
    expect(row).toMatchObject({ access: "10100", transport: "HTTP", route: "WireGuard onetun", connected: true });
  });
});
