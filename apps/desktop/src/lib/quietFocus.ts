/**
 * Sessions Desk made active by itself (after a close, a sleep, a removal or an Undo): their focus scrolls
 * nothing. A person's own jump to a session still brings it into view.
 */
const picked = new Set<string>();

export function focusQuietly(slug: string | null | undefined): void {
  if (slug) picked.add(slug);
}

export const isQuietFocus = (slug: string): boolean => picked.has(slug);

/** The focus left this session: going back to it later is a jump like any other. */
export function forgetQuietFocus(slug: string | null): void {
  if (slug) picked.delete(slug);
}
