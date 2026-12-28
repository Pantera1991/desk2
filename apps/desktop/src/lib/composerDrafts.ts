import type { PickedAttachment } from "./chatStore";

/**
 * Messages written but not sent, per conversation. The composer is built anew when the owner switches
 * conversations, so what they were writing has to live outside it. The text also survives a restart.
 */
export interface ComposerDraft {
  text: string;
  attachments: PickedAttachment[];
  /** It goes to a swarm. Kept until Desk closes, like the attachments. */
  swarm?: boolean;
}

const KEY = "desk2.drafts";
const LIMIT = 40;
const attached = new Map<string, PickedAttachment[]>();
const swarms = new Set<string>();

function texts(): Record<string, string> {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return all && typeof all === "object" ? (all as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export const readDraft = (id: string): ComposerDraft => {
  const text = texts()[id];
  return { text: typeof text === "string" ? text : "", attachments: attached.get(id) ?? [], swarm: swarms.has(id) };
};

export function keepDraft(id: string, draft: ComposerDraft) {
  if (draft.attachments.length) attached.set(id, draft.attachments);
  else attached.delete(id);
  if (draft.swarm) swarms.add(id);
  else swarms.delete(id);
  const { [id]: old, ...rest } = texts();
  if ((old ?? "") === draft.text) return;
  const entries = Object.entries(rest).slice(-(LIMIT - 1));
  if (draft.text) entries.push([id, draft.text]);
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch { /* full storage: the text still lives in the open composer */ }
}

type EditDraft = (edit: (old: string) => string) => void;
const composers = new Map<string, EditDraft>();

/** The composer on the screen takes text itself: it holds the draft, and would write over one changed behind it. */
export function registerComposer(id: string, put: EditDraft): () => void {
  composers.set(id, put);
  return () => { if (composers.get(id) === put) composers.delete(id); };
}

/** Adds text at the end of a message being written, whether its composer is open or not. False: it did not get there. */
export function addToDraft(id: string, text: string, gap = "\n\n"): boolean {
  const join = (old: string) => [old.trimEnd(), text].filter(Boolean).join(gap);
  const put = composers.get(id);
  if (put) {
    put(join);
    return true;
  }
  const draft = readDraft(id);
  const next = join(draft.text);
  keepDraft(id, { ...draft, text: next });
  return readDraft(id).text === next;
}
