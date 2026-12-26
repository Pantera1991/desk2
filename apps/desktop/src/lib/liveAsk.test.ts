import { describe, expect, it } from "vitest";
import type { AgentTurn, Turn } from "./chatModel";
import type { ChatStore } from "./chatStore";
import { LiveAsk, type LiveQuestion } from "./liveAsk";

/** A chat whose agent writes when the test says so. */
function chat() {
  const turns: Turn[] = [];
  const state = { busy: false, stops: 0, sent: [] as string[] };
  const listeners = new Set<() => void>();
  const tell = () => listeners.forEach((l) => l());
  const agent = () => turns.at(-1) as AgentTurn;
  const chats = {
    get: () => ({ chat: { turns, busy: state.busy, error: null } }),
    subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
    send: async (_: string, text: string) => {
      state.sent.push(text);
      state.busy = true;
      turns.push({ role: "user", text } as Turn, { role: "agent", blocks: [], running: true } as unknown as Turn);
      tell();
    },
    interrupt: async () => void state.stops++,
  } as unknown as ChatStore;
  return {
    chats, state, listeners,
    write: (text: string) => {
      agent().blocks = [{ kind: "text", text }] as AgentTurn["blocks"];
      tell();
    },
    end: (interrupted = false) => {
      Object.assign(agent(), { running: false, interrupted });
      state.busy = false;
      tell();
    },
  };
}
const question = (prompt: string, more: Partial<LiveQuestion> = {}): LiveQuestion => ({ prompt, images: [], alive: () => true, wanted: () => true, ...more });
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe("LiveAsk", () => {
  it("passes the answer on while it is being written, never the one before it", async () => {
    const c = chat();
    const live = new LiveAsk(c.chats);
    const heard: string[] = [];
    const first = live.ask("t", question("a"));
    await settle();
    c.write("stara");
    c.end();
    expect(await first).toBe("stara");
    const second = live.ask("t", question("b", { heard: (t) => void heard.push(t) }));
    await settle();
    c.write("no");
    c.write("nowa");
    c.end();
    expect(await second).toBe("nowa");
    expect(heard).toEqual(["no", "nowa"]);
    expect(c.listeners.size).toBe(0);
  });

  it("stops an answer that nobody wants once, and asks the next question only after it has ended", async () => {
    const c = chat();
    const live = new LiveAsk(c.chats);
    let wanted = true;
    const heard: string[] = [];
    const first = live.ask("t", question("a", { wanted: () => wanted, heard: (t) => void heard.push(t) }));
    await settle();
    c.write("{");
    wanted = false;
    live.interrupt();
    live.interrupt();
    const second = live.ask("t", question("b"));
    c.write('{"actions":[');
    await settle();
    expect(c.state).toMatchObject({ stops: 1, sent: ["a"] });
    expect(heard).toEqual(["{"]);
    c.end(true);
    expect(await first).toBe("");
    await settle();
    expect(c.state.sent).toEqual(["a", "b"]);
    // A stop from before does not hit the new answer.
    expect(c.state.stops).toBe(1);
    c.write("ok");
    c.end();
    expect(await second).toBe("ok");
    live.interrupt();
    expect(c.state.stops).toBe(1);
  });

  it("does not send a question that is no longer wanted when its turn comes", async () => {
    const c = chat();
    const live = new LiveAsk(c.chats);
    expect(await live.ask("t", question("a", { wanted: () => false }))).toBe("");
    await expect(live.ask("t", question("b", { alive: () => false }))).rejects.toThrow("zatrzymana");
    expect(c.state.sent).toEqual([]);
  });

  it("a session that has ended stops the answer and fails", async () => {
    const c = chat();
    const live = new LiveAsk(c.chats);
    let alive = true;
    const answer = live.ask("t", question("a", { alive: () => alive }));
    const failed = expect(answer).rejects.toThrow("zatrzymana");
    await settle();
    alive = false;
    c.write("{");
    await failed;
    expect(c.state.stops).toBe(1);
  });
});
