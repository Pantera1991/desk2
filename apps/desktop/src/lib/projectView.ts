import type { Project, SessionInfo, SessionState } from "@desk2/protocol";

export type ProjectStatus = "working" | "waiting" | "background" | "idle" | "none";

// Project dot colours of the mockup (Artboard-k8x5 PROJECTS).
/** The layout stores an index into this list: add new colors at the end and never reorder it. */
export const PROJECT_COLORS = [
  "#F59E0B", "#34D399", "#38BDF8", "#A78BFA", "#FB7185", "#94A3B8",
  "#EF4444", "#F97316", "#FACC15", "#A3E635", "#22C55E", "#14B8A6", "#3B82F6", "#6366F1", "#D946EF", "#B08968",
];

/** The same colors by hue, as the picker shows them. */
export const PROJECT_COLOR_ORDER = [6, 7, 0, 8, 9, 10, 1, 11, 2, 12, 13, 3, 14, 4, 15, 5];

/** A project without a picked color gets one of the first six, so a longer palette recolors nobody. */
const AUTO_COLORS = 6;

/** "#12ab34", "12ab34" or "#fa0" as "#RRGGBB"; null for anything else. */
export function hexColor(text: string): string | null {
  const hex = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(text.trim())?.[1];
  if (!hex) return null;
  return `#${hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex}`.toUpperCase();
}

/** `own`: colors that are not on the list, by project path. They go before the ones that are. */
export function projectColor(project: Pick<Project, "path" | "name">, colors: Record<string, number>, own?: Record<string, string>): string {
  const picked = hexColor(own?.[project.path] ?? "");
  if (picked) return picked;
  const idx = colors[project.path];
  if (typeof idx === "number") return PROJECT_COLORS[idx % PROJECT_COLORS.length];
  let h = 0;
  for (const ch of project.name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PROJECT_COLORS[h % AUTO_COLORS];
}

/** The most urgent state among the project's live sessions: waiting > working > idle; none if no session. */
/** `works`: the sessions whose chat has something in the background. */
export function projectStatus(path: string, sessions: SessionInfo[], states: SessionState[], works?: ReadonlySet<string>): ProjectStatus {
  const mine = sessions.filter((s) => s.path === path);
  if (mine.length === 0) return "none";
  const kinds = mine.map((s) => states.find((st) => st.slug === s.slug)?.state ?? "idle");
  if (kinds.includes("waiting")) return "waiting";
  if (kinds.includes("working")) return "working";
  if (mine.some((s) => works?.has(s.slug) || states.find((st) => st.slug === s.slug)?.background?.length)) return "background";
  return "idle";
}

export const AGENT_NAMES: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  gemini: "Gemini",
  opencode: "opencode",
  aider: "aider",
  grok: "Grok 4 (API)",
  shell: "shell",
  cursor: "Cursor",
  agy: "Antigravity",
  "mistral-vibe": "Mistral Vibe",
};

export function agentName(id: string): string {
  return AGENT_NAMES[id] ?? id;
}
