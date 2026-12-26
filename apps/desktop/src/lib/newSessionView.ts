import type { TileView } from "./tileChat";

/** A chat with the agent, the agent's own CLI, or a plain shell. */
export type NewSessionView = TileView | "shell";

const KEY = "desk-new-session-view";

/** What "+" of a project opens without asking; null: it asks. */
export function readNewSessionView(): NewSessionView | null {
  try {
    const saved = localStorage.getItem(KEY);
    return saved === "chat" || saved === "term" || saved === "shell" ? saved : null;
  } catch {
    return null;
  }
}

export function storeNewSessionView(view: NewSessionView | null): void {
  try {
    if (view) localStorage.setItem(KEY, view);
    else localStorage.removeItem(KEY);
  } catch { /* "+" just asks again */ }
}
