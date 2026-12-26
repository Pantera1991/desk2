import type { ClosedRecord } from "./closedProjects";
import { TASK } from "./historyManagers";
import type { PastTile } from "./keptChats";
import { agentName } from "./projectView";

/** Names of sessions in what an agent wrote, and where a click on one leads. */

/**
 * The whole name of a session and nothing longer: not a part of a path, of a file name or of another word. Every slug
 * ends with 8 hex digits of its folder (`tmux::slug`).
 */
const SLUG = /(?<![\p{L}\p{N}_\-./\\])[a-z\d]+(?:-[a-z\d]+)*-[\da-f]{8}(?![\p{L}\p{N}_\-/\\]|\.[\p{L}\p{N}])/gu;

/** Quick to tell that a text has no slug. */
export const mayHaveSlug = (text: string) => /-[\da-f]{8}/.test(text);

export function splitSlugs(text: string): { slug: boolean; text: string }[] {
  const parts: { slug: boolean; text: string }[] = [];
  let at = 0;
  for (const { 0: slug, index } of mayHaveSlug(text) ? text.matchAll(SLUG) : []) {
    if (index > at) parts.push({ slug: false, text: text.slice(at, index) });
    parts.push({ slug: true, text: slug });
    at = index + slug.length;
  }
  if (at < text.length) parts.push({ slug: false, text: text.slice(at) });
  return parts;
}

interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: { className?: unknown };
  children?: HastNode[];
}
export const SLUG_TAG = "session-slug";

/** In a block of code and in a link nothing becomes a link; a formula is not text. */
const left = (node: HastNode) => node.tagName === "pre" || node.tagName === "a" || String(node.properties?.className ?? "").includes("katex");

function mark(node: HastNode) {
  if (!node.children || left(node)) return;
  node.children = node.children.flatMap((child) => {
    if (child.type !== "text") {
      mark(child);
      return [child];
    }
    const parts = splitSlugs(child.value ?? "");
    if (!parts.some((part) => part.slug)) return [child];
    return parts.map(({ slug, text }): HastNode => {
      const words = { type: "text", value: text };
      return slug ? { type: "element", tagName: SLUG_TAG, properties: {}, children: [words] } : words;
    });
  });
}

/** Sets every slug of an answer apart, known or not: what is a link is decided when it is drawn. */
export const rehypeSessionSlugs = () => (tree: unknown) => mark(tree as HastNode);

/** One session that had a slug: slugs are used again, so `since` tells whether a mention can mean it. */
export interface Holder {
  /** When its conversation began, Unix ms; 0: before Desk wrote it down. */
  since: number;
  title: string;
}
export type ClosedHolder = Holder & { conversation: string };

export type SessionTarget = { kind: "open"; title: string } | { kind: "closed"; title: string; conversation: string };

/** `at`: when the mention was written. A session that began later is another one. */
export function sessionTarget(at: number, open: Holder | null, closed: ClosedHolder[]): SessionTarget | null {
  if (open && open.since <= at) return { kind: "open", title: open.title };
  const meant = closed.filter((h) => h.since <= at).sort((a, b) => b.since - a.since)[0];
  return meant ? { kind: "closed", title: meant.title, conversation: meant.conversation } : null;
}

interface KeptChat {
  meta?: { title?: string; createdAt?: number };
  sessionId?: string | null;
  turns?: { at?: number }[];
}
function parsed(raw: string | null): KeptChat | null {
  try { return JSON.parse(raw ?? "null") as KeptChat | null; } catch { return null; }
}
const earliest = (...times: (number | undefined)[]) => {
  const known = times.filter((t): t is number => !!t);
  return known.length ? Math.min(...known) : undefined;
};

/** When the conversation of a kept chat began. One gone back to from the history is older than its tile. */
export function chatStart(raw: string | null): number | undefined {
  const chat = parsed(raw);
  return earliest(chat?.meta?.createdAt, chat?.turns?.[0]?.at);
}

/**
 * The closed sessions of this slug whose conversation Desk can name: what the person closed (`records`), the chats
 * forgotten when a later session took the slug (`past`), and the chat still kept of one that an agent closed (`kept`,
 * from `KeptChats.pack`; only for a slug that no session has).
 */
export function closedHolders(slug: string, records: ClosedRecord[], kept: string | null, past: PastTile[] = []): ClosedHolder[] {
  const holders: ClosedHolder[] = [];
  const byConversation = new Map<string, ClosedHolder>();
  const add = (conversation: string | null | undefined, title: string, since: number | undefined) => {
    if (!conversation) return;
    const clean = title.replace(TASK, "").trim();
    const existing = byConversation.get(conversation);
    if (existing) {
      if (!existing.title && clean) existing.title = clean;
      existing.since = earliest(existing.since, since) ?? 0;
      return;
    }
    const holder: ClosedHolder = { conversation, title: clean, since: since ?? 0 };
    byConversation.set(conversation, holder);
    holders.push(holder);
  };
  for (const record of records) {
    for (const s of record.sessions) {
      if (s.info.slug !== slug) continue;
      // "Claude Code #2" is no title.
      add(parsed(s.chat)?.sessionId ?? s.info.sessionId, s.title.startsWith(agentName(s.info.agent)) ? "" : s.title, earliest(s.info.born, chatStart(s.chat)));
    }
  }
  for (const p of past) if (p.slug === slug) add(p.conversation, p.title, p.since);
  const chat = parsed(kept);
  add(chat?.sessionId, chat?.meta?.title ?? "", chatStart(kept));
  return holders;
}
