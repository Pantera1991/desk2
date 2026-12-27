import type { SessionInfo, SleptSession } from "@desk2/protocol";
import { forgetTileChat } from "./keptChats";

/** Sessions on their way to sleep or out of it: a second click, or the menu of their project, leaves them alone. */
const moving = new Set<string>();
export const isMoving = (slug: string) => moving.has(slug);

export async function whileMoving<T>(slugs: string[], work: () => Promise<T>): Promise<T> {
  for (const slug of slugs) moving.add(slug);
  try {
    return await work();
  } finally {
    for (const slug of slugs) moving.delete(slug);
  }
}

export interface WakeHost {
  live: () => Promise<SessionInfo[]>;
  /** The slug it has now; "" when the person closed the question about its account. */
  open: (item: SleptSession) => Promise<string>;
  /** Takes what is kept of a chat; the result puts it under a slug. */
  carry: (slug: string) => (to: string) => void;
  /** It runs already, for example because Desk ended in the middle: only show it. */
  show: (slug: string) => void;
  /** Takes it off the list of those that sleep. */
  awake: (slug: string) => Promise<void>;
}

export interface Woken {
  woken: SleptSession[];
  /** The person did not choose an account. */
  cancelled: SleptSession[];
  /** A run that Desk 2.0.14 or older put to sleep: it did not write down the command. */
  noCommand: SleptSession[];
  failed: { item: SleptSession; error: string }[];
}

/** Wakes sessions one after another. Each stays among those that sleep until it is open and its chat is back. */
export async function wakeSlept(slept: SleptSession[], host: WakeHost): Promise<Woken> {
  const items = slept.filter((item) => !moving.has(item.slug));
  const done: Woken = { woken: [], cancelled: [], noCommand: [], failed: [] };
  await whileMoving(items.map((item) => item.slug), async () => {
    for (const item of items) {
      try {
        const there = (await host.live()).find((s) => s.slug === item.slug);
        // Until 2.0.14 a new session could get the slug of one that sleeps: then the kept chat is of the new one.
        const same = there && (!item.sessionId || there.sessionId === item.sessionId || (!!item.born && there.born === item.born));
        if (same) {
          host.show(item.slug);
        } else if (item.agent === "run" && !item.command) {
          done.noCommand.push(item);
          continue;
        } else {
          const putChat = there ? null : host.carry(item.slug);
          const slug = await host.open(item);
          if (!slug) {
            done.cancelled.push(item);
            continue;
          }
          putChat?.(slug);
          if (putChat && slug !== item.slug) forgetTileChat(item.slug);
        }
        await host.awake(item.slug);
        done.woken.push(item);
      } catch (e) {
        done.failed.push({ item, error: e instanceof Error ? e.message : String(e) });
      }
    }
  });
  return done;
}
