import { expect, it } from "vitest";
import type { Layout, SessionInfo } from "@desk2/protocol";
import { buildSesModel, sessionTitle } from "@/routes/sessionsModel";
import { chatReducer, emptyChat, type ChatState } from "./chatModel";
import type { Thread } from "./chatStore";
import { sessionOverrides } from "./sessionOverrides";

const status = (chat: ChatState) => {
  const thread = { meta: { id: "tile:s", tile: "s", modelIdx: 0 }, chat } as unknown as Thread;
  return buildSesModel({
    projects: [], sessions: [{ slug: "s", path: "/p", agent: "claude", instance: 0 } as SessionInfo], hidden: [], states: [], branches: new Map(),
    layout: { lanes: [[]], autostart: [], colors: {}, titles: {} } as unknown as Layout, now: 0, threadOverrides: sessionOverrides([thread], []),
  }).sessions[0].status;
};

it("a chat works, waits for a permission, and after a failure is not shown as done", () => {
  let chat = chatReducer(emptyChat(), { type: "user_send", id: "u", text: "x", attachments: [], at: 1 });
  expect(status(chat)).toBe("working");
  const asked = chatReducer(chat, { type: "event", at: 2, event: { type: "permission_request", id: "p", tool: "Bash", summary: "ls", cwd: "/p" } as never });
  expect(status(asked)).toBe("waiting");
  expect(status(chatReducer(asked, { type: "permission_answered", id: "p", allow: true, at: 3 }))).toBe("working");
  chat = chatReducer(chat, { type: "failed", message: "limit", at: 4 });
  expect(status(chat)).toBe("error");
  expect(status(chatReducer(chat, { type: "user_send", id: "v", text: "y", attachments: [], at: 5 }))).toBe("working");
});

it("a session knows which model its price mark is about", () => {
  const thread = { meta: { id: "seschat:s", tile: "s", modelIdx: 0, selectedModel: { agent: "claude", id: "claude-fable-5-2", name: "Fable 5.2", efforts: [], effort: null } }, chat: emptyChat() } as unknown as Thread;
  expect(sessionOverrides([thread], []).get("s")?.priced).toMatchObject({ agent: "claude", id: "claude-fable-5-2" });
});

it("a chat that nobody opened since the start has its kept name, after a name of the terminal and before its number", () => {
  const s = { slug: "p-2", path: "/p", agent: "claude", instance: 1 } as SessionInfo;
  const tr = (key: string) => key;
  expect(sessionTitle(s, {}, undefined, undefined, tr)).toMatch(/ #2$/);
  expect(sessionTitle(s, {}, undefined, undefined, tr, "Napraw koszyk")).toBe("Napraw koszyk");
  expect(sessionTitle({ ...s, title: "Z terminala" }, {}, undefined, undefined, tr, "Napraw koszyk")).toBe("Z terminala");
});

it("formats raw Claude model ids into human-readable names in session list (N-3)", () => {
  const fromCurrent = {
    meta: { id: "seschat:s1", tile: "s1", modelIdx: 0 },
    chat: { ...emptyChat(), currentModel: "claude-opus-5-6" },
  } as unknown as Thread;
  const fromSelected = {
    meta: { id: "seschat:s2", tile: "s2", modelIdx: 0, selectedModel: { agent: "claude", id: "claude-haiku-5-5", name: "claude-haiku-5-5", efforts: [], effort: "low" } },
    chat: emptyChat(),
  } as unknown as Thread;
  const overrides = sessionOverrides([fromCurrent, fromSelected], []);
  expect(overrides.get("s1")?.modelLabel).toBe("Opus 5.6");
  expect(overrides.get("s2")?.modelLabel).toBe("Haiku 5.5");
});
