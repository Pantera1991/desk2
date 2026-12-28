import { expect, it, vi } from "vitest";
import type { ChatEvent } from "@desk2/protocol";
import { ChatStore, type ChatBackend } from "./chatStore";
import { quietThreads } from "./quietThreads";
import { tilePlaces } from "./tilePlaces";

it("a list of conversations hears about their state, not about every word of an answer", () => {
  const store = new ChatStore({ close: vi.fn(async () => {}) } as unknown as ChatBackend, () => 1_000);
  const id = store.create({ id: "seschat:a", tile: "a", cwd: "/p", projectPath: "/p", projectName: "p", mirror: false });
  store.get(id)!.meta.started = true;
  const read = quietThreads(store);
  const say = (event: Record<string, unknown>) => {
    store.handleEvent({ chatId: id, ...event } as ChatEvent);
    store.flush();
    return read();
  };
  const started = say({ type: "turn_start" });
  expect(started[0].chat.busy).toBe(true);
  const writes = say({ type: "text_delta", text: "a" });
  for (let i = 0; i < 20; i++) expect(say({ type: "text_delta", text: "word " })).toBe(writes);

  const asks = say({ type: "permission_request", id: "p1", tool: "Bash", summary: "{}" });
  expect(asks).not.toBe(writes);
  expect(asks[0].chat.pending?.id).toBe("p1");
  say({ type: "tool_call", id: "t1", name: "Task", input: "{}" });
  const helper = say({ type: "subagent_start", parentToolId: "t1", agent: "Tests" });
  expect(helper).not.toBe(asks);
  const over = say({ type: "turn_end", sessionId: "s1", interrupted: false });
  expect(over[0].chat).toMatchObject({ busy: false, sessionId: "s1" });
  store.create({ id: "seschat:b", tile: "b", cwd: "/p", projectPath: "/p", projectName: "p", mirror: false });
  expect(read()).toHaveLength(2);
});

it("a tile that another session takes over is known under the new session only", () => {
  let places: Record<string, HTMLElement> = {};
  const place = tilePlaces({ chat: (update) => { places = update(places); } });
  const [one, two] = [{}, {}] as HTMLElement[];
  const [a, b] = [place("chat", "a"), place("chat", "b")];
  expect(place("chat", "a")).toBe(a);
  a(one);
  // React takes all the old refs away before it gives the new ones.
  a(null); b(one);
  expect(places).toEqual({ b: one });
  // Two tiles change places: neither is lost, whichever comes first.
  a(two);
  a(null); b(null); a(one); b(two);
  expect(places.a).toBe(one);
  expect(places.b).toBe(two);
  expect(place("chat", "a")).toBe(a);
});

it("words come together, and a question or the end of an answer never waits for them", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
  try {
    vi.setSystemTime(1_000_000);
    const store = new ChatStore({ close: vi.fn(async () => {}) } as unknown as ChatBackend);
    const id = store.create({ id: "a", cwd: "/p", projectPath: "/p", projectName: "p" });
    store.get(id)!.meta.started = true;
    let drawn = 0;
    store.subscribe(() => { drawn += 1; });
    const say = (event: Record<string, unknown>) => store.handleEvent({ chatId: id, ...event } as ChatEvent);
    const text = () => store.get(id)!.chat.turns.flatMap((t) => (t.role === "agent" ? t.blocks : [])).map((b) => (b.kind === "text" ? b.text : "")).join("");
    say({ type: "turn_start" });
    vi.advanceTimersByTime(20);
    drawn = 0;
    for (let i = 0; i < 50; i++) { say({ type: "text_delta", text: "x" }); vi.advanceTimersByTime(10); }
    expect(drawn).toBeLessThanOrEqual(6);
    vi.advanceTimersByTime(100);
    expect(text()).toBe("x".repeat(50));

    say({ type: "text_delta", text: "y" });
    say({ type: "permission_request", id: "p1", tool: "Bash", summary: "{}" });
    vi.advanceTimersByTime(20);
    expect(store.get(id)!.chat.pending?.id).toBe("p1");
    expect(text()).toBe("x".repeat(50) + "y");
  } finally {
    vi.useRealTimers();
  }
});
