import { describe, expect, it, vi } from "vitest";
import type { ChatEvent } from "@desk2/protocol";
import { makeFakeHistoryBackend } from "./chatHistory.test";
import { CHAT_INDEX_KEY, getHistoryWindow, type RecoverRequest, type RecoverResult } from "./chatHistory";
import { migrateLegacyChatStorage } from "./chatHistoryMigration";
import type { Turn } from "./chatModel";
import { ChatStore, type ChatBackend } from "./chatStore";
import { KeptChats } from "./keptChats";
import { corruptHistoryText } from "@/components/chat/CorruptHistoryBar";
import { makeTr } from "@/i18n/tpl";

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

  it("recovers truncated beginnings on FIRST launch after update for already-open legacy chats and runs only once", async () => {
    const storage = makeStorage();
    const fake = makeFakeHistoryBackend();
    const legacyTail = [userTurn("e-u61", "Pytanie 61", 61_000), agentTurn("e-a61", "Odpowiedź 61", 61_001)];
    const tileTail = [userTurn("t-u61", "Kafelek 61", 71_000), agentTurn("t-a61", "Kafelek odp 61", 71_001)];
    storage.setItem("desk2.loose-open", JSON.stringify(["c-open"]));
    storage.setItem("desk2.loose.c-open", JSON.stringify({
      meta: { title: "Otwarta obcięta", createdAt: 1000, cwd: "/p/app", projectPath: null, projectName: "", modelIdx: 0, effort: 1, perm: "ask", tile: null },
      sessionId: SID,
      usage: null,
      turns: legacyTail,
    }));
    storage.setItem("desk2.loose.seschat:work-1", JSON.stringify({
      meta: { title: "Sesja obcięta", createdAt: 1000, cwd: "/p/work", projectPath: "/p/work", projectName: "work", modelIdx: 0, effort: 1, perm: "ask", tile: "work-1" },
      sessionId: SID,
      usage: null,
      turns: tileTail,
    }));

    const recoverSpy = vi.fn(async (req: RecoverRequest): Promise<RecoverResult> => {
      const recoveredPrefix = req.id === "c-open"
        ? [userTurn("rec-u1", "Początek rozmowy 1", 1000), agentTurn("rec-a1", "Początek odp 1", 1001)]
        : [userTurn("rec-tu1", "Początek kafelka 1", 2000), agentTurn("rec-ta1", "Początek kafelka odp 1", 2001)];
      const existing = fake.files.get(req.id)!;
      existing.turns = [...recoveredPrefix, ...existing.turns];
      existing.recovered = { sessionId: req.sessionId, byteOffset: 0, complete: true };
      return {
        prependedTurns: recoveredPrefix,
        addedTotal: recoveredPrefix.length,
        totalTurns: existing.turns.length,
        startOffset: 0,
        hasMoreOnDisk: false,
        hasMoreInTranscript: false,
        complete: true,
        foundTranscript: true,
      };
    });
    fake.backend.recover = recoverSpy;

    // First launch: open chats load from legacy localStorage BEFORE migration finishes.
    const store1 = new ChatStore(makeChatBackend(), () => 80_000);
    const kept1 = new KeptChats(store1, storage, fake.backend);
    const stop1 = kept1.connect();
    expect(kept1.open("seschat:work-1")).toBe(true);
    expect(store1.get("c-open")!.chat.turns.map((t) => t.id)).toEqual(["e-u61", "e-a61"]);
    expect(store1.get("seschat:work-1")!.chat.turns.map((t) => t.id)).toEqual(["t-u61", "t-a61"]);

    // Background migration runs and notifies KeptChats via ingestMigrated().
    const report = await migrateLegacyChatStorage({
      storage,
      backend: fake.backend,
      onMigrated: (entry) => kept1.ingestMigrated(entry),
    });
    expect(report).toEqual({ migrated: 2, skipped: 0, failed: 0, remaining: 0 });
    await kept1.ensureLoaded("c-open");
    await kept1.ensureLoaded("seschat:work-1");

    // Truncated beginnings are already visible on the FIRST launch without duplicates or restart!
    expect(recoverSpy).toHaveBeenCalledTimes(2);
    expect(store1.get("c-open")!.chat.turns.map((t) => t.id)).toEqual(["rec-u1", "rec-a1", "e-u61", "e-a61"]);
    expect(store1.get("seschat:work-1")!.chat.turns.map((t) => t.id)).toEqual(["rec-tu1", "rec-ta1", "t-u61", "t-a61"]);

    // Reopening or syncing in the same launch does not re-run recovery.
    kept1.open("c-open");
    await kept1.syncFromDisk();
    await kept1.ensureLoaded("c-open");
    expect(recoverSpy).toHaveBeenCalledTimes(2);
    stop1();

    // Second launch: already marked recoveredComplete on disk, so recover() is NOT called again!
    const store2 = new ChatStore(makeChatBackend(), () => 90_000);
    const kept2 = new KeptChats(store2, storage, fake.backend);
    const stop2 = kept2.connect();
    await kept2.ensureLoaded("c-open");
    expect(store2.get("c-open")!.chat.turns.map((t) => t.id)).toEqual(["rec-u1", "rec-a1", "e-u61", "e-a61"]);
    expect(recoverSpy).toHaveBeenCalledTimes(2);
    stop2();
  });

  it("preserves live user message and streaming agent answer in exact order when recovery finishes mid-turn", async () => {
    const storage = makeStorage();
    const fake = makeFakeHistoryBackend();
    storage.setItem("desk2.loose-open", JSON.stringify(["c-live"]));
    storage.setItem("desk2.loose.c-live", JSON.stringify({
      meta: { title: "Aktywna", createdAt: 1000, cwd: "/p", projectPath: null, projectName: "", modelIdx: 0, effort: 1, perm: "ask", tile: null },
      sessionId: SID,
      usage: null,
      turns: [userTurn("e-u2", "Pytanie 2", 2000), agentTurn("e-a2", "Odpowiedź 2", 2001)],
    }));

    let releaseRecover!: (res: RecoverResult) => void;
    let recoverStarted!: () => void;
    const started = new Promise<void>((r) => { recoverStarted = r; });
    fake.backend.recover = vi.fn((req: RecoverRequest) => {
      recoverStarted();
      return new Promise<RecoverResult>((resolve) => {
        releaseRecover = (res) => {
          const existing = fake.files.get(req.id)!;
          existing.turns = [...res.prependedTurns, ...existing.turns];
          existing.recovered = { sessionId: req.sessionId, byteOffset: 0, complete: true };
          resolve(res);
        };
      });
    });

    let now = 5000;
    const store = new ChatStore(makeChatBackend(), () => ++now);
    const kept = new KeptChats(store, storage, fake.backend);
    const stop = kept.connect();

    await migrateLegacyChatStorage({
      storage,
      backend: fake.backend,
      onMigrated: (entry) => kept.ingestMigrated(entry),
    });
    await started;

    // While recovery is in flight, owner sends a message and agent begins streaming an answer.
    await store.send("c-live", "Nowe pytanie w trakcie");
    store.handleEvent({ chatId: "c-live", type: "turn_start" } as ChatEvent);
    store.handleEvent({ chatId: "c-live", type: "text_delta", text: "Piszę odpowiedź…" } as ChatEvent);
    store.flush();
    expect(store.get("c-live")!.chat.busy).toBe(true);

    // Recovery finishes mid-stream.
    releaseRecover({
      prependedTurns: [userTurn("rec-u1", "Początek 1", 1000), agentTurn("rec-a1", "Odpowiedź 1", 1001)],
      addedTotal: 2,
      totalTurns: 4,
      startOffset: 0,
      hasMoreOnDisk: false,
      hasMoreInTranscript: false,
      complete: true,
      foundTranscript: true,
    });
    await kept.ensureLoaded("c-live");

    // Live streaming turn stays active and finishes cleanly.
    expect(store.get("c-live")!.chat.busy).toBe(true);
    store.handleEvent({ chatId: "c-live", type: "text_delta", text: " gotowe." } as ChatEvent);
    store.handleEvent({ chatId: "c-live", type: "turn_end", sessionId: SID, interrupted: false } as ChatEvent);
    store.flush();
    await kept.flush();

    const texts = (turns: Turn[]) =>
      turns.map((t) => (t.role === "user" ? t.text : t.role === "agent" ? (t.blocks[0] as { text: string }).text : ""));
    const expected = ["Początek 1", "Odpowiedź 1", "Pytanie 2", "Odpowiedź 2", "Nowe pytanie w trakcie", "Piszę odpowiedź… gotowe."];
    expect(texts(store.get("c-live")!.chat.turns)).toEqual(expected);
    expect(texts(fake.files.get("c-live")!.turns)).toEqual(expected);
    stop();
  });

  it("recovers a corrupt history file immediately on open, updates the view, preserves the file, and sets the notice", async () => {
    const storage = makeStorage();
    const fake = makeFakeHistoryBackend();
    const entry = await fake.backend.write({
      version: 2,
      id: "c-corrupt-ok",
      kind: "loose",
      meta: { title: "Jedno słowo PRZED1", createdAt: 1000, cwd: "/chat", projectPath: null, projectName: "", modelIdx: 0, effort: 1, perm: "ask", tile: null },
      sessionId: SID,
      usage: null,
      turns: [userTurn("u1", "PRZED1", 1000), agentTurn("a1", "PRZED1", 1001)],
      updatedAt: 1001,
    });
    storage.setItem(CHAT_INDEX_KEY, JSON.stringify({ "c-corrupt-ok": entry }));

    const origRead = fake.backend.read.bind(fake.backend);
    fake.backend.read = vi.fn(async (id, opts) => {
      const page = await origRead(id, opts);
      if (id === "c-corrupt-ok" && page) {
        return { ...page, turns: [], corruptPath: "/support/chat-history/abc/chunk-000005.json" };
      }
      return page;
    });
    const deleteSpy = vi.spyOn(fake.backend, "delete");
    const recoverSpy = vi.fn(async (req: RecoverRequest): Promise<RecoverResult> => {
      expect(req.repairCorrupt).toBe(true);
      return {
        prependedTurns: [userTurn("rec-u1", "Napisz jedno słowo: PRZED1", 1000), agentTurn("rec-a1", "PRZED1", 1001)],
        addedTotal: 2,
        totalTurns: 2,
        startOffset: 0,
        hasMoreOnDisk: false,
        hasMoreInTranscript: false,
        complete: true,
        foundTranscript: true,
        quarantinedPath: "/support/chat-history/abc.corrupt-1798461323494/chunk-000005.json",
      };
    });
    fake.backend.recover = recoverSpy;

    const store = new ChatStore(makeChatBackend(), () => 3000);
    const kept = new KeptChats(store, storage, fake.backend);
    const stop = kept.connect();

    // Open WITHOUT sending any new message: must recover immediately and show the recovered notice + preserved path.
    expect(kept.open("c-corrupt-ok")).toBe(true);
    await kept.ensureLoaded("c-corrupt-ok");

    expect(recoverSpy).toHaveBeenCalledTimes(1);
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(store.get("c-corrupt-ok")!.chat.turns.map((t) => t.id)).toEqual(["rec-u1", "rec-a1"]);
    expect(getHistoryWindow("c-corrupt-ok").corruptNotice).toEqual({
      recovered: true,
      path: "/support/chat-history/abc.corrupt-1798461323494/chunk-000005.json",
    });
    stop();
  });

  it("reports an unrecoverable corrupt history file on open without deleting or overwriting it (PL & EN copy)", async () => {
    const storage = makeStorage();
    const fake = makeFakeHistoryBackend();
    const entry = await fake.backend.write({
      version: 2,
      id: "c-corrupt-lost",
      kind: "loose",
      meta: { title: "Uszkodzona bez transkryptu", createdAt: 1000, cwd: "/chat", projectPath: null, projectName: "", modelIdx: 0, effort: 1, perm: "ask", tile: null },
      sessionId: SID,
      usage: null,
      turns: [],
      updatedAt: 1000,
    });
    storage.setItem(CHAT_INDEX_KEY, JSON.stringify({ "c-corrupt-lost": entry }));

    fake.backend.read = vi.fn(async () => {
      throw new Error("corrupt history chunk /support/chat-history/def/chunk-000005.json: expected value at line 1");
    });
    const writeSpy = vi.spyOn(fake.backend, "write");
    const deleteSpy = vi.spyOn(fake.backend, "delete");
    fake.backend.recover = vi.fn(async (req: RecoverRequest): Promise<RecoverResult> => {
      expect(req.repairCorrupt).toBe(true);
      return {
        prependedTurns: [],
        addedTotal: 0,
        totalTurns: 0,
        startOffset: 0,
        hasMoreOnDisk: false,
        hasMoreInTranscript: false,
        complete: true,
        foundTranscript: false,
      };
    });

    const store = new ChatStore(makeChatBackend(), () => 4000);
    const kept = new KeptChats(store, storage, fake.backend);
    const stop = kept.connect();

    expect(kept.open("c-corrupt-lost")).toBe(true);
    await kept.ensureLoaded("c-corrupt-lost");

    expect(writeSpy).not.toHaveBeenCalled();
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(getHistoryWindow("c-corrupt-lost").corruptNotice).toEqual({
      recovered: false,
      path: "/support/chat-history/def/chunk-000005.json",
    });

    // Both Polish and English notices and button label exist and differ properly.
    const pl = makeTr("pl");
    const en = makeTr("en");
    expect(corruptHistoryText(pl, true)).toBe("Części tej rozmowy nie udało się odczytać. Desk odzyskał ją z plików agenta.");
    expect(corruptHistoryText(pl, false)).toBe("Części tej rozmowy nie udało się odczytać i nie udało się jej odzyskać. Uszkodzony plik został zachowany.");
    expect(corruptHistoryText(en, true)).toContain("recovered it from the agent");
    expect(corruptHistoryText(en, false)).toContain("damaged file has been kept");
    expect(en("Pokaż plik")).toBe("Show file");
    stop();
  });
});
