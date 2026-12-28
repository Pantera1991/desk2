import { invoke } from "@tauri-apps/api/core";
import type { ClaudeImportSummary } from "@desk2/protocol";
import { isTauriRuntime } from "./runtime";

export interface AgentPlugin {
  id: string;
  name: string;
  agent: string;
  path: string;
  enabled: boolean;
  version: string;
}
export interface SkillsHubData {
  summary: ClaudeImportSummary;
  plugins: AgentPlugin[];
}
export interface AddMcpInput {
  name: string;
  command: string;
  envNames: string[];
  agent: string;
}
export interface McpProbeResult {
  latencyMs: number;
  tools: number;
}

/** A design skill that comes with Desk. */
export interface DesignSkill {
  name: string;
  enabled: boolean;
  /** Agents that have it from Desk now. */
  agents: string[];
  /** Agents where the person has a skill of their own under this name; Desk leaves it alone. */
  taken: string[];
}
export interface DesignSkills {
  enabled: boolean;
  author: string;
  source: string;
  commit: string;
  /** A development build only remembers the choice. */
  active: boolean;
  skills: DesignSkill[];
}

/** The web preview has no agents: it shows the set as a new Desk has it. */
const PREVIEW: DesignSkills = {
  enabled: true, author: "Emil Kowalski", source: "https://github.com/emilkowalski/skills", commit: "3ee2f065beba5b627beba0217d79d17b9c2a8423", active: true,
  skills: ["emil-design-eng", "improve-animations", "apple-design", "choreograph", "gestures", "animation-vocabulary", "break-ui", "fix-layout-shift", "mobile-native", "animate-expo"]
    .map((name) => ({ name, enabled: true, agents: ["claude", "codex"], taken: [] })),
};

function nativeOnly() {
  if (!isTauriRuntime()) throw new Error("Ta akcja wymaga aplikacji Desk.");
}

/** These mutating calls run only after an explicit action in the hub. */
export const skillsDataApi = {
  load: (extraProjects: string[]) => {
    nativeOnly();
    return invoke<SkillsHubData>("skills_hub_load", { extraProjects });
  },
  toggle: (kind: "skill" | "mcp", id: string, agent: string, enabled: boolean, extraProjects: string[]) => {
    nativeOnly();
    return invoke<void>("skills_hub_toggle", { kind, id, agent, enabled, extraProjects });
  },
  add: (input: AddMcpInput, extraProjects: string[]) => {
    nativeOnly();
    return invoke<void>("skills_hub_add", { input, extraProjects });
  },
  test: (id: string, extraProjects: string[]) => {
    nativeOnly();
    return invoke<McpProbeResult>("skills_hub_test", { id, extraProjects });
  },
  design: async (): Promise<DesignSkills> => (isTauriRuntime() ? invoke<DesignSkills>("design_skills") : PREVIEW),
  /** `skill` null: the whole set. */
  setDesign: async (skill: string | null, enabled: boolean): Promise<DesignSkills> => {
    nativeOnly();
    return invoke<DesignSkills>("design_skills_set", { skill, enabled });
  },
};
