import { TILE_CHAT } from "./tileChat";

export type HandoffTarget =
  | { kind: "session"; slug: string }
  | { kind: "hiddenSession"; slug: string }
  | { kind: "loose"; id: string };

export interface HandoffSourceContext {
  sessions: readonly { slug: string }[];
  hiddenSessions: readonly { slug: string }[];
  slept?: readonly { slug: string }[];
  looseThreadIds: readonly string[];
  looseRecordIds: readonly string[];
}

/**
 * Resolves where a handoff came from (`HandoffRecord.fromChat`) to an openable
 * destination: a live/sleeping/hidden session tile or a specific Rozmowy chat.
 * Returns `null` when the source conversation no longer exists.
 */
export function resolveHandoffSource(
  fromChat: string | null | undefined,
  ctx: HandoffSourceContext,
): HandoffTarget | null {
  const id = (fromChat ?? "").trim();
  if (!id) return null;

  const tileSlug = id.startsWith(TILE_CHAT)
    ? id.slice(TILE_CHAT.length)
    : id.startsWith("tile:")
      ? id.slice("tile:".length)
      : null;

  const findSession = (slug: string): HandoffTarget | null => {
    if (ctx.sessions.some((s) => s.slug === slug) || (ctx.slept ?? []).some((s) => s.slug === slug)) {
      return { kind: "session", slug };
    }
    if (ctx.hiddenSessions.some((s) => s.slug === slug)) {
      return { kind: "hiddenSession", slug };
    }
    return null;
  };

  if (tileSlug !== null) {
    return tileSlug ? findSession(tileSlug) : null;
  }

  const directSession = findSession(id);
  if (directSession) return directSession;

  if (ctx.looseThreadIds.includes(id) || ctx.looseRecordIds.includes(id)) {
    return { kind: "loose", id };
  }

  return null;
}
