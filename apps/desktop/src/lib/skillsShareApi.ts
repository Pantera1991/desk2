import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "./runtime";

/** A skill, and who has it. `src-tauri/src/accounts/skills_hub/share.rs`. */
export interface SharedSkill {
  id: string;
  name: string;
  about: string;
  path: string;
  scripts: boolean;
  kind: "claude" | "shared" | "builtin" | "grok" | "project";
  project: string | null;
  claude: boolean;
  on: string[];
  /** Agents whose switch cannot be moved here. */
  locked: string[];
  /** The whole text of a skill that comes with Desk. */
  content: string | null;
}
/** A connection (MCP server), and who has it. No key ever comes here, only that there is one. */
export interface SharedLink {
  id: string;
  name: string;
  kind: "claude" | "desk" | "left" | "grok" | "project";
  project: string | null;
  /** It runs a program on this computer; without it, it connects to a site. */
  program: boolean;
  place: string;
  key: boolean;
  claude: boolean;
  on: string[];
  conflicts: { agent: string; theirs: string; key: boolean }[];
  cannot: { agent: string; why: string }[];
  onlyClaude: boolean;
}
export interface SharedOverview {
  agents: string[];
  missing: string[];
  skills: SharedSkill[];
  links: SharedLink[];
  /** Agents whose settings cannot be read. Their switches are locked, the others work. */
  damaged: { agent: string; why: string; file: string }[];
  connectors: string[];
  plugins: string[];
  /** The last change of the person, which „Undo” takes back: its number, and what it was about. */
  undo: { id: number; names: string[] } | null;
  keep: boolean;
  /** Connections that came to Claude after the others got the same. */
  waiting: string[];
}
export interface LinkChoice {
  id: string;
  /** What the person saw when they agreed. */
  place: string;
  key: boolean;
  /** Agents where the settings of Claude take the place of their own. */
  replace: string[];
}
export interface GivenRow {
  agent: string;
  skills: number;
  links: number;
  error: string | null;
  file: string | null;
}

export interface GivenResult {
  rows: GivenRow[];
  /** The number of this change; null when nothing was saved. */
  undo: number | null;
}

/** Made-up data for the browser and for the pictures of screens. */
const inLanguage = (skill: SharedSkill): SharedSkill => ({ ...skill, about: skill.about.split("|")[document.documentElement.lang === "en" ? 1 : 0] });
const demoSkill = (name: string, about: string, on: string[], scripts = false): SharedSkill =>
  ({ id: `skill::${name}`, name, about, path: `~/.claude/skills/${name}/SKILL.md`, scripts, kind: "claude", project: null, claude: true, on, locked: [], content: null });
const demoLink = (name: string, place: string, more: Partial<SharedLink>): SharedLink =>
  ({ id: `${name}::global`, name, kind: "claude", project: null, program: false, place, key: false, claude: true, on: [], conflicts: [], cannot: [], onlyClaude: false, ...more });
let demo: SharedOverview = {
  agents: ["codex", "agy", "opencode", "mistral-vibe"],
  missing: [],
  skills: [
    demoSkill("crm-db-rules", "Reguły bazy danych i migracji Acme CRM|Rules of the database and migrations of Acme CRM", ["codex", "opencode"]),
    demoSkill("faktury-pdf", "Odczytuje kwoty i terminy z faktur|Reads amounts and dates from invoices", ["opencode"], true),
    demoSkill("przeglad-kodu", "Sprawdza zmiany przed wysłaniem|Checks changes before they are sent", ["codex", "opencode"]),
    demoSkill("notatki-ze-spotkan", "Robi z nagrania listę ustaleń|Turns a recording into a list of decisions", ["opencode"]),
    demoSkill("testy-strony", "Przechodzi stronę jak klient|Walks through a page like a customer", ["opencode"], true),
    { ...demoSkill("desk-mockups", "Kolejność pracy nad makietą i źródła układu|The order of work on a mockup, and sources of layout", ["codex", "agy", "opencode", "mistral-vibe"]), id: "desk-builtin::desk-mockups", kind: "builtin", content: "# Mockups of screens" },
  ],
  links: [
    demoLink("company-crm", "crm.example.com", { key: true }),
    demoLink("baza-zamowien", "npx baza-zamowien", { key: true, program: true }),
    demoLink("dokumentacja", "docs.example.com", { on: ["codex"] }),
    demoLink("podglad-stron", "npx podglad-stron", { program: true }),
  ],
  damaged: [],
  connectors: ["Gmail", "Google Drive"],
  plugins: ["biuro"],
  undo: null,
  keep: true,
  waiting: [],
};
const before: SharedOverview[] = [];
const change = <T extends { id: string; on: string[] }>(rows: T[], id: string, agents: string[], on: boolean): T[] =>
  rows.map((row) => (row.id !== id ? row : { ...row, on: demo.agents.filter((a) => (agents.includes(a) ? on : row.on.includes(a))) }));

