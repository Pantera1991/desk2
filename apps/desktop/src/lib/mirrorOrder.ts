/** The last opening or closing of the mirror of each chat. They run beside each other in Desk, so the order is kept here. */
const last = new Map<string, Promise<void>>();

/** A chat closed while it still opens would stay followed for good. */
export function mirrorStep(chatId: string, step: () => Promise<void>): Promise<void> {
  const before = last.get(chatId);
  const now = before ? before.then(step) : step();
  const quiet = now.catch(() => {}).then(() => { if (last.get(chatId) === quiet) last.delete(chatId); });
  last.set(chatId, quiet);
  return now;
}

/** What is written goes to a mirror that is open already: it knows its own messages by that. */
export const mirrorReady = (chatId: string): Promise<void> => last.get(chatId) ?? Promise.resolve();
