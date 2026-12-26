// Stands in for `@/lib/chatSeed` in this build only: the same demo chats, and the store is kept for the scenes.
import type { ChatStore } from "../../src/lib/chatStore";
import * as original from "../../src/lib/chatSeed";

export const kept: { store: ChatStore | null; seeded: boolean } = { store: null, seeded: true };

export function seedFixtureThreads(store: ChatStore) {
  kept.store = store;
  if (kept.seeded) original.seedFixtureThreads(store);
}
