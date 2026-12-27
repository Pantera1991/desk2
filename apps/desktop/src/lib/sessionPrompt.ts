import { sessionTileViews } from "./chatUi";
import { addToDraft } from "./composerDrafts";
import { tileChatId } from "./tileChat";

/** Whether the person talks to this session in its chat, not in its terminal. */
export const showsChat = (session: PromptSession, layout: Parameters<typeof sessionTileViews.peek>[2], workflow = false): boolean =>
  !!session.orphan || sessionTileViews.peek(session.slug, session.agent, layout, workflow) === "chat";

/** A session on a list to choose from: a chat and a terminal of one project must not look the same (L-23). */
export function choiceName(session: { agent: string; path: string; instance?: number }, chat: boolean, tr: (text: string) => string): string {
  const folder = session.path.split(/[\\/]/).filter(Boolean).pop() ?? session.path;
  return [session.agent, folder, tr(chat ? "Czat" : "Czat CLI") + (session.instance ? ` #${session.instance + 1}` : "")].join(" · ");
}

type PromptSession = { slug: string; agent: string; orphan?: boolean };

/**
 * Puts text where the person writes to a session: the message field of its chat, or the prompt of its terminal when
 * the tile shows that. Throws when it did not get there, so nobody says "sent" too early (M-30).
 */
export async function putInPrompt(
  session: PromptSession,
  text: string,
  layout: Parameters<typeof sessionTileViews.peek>[2],
  paste: (slug: string, text: string) => Promise<void>,
  gap?: string,
): Promise<void> {
  if (!showsChat(session, layout)) return paste(session.slug, text);
  if (!addToDraft(tileChatId(session.slug), text, gap)) throw new Error("draft not saved");
}
