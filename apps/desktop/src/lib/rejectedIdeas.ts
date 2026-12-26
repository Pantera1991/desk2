import type { RejectedIdea, RejectedSource } from "@desk2/protocol";
import { api } from "./api";
import { isTauriRuntime } from "./runtime";

const STORAGE_KEY = "desk.rejectedIdeas.v1";
const MAX_ITEMS = 200;
const listeners = new Set<() => void>();
let memoryFallback: RejectedIdea[] = [];

function normKey(projectPath: string | null | undefined): string {
  return (projectPath ?? "").trim().replace(/[\\/]+$/, "");
}

function hasStorage(): boolean {
  return typeof window !== "undefined" && Boolean(window.localStorage);
}

function readAll(): RejectedIdea[] {
  try {
    if (!hasStorage()) return memoryFallback;
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as RejectedIdea[]) : [];
  } catch {
    return memoryFallback;
  }
}

function writeAll(items: RejectedIdea[]): void {
  const clipped = items.slice(0, MAX_ITEMS);
  memoryFallback = clipped;
  try {
    if (hasStorage()) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(clipped));
    }
  } catch {
    /* quota or private mode */
  }
  listeners.forEach((fn) => fn());
}

export function subscribeRejectedIdeas(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Syncs the local mirror from Desk's persistent Rust store (`rejected-ideas.json`). */
export async function syncRejectedIdeas(): Promise<RejectedIdea[]> {
  if (!isTauriRuntime()) return readAll();
  try {
    const items = await api.rejectedList(null, null);
    writeAll(items);
    return items;
  } catch {
    return readAll();
  }
}

let watching = false;
/** Starts listening to backend `rejected://changed` events once per window. */
export function ensureRejectedSync(): void {
  if (watching || !isTauriRuntime()) return;
  watching = true;
  void syncRejectedIdeas();
  void api.onRejectedChanged(() => {
    void syncRejectedIdeas();
  });
}

/** Lists rejected ideas matching `projectPath` and/or `chatId`, newest first. */
export function getRejectedIdeas(
  projectPath: string | null | undefined,
  chatId?: string | null,
): RejectedIdea[] {
  const proj = normKey(projectPath);
  const chat = chatId?.trim() || "";
  return readAll()
    .filter((item) => {
      const ip = normKey(item.project);
      if (proj && chat) return ip === proj || item.chat === chat;
      if (proj) return ip === proj;
      if (chat) return item.chat === chat;
      return true;
    })
    .sort((a, b) => b.createdAtMs - a.createdAtMs);
}

/** Records a rejected idea (persisted to Desk backend when in Tauri, mirrored in localStorage). */
export function addRejectedIdea(
  projectPath: string | null | undefined,
  source: RejectedSource,
  subject: string,
  text: string,
  chatId?: string | null,
): RejectedIdea | null {
  const project = normKey(projectPath);
  const cleanText = text.trim().replace(/\s+/g, " ").slice(0, 500);
  const cleanSubject = subject.trim().replace(/\s+/g, " ").slice(0, 120);
  if (!cleanText) return null;

  const all = readAll();
  const dup = all.some(
    (i) =>
      normKey(i.project) === project &&
      i.source === source &&
      i.subject.toLowerCase() === cleanSubject.toLowerCase() &&
      i.text.toLowerCase() === cleanText.toLowerCase(),
  );
  if (dup) return null;

  const item: RejectedIdea = {
    id: `rej-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    project,
    ...(chatId ? { chat: chatId } : {}),
    source,
    subject: cleanSubject,
    text: cleanText,
    createdAtMs: Date.now(),
  };
  writeAll([item, ...all]);

  if (isTauriRuntime()) {
    void api
      .rejectedAdd(project, source, cleanSubject, cleanText, chatId ?? null)
      .then((saved) => {
        if (saved) void syncRejectedIdeas();
      })
      .catch(() => {});
  }
  return item;
}

/** Removes a rejected idea by id (both in backend store and local mirror). */
export function removeRejectedIdea(id: string): void {
  const next = readAll().filter((i) => i.id !== id);
  writeAll(next);
  if (isTauriRuntime()) {
    void api.rejectedRemove(id).catch(() => {});
  }
}

export function clearRejectedIdeasCache(): void {
  writeAll([]);
}

/** Detects explicit owner rejection instructions in chat messages. */
export function parseExplicitRejection(message: string): string | null {
  const m = message
    .trim()
    .match(/^(?:odrzu[ćc]|nie\s+chc[ęe]|nie\s+r[óo]b|reject(?:ed)?)\s*[:,\-–]\s*(.+)$/i);
  if (!m) return null;
  const note = m[1].trim();
  return note.length >= 4 ? note.slice(0, 500) : null;
}

/** Formats active rejected ideas for `<desk-note>` injection and returns both text and a digest. */
export function formatRejectedPrompt(
  projectPath: string | null | undefined,
  chatId?: string | null,
): { text: string; digest: string } | null {
  const items = getRejectedIdeas(projectPath, chatId).slice(0, 30);
  if (items.length === 0) return null;
  const lines = items.map((i) => {
    const kind = i.source === "mockup" ? "Makieta" : "Zadanie";
    return i.subject ? `- [${kind}: ${i.subject}] ${i.text}` : `- [${kind}] ${i.text}`;
  });
  const text = `[Odrzucone pomysły — właściciel się na to nie zgodził; nie proponuj ponownie ani nie wdrażaj]\n${lines.join("\n")}`;
  const digest = items.map((i) => `${i.id}:${i.text}`).join("|");
  return { text, digest };
}
