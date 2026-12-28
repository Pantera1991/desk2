import { describe, expect, it, vi } from "vitest";
import { makeFakeHistoryBackend } from "./chatHistory.test";
import { CHAT_INDEX_KEY, getHistoryWindow, type RecoverRequest, type RecoverResult } from "./chatHistory";
import type { Turn } from "./chatModel";
import { ChatStore, type ChatBackend } from "./chatStore";
import { KeptChats } from "./keptChats";

const SID = "0f096eef-0a11-4750-93d4-7f09562dc824";

function makeStorage() {
  const data = new Map<string, string>();
  return {
    get length() { return data.size; },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    removeItem: (k: string) => void data.delete(k),
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

function makeChatBackend(): ChatBackend {
  return {
    start: vi.fn(async () => {}),
    send: vi.fn(async () => {}),
    interrupt: vi.fn(async () => {}),
    answer: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
}

const userTurn = (id: string, text: string, at: number): Turn => ({ id, role: "user", text, attachments: [], at });
const agentTurn = (id: string, text: string, at: number): Turn => ({
  id, role: "agent", blocks: [{ kind: "text", text }], running: false, interrupted: false, at, endedAt: at + 1, error: null,
});

describe("transcript recovery on open and scroll-up", () => {
  it("recovers missing earlier turns for a truncated conversation without duplicates and preserves order", async () => {
    const storage = makeStorage();
    const fake = makeFakeHistoryBackend();
    const keptExisting = [userTurn("e-u2", "Drugie pytanie", 2000), agentTurn("e-a2", "Druga odpowiedź", 2001)];
    const entry = await fake.backend.write({
      version: 1,
      id: "seschat:crm-1",
      kind: "tile",
      meta: { title: "CRM", createdAt: 1000, cwd: "/p/crm", projectPath: "/p/crm", projectName: "crm", modelIdx: 0, effort: 1, perm: "ask", tile: "crm-1", account: "claude-work" },
      sessionId: SID,
      usage: null,
      turns: keptExisting,
      updatedAt: 2001,
    });
    storage.setItem(CHAT_INDEX_KEY, JSON.stringify({ "seschat:crm-1": entry }));

    const recoverSpy = vi.fn(async (req: RecoverRequest): Promise<RecoverResult> => {
      expect(req).toMatchObject({ id: "seschat:crm-1", agent: "claude", account: "claude-work", cwd: "/p/crm", sessionId: SID, olderChunk: false });
      const missing = [userTurn("rec-u1", "Pierwsze pytanie", 1000), agentTurn("rec-a1", "Pierwsza odpowiedź", 1001)];
      return {
        prependedTurns: missing,
        addedTotal: 2,
        totalTurns: 4,
        startOffset: 0,
        hasMoreOnDisk: false,
        hasMoreInTranscript: false,
        complete: true,
        foundTranscript: true,
      };
    });
    fake.backend.recover = recoverSpy;

    const store = new ChatStore(makeChatBackend(), () => 3000);
    const kept = new KeptChats(store, storage, fake.backend);
    const stop = kept.connect();

    expect(kept.open("seschat:crm-1")).toBe(true);
    await kept.ensureLoaded("seschat:crm-1");

    expect(recoverSpy).toHaveBeenCalledTimes(1);
    const turns = store.get("seschat:crm-1")!.chat.turns;
    expect(turns.map((t) => (t.role === "user" ? t.text : t.role === "agent" ? (t.blocks[0] as { text: string }).text : ""))).toEqual([
      "Pierwsze pytanie",
      "Pierwsza odpowiedź",
      "Drugie pytanie",
      "Druga odpowiedź",
    ]);
    stop();
  });

  it("loads older chunks from a huge transcript on demand when scrolling up", async () => {
    const storage = makeStorage();
    const fake = makeFakeHistoryBackend();
    const entry = await fake.backend.write({
      version: 1,
      id: "c-big",
      kind: "loose",
      meta: { title: "Długa", createdAt: 1000, cwd: "/chat", projectPath: null, projectName: "", modelIdx: 0, effort: 1, perm: "ask", tile: null },
      sessionId: SID,
      usage: null,
      turns: [],
      updatedAt: 1000,
    });
    storage.setItem(CHAT_INDEX_KEY, JSON.stringify({ "c-big": entry }));

    fake.backend.recover = vi.fn(async (req: RecoverRequest): Promise<RecoverResult> => {
      if (!req.olderChunk) {
        return {
          prependedTurns: [userTurn("r-tail", "Najnowsza", 9000), agentTurn("r-tail-a", "Odp najnowsza", 9001)],
          addedTotal: 2,
          totalTurns: 2,
          startOffset: 0,
          hasMoreOnDisk: false,
          hasMoreInTranscript: true,
          complete: false,
          foundTranscript: true,
        };
      }
      return {
        prependedTurns: [userTurn("r-old", "Najstarsza", 1000), agentTurn("r-old-a", "Odp najstarsza", 1001)],
        addedTotal: 2,
        totalTurns: 4,
        startOffset: 0,
        hasMoreOnDisk: false,
        hasMoreInTranscript: false,
        complete: true,
        foundTranscript: true,
      };
    });

    const store = new ChatStore(makeChatBackend(), () => 10_000);
    const kept = new KeptChats(store, storage, fake.backend);
    const stop = kept.connect();

    kept.open("c-big");
    await kept.ensureLoaded("c-big");
    expect(store.get("c-big")!.chat.turns.map((t) => t.id)).toEqual(["r-tail", "r-tail-a"]);
    expect(getHistoryWindow("c-big").hasMoreTranscript).toBe(true);

    const added = await kept.loadOlder("c-big");
    expect(added).toBe(2);
    expect(store.get("c-big")!.chat.turns.map((t) => t.id)).toEqual(["r-old", "r-old-a", "r-tail", "r-tail-a"]);
    expect(getHistoryWindow("c-big").hasMoreTranscript).toBe(false);
    stop();
  });

  it("leaves existing turns intact when the agent transcript does not exist", async () => {
    const storage = makeStorage();
    const fake = makeFakeHistoryBackend();
    const entry = await fake.backend.write({
      version: 1,
      id: "c-missing",
      kind: "loose",
      meta: { title: "Bez pliku", createdAt: 1000, cwd: "/chat", projectPath: null, projectName: "", modelIdx: 0, effort: 1, perm: "ask", tile: null },
      sessionId: SID,
      usage: null,
      turns: [userTurn("u1", "Zostało", 1000)],
      updatedAt: 1000,
    });
    storage.setItem(CHAT_INDEX_KEY, JSON.stringify({ "c-missing": entry }));
    fake.backend.recover = vi.fn(async () => ({
      prependedTurns: [],
      addedTotal: 0,
      totalTurns: 1,
      startOffset: 0,
      hasMoreOnDisk: false,
      hasMoreInTranscript: false,
      complete: true,
      foundTranscript: false,
    }));

    const store = new ChatStore(makeChatBackend(), () => 2000);
    const kept = new KeptChats(store, storage, fake.backend);
    const stop = kept.connect();
    kept.open("c-missing");
    await kept.ensureLoaded("c-missing");
    expect(store.get("c-missing")!.chat.turns.map((t) => t.id)).toEqual(["u1"]);
    stop();
  });

  it("discards in-flight transcript recovery when /clear happens before recovery finishes", async () => {
    const storage = makeStorage();
    const fake = makeFakeHistoryBackend();
    const entry = await fake.backend.write({
      version: 1,
      id: "c-clear",
      kind: "loose",
      meta: { title: "Do wyczyszczenia", createdAt: 1000, cwd: "/chat", projectPath: null, projectName: "", modelIdx: 0, effort: 1, perm: "ask", tile: null },
      sessionId: SID,
      usage: null,
      turns: [],
      updatedAt: 1000,
    });
    storage.setItem(CHAT_INDEX_KEY, JSON.stringify({ "c-clear": entry }));

    let releaseRecover!: (res: RecoverResult) => void;
    fake.backend.recover = vi.fn(() => new Promise<RecoverResult>((resolve) => { releaseRecover = resolve; }));

    const store = new ChatStore(makeChatBackend(), () => 2000);
    const kept = new KeptChats(store, storage, fake.backend);
    const stop = kept.connect();
    kept.open("c-clear");
    // Wait a tick for read() to finish and recover() to start.
    await new Promise((r) => setTimeout(r, 5));
    expect(store.clear("c-clear")).toBe(true);

    releaseRecover({
      prependedTurns: [userTurn("stale-u1", "Stara sprzed /clear", 1000)],
      addedTotal: 1,
      totalTurns: 1,
      startOffset: 0,
      hasMoreOnDisk: false,
      hasMoreInTranscript: false,
      complete: true,
      foundTranscript: true,
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(store.get("c-clear")!.chat.turns).toEqual([]);
    stop();
  });
});