/** Part of `api`, so that the scenes of `pnpm screens` can answer in its place. */
export const skillsShareApi = {
  skillsShareLoad: async (extraProjects: string[]): Promise<SharedOverview> =>
    isTauriRuntime() ? invoke("skills_share_load", { extraProjects }) : { ...structuredClone(demo), skills: demo.skills.map(inLanguage) },
  skillsShareGive: async (agents: string[], links: LinkChoice[]): Promise<GivenResult> => {
    if (isTauriRuntime()) return invoke("skills_share_give", { agents, links });
    before.push(demo);
    const was = demo;
    demo = structuredClone(demo);
    for (const skill of demo.skills) if (skill.kind === "claude") demo.skills = change(demo.skills, skill.id, agents, true);
    for (const link of links) demo.links = change(demo.links, link.id, agents, true);
    demo.undo = { id: before.length, names: [...links.map((l) => l.id.split("::")[0])] };
    const more = (now: { on: string[] }[], old: { on: string[] }[], agent: string) => now.filter((row, i) => row.on.includes(agent) && !old[i].on.includes(agent)).length;
    return { rows: agents.map((agent) => ({ agent, skills: more(demo.skills, was.skills, agent), links: more(demo.links, was.links, agent), error: null, file: null })), undo: before.length };
  },
  skillsShareUndo: async (id: number): Promise<void> => {
    if (isTauriRuntime()) return invoke("skills_share_undo", { id });
    demo = before.pop() ?? demo;
  },
  skillsShareSkill: async (id: string, agents: string[], enabled: boolean, extraProjects: string[]): Promise<void> => {
    if (isTauriRuntime()) return invoke("skills_share_skill", { id, agents, enabled, extraProjects });
    before.push(demo);
    demo = { ...demo, skills: change(demo.skills, id, agents, enabled), undo: { id: before.length, names: [id.split("::")[1]] } };
  },
  skillsShareLink: async (link: LinkChoice, agents: string[], enabled: boolean, extraProjects: string[]): Promise<void> => {
    if (isTauriRuntime()) return invoke("skills_share_link", { link, agents, enabled, extraProjects });
    before.push(demo);
    demo = { ...demo, undo: { id: before.length, names: [link.id.split("::")[0]] }, links: change(demo.links, link.id, agents, enabled), waiting: demo.waiting.filter((id) => id !== link.id) };
  },
  skillsShareOnlyClaude: async (id: string): Promise<void> => {
    if (isTauriRuntime()) return invoke("skills_share_only_claude", { id });
    demo = { ...demo, waiting: demo.waiting.filter((x) => x !== id), links: demo.links.map((row) => (row.id === id ? { ...row, onlyClaude: true } : row)) };
  },
  skillsShareKeep: async (keep: boolean): Promise<void> => {
    if (isTauriRuntime()) return invoke("skills_share_keep", { keep });
    demo = { ...demo, keep };
  },
  /** Asks the server for its list of tools, and calls none of them. */
  skillsShareTest: async (id: string, extraProjects: string[]): Promise<{ latencyMs: number; tools: number }> =>
    isTauriRuntime() ? invoke("skills_hub_test", { id, extraProjects }) : { latencyMs: 24, tools: 7 },
};
