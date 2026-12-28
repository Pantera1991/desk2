import type { ChatStore, Thread } from "./chatStore";
import { sessionOverrides } from "./sessionOverrides";

type Store = Pick<ChatStore, "getSnapshot">;

/** What a list of sessions shows of a conversation. The words of its answer are not in it. */
function gist(t: Thread): unknown[] {
  const { meta, chat } = t;
  return [meta, chat.pending, chat.sessionId, JSON.stringify([...sessionOverrides([t], []).values()])];
}

/**
 * Reads the conversations for a screen that lists them: the same array comes back while the agents only write, so a
 * word in one chat does not draw the whole list again. The turns in it may be old; the open conversation is read with
 * `useChatThread`.
 */
export function quietThreads(store: Store): () => Thread[] {
  const known = new WeakMap<Thread, unknown[]>();
  const of = (t: Thread) => {
    let own = known.get(t);
    if (!own) known.set(t, (own = gist(t)));
    return own;
  };
  const same = (a: Thread, b: Thread) => a === b || of(a).every((part, i) => part === of(b)[i]);
  let seen: Thread[] | null = null;
  let held: Thread[] = [];
  return () => {
    const now = store.getSnapshot();
    if (now === seen) return held;
    if (!seen || now.length !== held.length || !now.every((t, i) => same(t, held[i]))) held = now;
    seen = now;
    return held;
  };
}
