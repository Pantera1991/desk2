// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import type { SessionInfo, SleptSession } from "@desk2/protocol";
import { ChatStore } from "./chatStore";
import { KeptChats } from "./keptChats";
import { tileChatId } from "./tileChat";
import { wakeSlept, whileMoving, type WakeHost } from "./wakeSlept";

const TALK = "11111111-1111-4111-8111-111111111111";
const item = (slug: string, more: Partial<SleptSession> = {}): SleptSession => ({ slug, path: "/p", agent: "claude", instance: 0, account: "claude-default", sessionId: null, ...more });
const info = (slug: string, more: Partial<SessionInfo> = {}): SessionInfo => ({ slug, path: "/p", agent: "claude", instance: 0, ...more });
let kept: KeptChats;
let store: ChatStore;
const setup = (live: SessionInfo[] = [], open: WakeHost["open"] = async (s) => s.slug) => ({
  live: vi.fn(async () => live), open: vi.fn(open), carry: (slug: string) => kept.carry(slug), show: vi.fn(), awake: vi.fn(async (_: string) => {}),
});
const said = (slug: string) => (store.get(tileChatId(slug))?.chat.turns[0] as { text?: string } | undefined)?.text;

beforeEach(() => {
  localStorage.clear();
  const off = vi.fn(async () => {});
  store = new ChatStore({ start: off, send: off, interrupt: off, answer: off, close: off });
  kept = new KeptChats(store, localStorage);
  for (const slug of ["a", "b"]) {
    kept.unpack(slug, JSON.stringify({ meta: { title: "", createdAt: 1, cwd: "/p", projectPath: "/p", projectName: "p" }, sessionId: `chat-${slug}`, usage: null, turns: [{ id: "u", role: "user", text: `rozmowa ${slug}`, attachments: [], at: 1 }] }));
  }
});

it("the chat is back before the session leaves the sleeping ones, also under another slug", async () => {
  const host = setup([], async (s) => (s.slug === "a" ? "a" : "b-new"));
  host.awake.mockImplementation(async (slug) => { expect(said(slug === "a" ? "a" : "b-new")).toBe(`rozmowa ${slug}`); });
  expect((await wakeSlept([item("a"), item("b")], host)).woken.map((s) => s.slug)).toEqual(["a", "b"]);
  expect(host.awake).toHaveBeenCalledTimes(2);
  // The old name is free again: its next session must not find this chat.
  expect(kept.pack("b")).toBeNull();
});

it("a failure or a cancelled question touches neither the entry nor the kept chat, and the next ones go on", async () => {
  const host = setup([], async (s) => { if (s.slug === "a") throw new Error("tmux"); return ""; });
  const done = await wakeSlept([item("a"), item("b")], host);
  expect(done).toMatchObject({ woken: [], failed: [{ item: { slug: "a" }, error: "tmux" }], cancelled: [{ slug: "b" }] });
  expect(host.awake).not.toHaveBeenCalled();
  expect(kept.pack("a")).toContain("rozmowa a");
  expect(kept.pack("b")).toContain("rozmowa b");
  // Both can be tried again.
  expect((await wakeSlept([item("a"), item("b")], setup())).woken).toHaveLength(2);
});

it("only shows a session that Desk left running, for example when it ended in the middle", async () => {
  const host = setup([info("a", { sessionId: TALK, born: 2 })]);
  expect((await wakeSlept([item("a", { sessionId: TALK, born: 1 })], host)).woken).toHaveLength(1);
  expect(host.open).not.toHaveBeenCalled();
  expect(host.show).toHaveBeenCalledWith("a");
  expect(host.awake).toHaveBeenCalledWith("a");
});

it("goes on with its own conversation when a new session took its slug in 2.0.14, and leaves that one its chat", async () => {
  const host = setup([info("a", { born: 9 })], async () => "a-1");
  expect((await wakeSlept([item("a", { sessionId: TALK, born: 1 })], host)).woken).toHaveLength(1);
  expect(host.open).toHaveBeenCalledTimes(1);
  expect(said("a-1")).toBeUndefined();
  expect(kept.pack("a")).toContain("rozmowa a");
});

it("leaves alone a session that is just being put to sleep", async () => {
  const host = setup();
  await whileMoving(["a"], async () => { expect((await wakeSlept([item("a")], host)).woken).toEqual([]); });
  expect(host.open).not.toHaveBeenCalled();
});
