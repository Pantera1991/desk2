import type { ThreadMeta } from "./chatStore";
import { threadModel } from "./tileChat";

/** Agents that get Desk's workflow tools in a chat (`REGISTERED_AGENTS` in mcp.rs). */
const SWARM_AGENTS: readonly string[] = ["claude", "codex", "gemini"];

/**
 * The agent of this conversation can put a swarm together: it has Desk's tools and a project to work in.
 * Auto that has not chosen yet counts too; the note tells an agent without the tools to say so.
 */
export function canAskSwarm(meta: ThreadMeta, now = Date.now()): boolean {
  if (meta.mirror || !meta.projectPath || meta.perm === "read") return false;
  if (meta.apiFallback && now < meta.apiFallback.until) return false;
  return (!!meta.autoModel && !meta.autoDecision) || SWARM_AGENTS.includes(threadModel(meta).agent);
}

/** What the agent hears beside a message sent with the button "Rój". The owner does not see it. */
export const SWARM_NOTE = [
  "[Desk: właściciel wysłał tę wiadomość z włączonym przyciskiem „Rój”. Zadanie z niej ma zrobić rój Deska, czyli kilka sesji pracujących naraz, a nie Ty sam.",
  "- Przeczytaj narzędzie `workflow_guide` serwera MCP „desk”, ułóż rój (praca naraz przez `forEach` albo `leader`, a każdą część sprawdza inna sesja) i wyślij go przez `workflow_draft`. Możesz najpierw przejrzeć projekt, żeby dobrze podzielić pracę.",
  "- Nie rób tej pracy sam. Nie używaj do niej własnych pomocników, zespołów, skilli o równoległych agentach ani worktree i nie otwieraj podsesji: właściciel nie widziałby ich jako roju.",
  "- Po wysłaniu karty napisz jednym zdaniem, że plan czeka na „Uruchom”, i zakończ odpowiedź.",
  "- Gdy nie masz tych narzędzi albo Desk nie przyjmuje planu z powodu, którego nie usuniesz, napisz właścicielowi wprost dlaczego i nie rób pracy w zamian.",
  "To dotyczy tylko tej wiadomości i jest ważniejsze niż inne zasady zlecania pracy.]",
].join("\n");
