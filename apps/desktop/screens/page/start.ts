// The page that is photographed: the real application on its demo data, plus a handle for the scenes. `start` begins one,
// `setPrefs` changes the language and the theme (project.mjs), `say` and `ring` are steps of scenes ("call").
// This folder is laid over every commit that is photographed, so it uses only what all of them have.
import { api } from "@/lib/api";
import { setPrefs } from "@/state/prefs";
import { kept } from "./seed";

type Json = null | string | number | boolean | Json[] | { [key: string]: Json };

const handle = {
  api: api as unknown as Record<string, unknown>,
  get chats() { return kept.store; },
  setPrefs: (patch: Record<string, unknown>) => setPrefs(patch as never),
  /** Answers of the core that a scene replaces: `{ listSessions: [] }`. */
  answer(answers: Record<string, Json>) {
    for (const [name, value] of Object.entries(answers)) handle.api[name] = async () => structuredClone(value);
  },
  /** What an agent would say: events of `chat://event`, each a second after the one before. */
  say(chatId: string, events: Record<string, Json>[]) {
    for (const event of events) kept.store?.handleEvent({ chatId, ...event } as never);
  },
  /** An agent calls: what `call://incoming` brings. */
  ring: (call: Json) => (handle.api.voiceCallStart as (call: Json) => unknown)(call),
  async start({ answers = {}, chats = true }: { answers?: Record<string, Json>; chats?: boolean } = {}) {
    kept.seeded = chats;
    handle.answer(answers);
    await document.fonts.ready;
    await Promise.all([...document.fonts].map((font) => font.load().catch(() => null)));
    await import("../../src/main");
  },
};
(window as unknown as { __desk: typeof handle }).__desk = handle;
