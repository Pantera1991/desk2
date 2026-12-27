import { sessionTileViews } from "./chatUi";
import { addToDraft } from "./composerDrafts";
import { tileChatId } from "./tileChat";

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
  const chat = session.orphan || sessionTileViews.peek(session.slug, session.agent, layout) === "chat";
  if (!chat) return paste(session.slug, text);
  if (!addToDraft(tileChatId(session.slug), text, gap)) throw new Error("draft not saved");
}
