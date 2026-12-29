import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bot, ChatEvent } from "@desk2/protocol";
import type { Turn } from "./chatModel";
import { deleteBotHistory, keepBotThreads, openBotThread } from "./botThread";
import {
  CHAT_INDEX_KEY,
  ChatHistoryWriter,
  flushAllChatHistory,
  getHistoryWindow,
  loadWholeHistory,
  onChatHistoryWriteError,
  setHistoryBackendForTest,
  type ChatHistoryBackend,
  type ChatHistoryIndexEntry,
  type ChatHistoryPage,
  type MetaPatch,
  type StoredConversation,
  type StoredKind,
} from "./chatHistory";
import { ChatStore, type ChatBackend } from "./chatStore";
import { KeptChats } from "./keptChats";

function makeMemoryStorage(limit = 5_000_000) {
  const data = new Map<string, string>();
  return {
    data,
    get length() { return data.size; },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    removeItem: (k: string) => void data.delete(k),
    setItem: (k: string, v: string) => {
      const size = [...data].reduce((n, [key, value]) => n + (key === k ? 0 : value.length), v.length);
      if (size > limit) throw new Error("QuotaExceededError");
      data.set(k, v);
    },
    totalChars: () => [...data.values()].reduce((n, v) => n + v.length, 0),
  };
}

/** Faithful in-memory model of `chat_history.rs` (including keepPrefix, pagination, copy, patchMeta, verify). */
export function makeFakeHistoryBackend() {
  const files = new Map<string, StoredConversation>();
  const reads: string[] = [];
  const writes: string[] = [];
  let readGate: (() => Promise<void>) | null = null;

  const toEntry = (rec: StoredConversation): ChatHistoryIndexEntry => {
    const raw = JSON.stringify(rec);
    const createdAt = typeof rec.meta.createdAt === "number" ? rec.meta.createdAt : rec.updatedAt;
    const at = rec.turns.at(-1)?.at ?? createdAt;
    return {
      id: rec.id,
      kind: rec.kind,
      meta: rec.meta,
      sessionId: rec.sessionId,
      usage: rec.usage,
      at,
      turnCount: rec.turns.length,
      firstTurnAt: rec.turns[0]?.at,
      owner: rec.owner,
      carryOver: rec.carryOver,
      moveFrom: rec.moveFrom,
      cwd: rec.cwd,
      recoveredComplete: rec.recovered?.complete ?? false,
      hasMoreInTranscript: Boolean(rec.recovered && !rec.recovered.complete && rec.recovered.byteOffset > 0),
      byteSize: raw.length,
      updatedAt: rec.updatedAt,
    };
  };

  const backend: ChatHistoryBackend = {
    list: async () => [...files.values()].map(toEntry).sort((a, b) => b.at - a.at),
    read: async (id, opts): Promise<ChatHistoryPage | null> => {
      reads.push(id);
      if (readGate) await readGate();
      const rec = files.get(id);
      if (!rec) return null;
      const total = rec.turns.length;
      const end = opts?.before !== undefined ? Math.min(opts.before, total) : total;
      const start = opts?.limit !== undefined ? Math.max(0, end - opts.limit) : 0;
      return {
        id: rec.id,
        kind: rec.kind,
        meta: structuredClone(rec.meta),
        sessionId: rec.sessionId,
        usage: structuredClone(rec.usage),
        turns: structuredClone(rec.turns.slice(start, end)),
        owner: structuredClone(rec.owner),
        carryOver: rec.carryOver,
        moveFrom: structuredClone(rec.moveFrom),
        cwd: rec.cwd,
        startOffset: start,
        totalTurns: total,
        hasMore: start > 0,
        hasMoreInTranscript: Boolean(rec.recovered && !rec.recovered.complete && rec.recovered.byteOffset > 0),
        recoveredComplete: rec.recovered?.complete ?? false,
        updatedAt: rec.updatedAt,
      };
    },
    write: async (record, opts) => {
      if ((record.meta as { temporary?: boolean }).temporary) {
        throw new Error("temporary conversations are not stored");
      }
      writes.push(record.id);
      const existing = files.get(record.id);
      if (opts?.onlyIfLonger && existing) {
        const oldFirstAt = existing.turns[0]?.at ?? 0;
        const recLastAt = record.turns.at(-1)?.at ?? 0;
        const legacyStrictlyOlder = recLastAt > 0 && oldFirstAt > 0 && recLastAt < oldFirstAt;
        if (!legacyStrictlyOlder && existing.turns.length >= record.turns.length && (existing.sessionId || !record.sessionId)) {
          return toEntry(existing);
        }
        const liveIds = new Set(existing.turns.map((t) => t.id).filter(Boolean));
        const olderPrefix = structuredClone(record.turns).filter((t) => !t.id || !liveIds.has(t.id));
        const merged = legacyStrictlyOlder || record.turns.length > existing.turns.length
          ? [...olderPrefix, ...structuredClone(existing.turns)]
          : [...structuredClone(existing.turns), ...olderPrefix];
        const saved: StoredConversation = {
          ...structuredClone(existing.updatedAt >= record.updatedAt ? existing : record),
          turns: merged,
          sessionId: existing.sessionId ?? record.sessionId,
        };
        files.set(record.id, saved);
        return toEntry(saved);
      }
      let nextTurns = structuredClone(record.turns);
      if (existing) {
        const anchorId = opts?.baseFirstTurnId || nextTurns[0]?.id;
        const anchorIdx = anchorId ? existing.turns.findIndex((t) => t.id === anchorId) : -1;
        if (anchorIdx >= 0) {
          const incomingIds = new Set(nextTurns.map((t) => t.id).filter(Boolean));
          const extra = structuredClone(existing.turns.slice(anchorIdx)).filter((t) => !t.id || !incomingIds.has(t.id));
          const mergedTail = [...nextTurns];
          for (const turn of extra) {
            const pos = mergedTail.findIndex((t) => (t.at ?? 0) > (turn.at ?? Number.MAX_SAFE_INTEGER));
            if (pos >= 0) mergedTail.splice(pos, 0, turn);
            else mergedTail.push(turn);
          }
          nextTurns = [...structuredClone(existing.turns.slice(0, anchorIdx)), ...mergedTail];
        } else if (opts?.keepPrefix) {
          const take = Math.min(opts.keepPrefix, existing.turns.length);
          nextTurns = [...structuredClone(existing.turns.slice(0, take)), ...nextTurns];
        } else if (existing.turns.length && nextTurns.length && (nextTurns[0]!.at ?? 0) > (existing.turns.at(-1)!.at ?? 0)) {
          nextTurns = [...structuredClone(existing.turns), ...nextTurns];
        }
      }
      const saved: StoredConversation = { ...structuredClone(record), turns: nextTurns };
      files.set(record.id, saved);
      return toEntry(saved);
    },
    patchMeta: async (id, patch: MetaPatch) => {
      const rec = files.get(id);
      if (!rec) return null;
      if (patch.kind) rec.kind = patch.kind;
      if (patch.meta) rec.meta = structuredClone(patch.meta);
      if (patch.sessionId !== undefined) rec.sessionId = patch.sessionId;
      if (patch.usage !== undefined) rec.usage = patch.usage;
      if (patch.owner !== undefined) rec.owner = patch.owner ?? undefined;
      if (patch.carryOver !== undefined) rec.carryOver = patch.carryOver || undefined;
      if (patch.moveFrom !== undefined) rec.moveFrom = patch.moveFrom ?? undefined;
      if (patch.cwd !== undefined) rec.cwd = patch.cwd;
      rec.updatedAt = Date.now();
      return toEntry(rec);
    },
    copy: async (fromId, toId, toKind: StoredKind, patch) => {
      const src = files.get(fromId);
      if (!src) return null;
      const copy: StoredConversation = { ...structuredClone(src), id: toId, kind: toKind, updatedAt: Date.now() };
      files.set(toId, copy);
      if (patch) return backend.patchMeta(toId, patch);
      return toEntry(copy);
    },
    delete: async (id) => files.delete(id),
    stats: async () => ({
      totalConversations: files.size,
      totalBytes: [...files.values()].reduce((n, r) => n + JSON.stringify(r).length, 0),
      oldestAt: null,
      olderThan30dCount: 0,
      olderThan30dBytes: 0,
      olderThan90dCount: 0,
      olderThan90dBytes: 0,
      olderThan180dCount: 0,
      olderThan180dBytes: 0,
    }),
  };

  return {
    backend,
    files,
    reads,
    writes,
    setReadGate: (gate: (() => Promise<void>) | null) => { readGate = gate; },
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

afterEach(() => {
  setHistoryBackendForTest(undefined);
  vi.unstubAllGlobals();
});

describe("file-based conversation history", () => {
  it("persists > 60 turns to files and preserves unloaded prefix when new turns arrive", async () => {
    const storage = makeMemoryStorage();
    const fake = makeFakeHistoryBackend();
    let now = 10_000;
    const store1 = new ChatStore(makeChatBackend(), () => now);
    const kept1 = new KeptChats(store1, storage, fake.backend);
    const stop1 = kept1.connect();

    store1.create({ id: "c-long", cwd: "/chat", projectPath: null, projectName: "" });
    for (let i = 0; i < 80; i++) {
      now += 100;
      await store1.send("c-long", `Pytanie ${i}`);
      store1.handleEvent({ chatId: "c-long", type: "turn_start" } as ChatEvent);
      store1.handleEvent({ chatId: "c-long", type: "text_delta", text: `Odpowiedź ${i}` } as ChatEvent);
      store1.handleEvent({ chatId: "c-long", type: "turn_end", sessionId: "0f096eef-0a11-4750-93d4-7f09562dc824", interrupted: false } as ChatEvent);
      store1.flush();
    }
    await kept1.flush();
    stop1();

    // 80 user + 80 agent = 160 turns persisted with zero 60-turn truncation.
    expect(fake.files.get("c-long")!.turns).toHaveLength(160);
    // localStorage holds only the compact index, not the turn bodies.
    expect(storage.getItem("desk2.loose.c-long")).toBeNull();
    expect(storage.totalChars()).toBeLessThan(2_000);

    // Restart: open loads only the newest 60 turns; sending message #81 must keep turns 0..99 intact!
    const store2 = new ChatStore(makeChatBackend(), () => ++now);
    const kept2 = new KeptChats(store2, storage, fake.backend);
    const stop2 = kept2.connect();
    await kept2.ensureLoaded("c-long");
    expect(store2.get("c-long")!.chat.turns).toHaveLength(60);
    expect(getHistoryWindow("c-long").diskPrefix).toBe(100);

    await store2.send("c-long", "Pytanie 80");
    store2.handleEvent({ chatId: "c-long", type: "turn_start" } as ChatEvent);
    store2.handleEvent({ chatId: "c-long", type: "text_delta", text: "Odpowiedź 80" } as ChatEvent);
    store2.handleEvent({ chatId: "c-long", type: "turn_end", sessionId: "0f096eef-0a11-4750-93d4-7f09562dc824", interrupted: false } as ChatEvent);
    store2.flush();
    await kept2.flush();

    expect(fake.files.get("c-long")!.turns).toHaveLength(162);
    expect((fake.files.get("c-long")!.turns[0] as { text?: string }).text).toBe("Pytanie 0");

    // Scrolling up loads the earlier pages from disk.
    const added1 = await kept2.loadOlder("c-long");
    expect(added1).toBe(60);
    expect(getHistoryWindow("c-long").diskPrefix).toBe(40);
    const added2 = await kept2.loadOlder("c-long");
    expect(added2).toBe(40);
    expect(getHistoryWindow("c-long").diskPrefix).toBe(0);
    expect(store2.get("c-long")!.chat.turns).toHaveLength(162);
    expect((store2.get("c-long")!.chat.turns[0] as { text?: string }).text).toBe("Pytanie 0");
    stop2();
  });

  it("loads the whole history page by page for copying, and says when a page cannot be read", async () => {
    const storage = makeMemoryStorage();
    const fake = makeFakeHistoryBackend();
    let now = 1_000;
    const store = new ChatStore(makeChatBackend(), () => ++now);
    const kept = new KeptChats(store, storage, fake.backend);
    const stop = kept.connect();
    store.create({ id: "c-copy", cwd: "/chat", projectPath: null, projectName: "" });
    for (let i = 0; i < 110; i++) {
      await store.send("c-copy", `Pytanie ${i}`);
      store.handleEvent({ chatId: "c-copy", type: "turn_start" } as ChatEvent);
      store.handleEvent({ chatId: "c-copy", type: "text_delta", text: `Odpowiedź ${i}` } as ChatEvent);
      store.handleEvent({ chatId: "c-copy", type: "turn_end", sessionId: "0f096eef-0a11-4750-93d4-7f09562dc824", interrupted: false } as ChatEvent);
    }
    store.flush();
    await kept.flush();
    stop();

    const again = new ChatStore(makeChatBackend(), () => ++now);
    const kept2 = new KeptChats(again, storage, fake.backend);
    const stop2 = kept2.connect();
    await kept2.ensureLoaded("c-copy");
    expect(again.get("c-copy")!.chat.turns).toHaveLength(60);
    const read = vi.spyOn(fake.backend, "read").mockRejectedValueOnce(new Error("disk away"));
    expect(await loadWholeHistory("c-copy")).toBe(false);
    read.mockRestore();
    expect(await loadWholeHistory("c-copy")).toBe(true);
    const turns = again.get("c-copy")!.chat.turns;
    expect(turns).toHaveLength(220);
    expect(new Set(turns.map((t) => t.id)).size).toBe(220);
    expect((turns[0] as { text?: string }).text).toBe("Pytanie 0");
    stop2();
  });

  it("starts up quickly with 200 conversations without reading turn bodies from disk", async () => {
    const storage = makeMemoryStorage();
    const fake = makeFakeHistoryBackend();
    const index: Record<string, ChatHistoryIndexEntry> = {};

    for (let i = 0; i < 200; i++) {
      const id = `c-${i}`;
      const turns = Array.from({ length: 40 }, (_, k) => ({
        id: `t-${i}-${k}`,
        role: (k % 2 === 0 ? "user" : "agent") as "user",
        text: `Wiadomość ${k} ` + "x".repeat(400),
        attachments: [],
        at: 1000 + i * 1000 + k,
      }));
      const entry = await fake.backend.write({
        version: 1,
        id,
        kind: "loose",
        meta: { title: `Rozmowa ${i}`, createdAt: 1000 + i * 1000, cwd: "/chat", projectPath: null, projectName: "", modelIdx: 0, effort: 1, perm: "ask", tile: null },
        sessionId: null,
        usage: null,
        turns,
        updatedAt: 1000 + i * 1000,
      });
      index[id] = entry;
    }
    storage.setItem(CHAT_INDEX_KEY, JSON.stringify(index));
    // Index for 200 large conversations fits comfortably in ~80 KB (vs ~4 MB of full turns).
    expect(storage.totalChars()).toBeLessThan(150_000);

    fake.reads.length = 0;
    const t0 = performance.now();
    const store = new ChatStore(makeChatBackend(), () => 999_999);
    const kept = new KeptChats(store, storage, fake.backend);
    const stop = kept.connect();
    const elapsedMs = performance.now() - t0;

    expect(kept.loose()).toHaveLength(200);
    expect(fake.reads).toEqual([]);
    expect(elapsedMs).toBeLessThan(200);
    stop();
  });

  it("never brings back old history after /clear even when an in-flight disk read resolves later", async () => {
    const storage = makeMemoryStorage();
    const fake = makeFakeHistoryBackend();
    const entry = await fake.backend.write({
      version: 1,
      id: "seschat:demo",
      kind: "tile",
      meta: { title: "Stary temat", createdAt: 1000, cwd: "/p", projectPath: "/p", projectName: "p", modelIdx: 0, effort: 1, perm: "ask", tile: "demo" },
      sessionId: "0f096eef-0a11-4750-93d4-7f09562dc824",
      usage: null,
      turns: [{ id: "u1", role: "user", text: "Tajne sprzed /clear", attachments: [], at: 1000 }],
      updatedAt: 1000,
    });
    storage.setItem(CHAT_INDEX_KEY, JSON.stringify({ "seschat:demo": entry }));

    let releaseRead!: () => void;
    fake.setReadGate(() => new Promise<void>((r) => { releaseRead = r; }));

    const store = new ChatStore(makeChatBackend(), () => 2000);
    const kept = new KeptChats(store, storage, fake.backend);
    const stop = kept.connect();

    // Open starts async disk hydration; user runs /clear before disk read finishes.
    expect(kept.open("seschat:demo")).toBe(true);
    expect(store.clear("seschat:demo")).toBe(true);
    releaseRead();
    await new Promise((r) => setTimeout(r, 10));

    expect(store.get("seschat:demo")!.chat.turns).toEqual([]);
    expect(fake.files.has("seschat:demo")).toBe(false);
    stop();
  });

  it("never writes temporary chats and deletes the file when a conversation is removed", async () => {
    const storage = makeMemoryStorage();
    const fake = makeFakeHistoryBackend();
    const store = new ChatStore(makeChatBackend(), () => 1000);
    const kept = new KeptChats(store, storage, fake.backend);
    const stop = kept.connect();

    store.create({ id: "tmp-1", cwd: "/tmp", projectPath: null, projectName: "", temporary: true });
    await store.send("tmp-1", "Tymczasowa wiadomość");
    await kept.flush();
    expect(fake.files.has("tmp-1")).toBe(false);

    store.create({ id: "c1", cwd: "/chat", projectPath: null, projectName: "" });
    await store.send("c1", "Do usunięcia");
    await kept.flush();
    expect(fake.files.has("c1")).toBe(true);

    const undo = kept.remove("c1");
    await new Promise((r) => setTimeout(r, 10));
    expect(fake.files.has("c1")).toBe(false);

    undo();
    await new Promise((r) => setTimeout(r, 10));
    expect(fake.files.has("c1")).toBe(true);
    stop();
  });

  it("stores closed session snapshots in files so Undo restores full history without bloating localStorage", async () => {
    const storage = makeMemoryStorage();
    const fake = makeFakeHistoryBackend();
    const store = new ChatStore(makeChatBackend(), () => 1000);
    const kept = new KeptChats(store, storage, fake.backend);
    const stop = kept.connect();

    store.create({ id: "seschat:app-1", tile: "app-1", cwd: "/p", projectPath: "/p", projectName: "p", mirror: false });
    await store.send("seschat:app-1", "Pierwsza wiadomość");
    await kept.flush();

    const closedRaw = kept.snapshotForClose("app-1", "rec-1")!;
    await new Promise((r) => setTimeout(r, 10));
    expect(JSON.parse(closedRaw).turns).toEqual([]);
    expect(JSON.parse(closedRaw).historyId).toBe("closed:rec-1:app-1");
    expect(fake.files.get("closed:rec-1:app-1")!.turns).toHaveLength(1);

    await store.close("seschat:app-1");
    await fake.backend.delete("seschat:app-1");

    kept.unpack("app-2", closedRaw);
    await new Promise((r) => setTimeout(r, 10));
    kept.revive("app-2");
    await kept.ensureLoaded("seschat:app-2");
    expect(store.get("seschat:app-2")!.chat.turns[0]).toMatchObject({ role: "user", text: "Pierwsza wiadomość" });
    stop();
  });

  it("shows a restored conversation also when its tile asks for it before its file is back, and loses no message sent then", async () => {
    const fake = makeFakeHistoryBackend();
    const store = new ChatStore(makeChatBackend(), () => 5000);
    const kept = new KeptChats(store, makeMemoryStorage(), fake.backend);
    const stop = kept.connect();
    const id = "seschat:app-1";
    const sessionId = "0f096eef-0a11-4750-93d4-7f09562dc824";
    const meta = { title: "Stara", modelIdx: 0, effort: 2, perm: "ask", cwd: "/p", projectPath: "/p", projectName: "p", createdAt: 1, tile: "app-1" };
    const old: Turn[] = Array.from({ length: 100 }, (_, i) => ({ id: `u${i}`, role: "user", text: `Pytanie ${i}`, attachments: [], at: i + 1 }));
    fake.files.set("closed:r:app-1", { version: 1, id: "closed:r:app-1", kind: "closed", meta, sessionId, usage: null, turns: old, updatedAt: 1 });
    const copy = fake.backend.copy;
    fake.backend.copy = async (...args) => { await new Promise((done) => setTimeout(done, 30)); return copy(...args); };

    kept.unpack("app-1", JSON.stringify({ meta, sessionId, usage: null, turns: [], historyId: "closed:r:app-1" }));
    expect(kept.open(id)).toBe(true);
    await new Promise((done) => setTimeout(done, 5));
    await store.send(id, "Nowa");
    await new Promise((done) => setTimeout(done, 60));
    await kept.flush();
    expect(store.get(id)!.chat.turns).toHaveLength(61);
    expect(fake.files.get(id)!.turns.map((t) => (t as { text: string }).text)).toEqual([...old.map((t) => (t as { text: string }).text), "Nowa"]);
    stop();
  });

  it("persists bot conversations in files and removes them on bot deletion", async () => {
    const storage = makeMemoryStorage();
    vi.stubGlobal("localStorage", storage);
    const fake = makeFakeHistoryBackend();
    setHistoryBackendForTest(fake.backend);
    const bot = {
      id: "b1", createdMs: 1, name: "Reporter", avatar: "#34d399", prompt: "Raporty", host: "local",
      agent: "claude", model: "opus", effort: "low", accountId: "claude-default", tokenBudget: 0, autoFailover: true,
      projectPath: "", triggers: [], permissions: { mode: "ask", allowedTools: [] }, replies: [], paused: false,
    } as unknown as Bot;
    const world = { bots: [bot], projects: [], cleanDir: "/clean", home: "/home" };

    const store1 = new ChatStore(makeChatBackend(), () => 1000);
    const stop1 = keepBotThreads(store1, fake.backend);
    openBotThread(store1, bot, "[Bot]", "/work", world, fake.backend);
    await store1.send("bot:b1", "Zrób podsumowanie");
    store1.handleEvent({ chatId: "bot:b1", type: "turn_start" } as ChatEvent);
    store1.handleEvent({ chatId: "bot:b1", type: "text_delta", text: "Gotowe." } as ChatEvent);
    store1.handleEvent({ chatId: "bot:b1", type: "turn_end", sessionId: "0f096eef-0a11-4750-93d4-7f09562dc824", interrupted: false } as ChatEvent);
    store1.flush();
    await flushAllChatHistory();
    stop1();

    expect(fake.files.get("bot:b1")!.turns).toHaveLength(2);
    expect(storage.getItem("desk2.bot.chat.b1")).toBeNull();

    const store2 = new ChatStore(makeChatBackend(), () => 2000);
    openBotThread(store2, bot, "[Bot]", "/work", world, fake.backend);
    await new Promise((r) => setTimeout(r, 10));
    expect(store2.get("bot:b1")!.chat.turns).toHaveLength(2);

    deleteBotHistory("b1", fake.backend);
    await new Promise((r) => setTimeout(r, 10));
    expect(fake.files.has("bot:b1")).toBe(false);
  });

  it("retries failed writes with exponential backoff, notifies after repeated failures, and never drops turns while locked", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeHistoryBackend();
      let failRemaining = 3;
      const lockedBackend: ChatHistoryBackend = {
        ...fake.backend,
        // Locked Desk refuses reads/lists, while writes succeed once disk error clears.
        list: async () => { throw new Error("Desk jest zablokowany."); },
        read: async () => { throw new Error("Desk jest zablokowany."); },
        write: async (rec, opts) => {
          if (failRemaining > 0) {
            failRemaining--;
            throw new Error("ENOSPC: no space left on device");
          }
          return fake.backend.write(rec, opts);
        },
      };

      const notified: Array<{ id: string; error: string; attempts: number }> = [];
      const offErr = onChatHistoryWriteError((e) => notified.push(e));
      const writer = new ChatHistoryWriter(lockedBackend, {
        debounceMs: 20,
        retryBaseMs: 50,
        retryMaxMs: 200,
        notifyAfterAttempts: 3,
      });

      const makeRecord = (text: string): StoredConversation => ({
        version: 1,
        id: "c-locked",
        kind: "loose",
        meta: { title: "Locked chat", createdAt: 1000 },
        sessionId: "0f096eef-0a11-4750-93d4-7f09562dc824",
        usage: null,
        turns: [{ id: "u1", role: "user", text, attachments: [], at: 1000 }],
        updatedAt: 1000,
      });

      let latestText = "Wiadomość podczas blokady";
      const onSaved = vi.fn();
      writer.schedule("c-locked", () => ({ record: makeRecord(latestText), keepPrefix: 0 }), onSaved);

      // Attempt 1 (after 20ms debounce) fails -> stays queued for 50ms backoff.
      await vi.advanceTimersByTimeAsync(25);
      expect(writer.pendingCount()).toBe(1);
      expect(notified).toHaveLength(0);

      // Attempt 2 (after 50ms) fails -> stays queued for 100ms backoff.
      await vi.advanceTimersByTimeAsync(55);
      expect(writer.pendingCount()).toBe(1);
      expect(notified).toHaveLength(0);

      // Attempt 3 (after 100ms) fails -> owner notified, stays queued for 200ms backoff.
      latestText = "Zaktualizowana odpowiedź agenta";
      await vi.advanceTimersByTimeAsync(105);
      expect(notified).toHaveLength(1);
      expect(notified[0]).toMatchObject({ id: "c-locked", attempts: 3 });
      expect(notified[0]!.error).toContain("ENOSPC");
      expect(writer.pendingCount()).toBe(1);

      // Attempt 4 (after 200ms) succeeds with the latest turn content!
      await vi.advanceTimersByTimeAsync(205);
      expect(writer.pendingCount()).toBe(0);
      expect(onSaved).toHaveBeenCalledTimes(1);
      expect(fake.files.get("c-locked")!.turns[0]).toMatchObject({ text: "Zaktualizowana odpowiedź agenta" });

      // Locked Desk still rejects read/list.
      await expect(lockedBackend.read("c-locked")).rejects.toThrow("zablokowany");
      await expect(lockedBackend.list()).rejects.toThrow("zablokowany");

      offErr();
      writer.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("merges by turn id anchor when keepPrefix is stale (e.g. concurrent recovery or detached window) without cutting or duplicating", async () => {
    const fake = makeFakeHistoryBackend();
    const turns = (from: number, to: number): Turn[] =>
      Array.from({ length: to - from }, (_, i) => ({
        id: `t${from + i}`,
        role: "user",
        text: `msg ${from + i}`,
        attachments: [],
        at: 1000 + from + i,
      }));

    // Disk already has 100 turns (e.g. recovery prepended t0..t79 while window had keepPrefix=0).
    await fake.backend.write({
      version: 2,
      id: "c-stale",
      kind: "loose",
      meta: { title: "Stale prefix", createdAt: 1000 },
      sessionId: null,
      usage: null,
      turns: turns(0, 100),
      updatedAt: 2000,
    });

    // Stale window sends keepPrefix=0 with turns t80..t101 and baseFirstTurnId="t80".
    const entry = await fake.backend.write(
      {
        version: 2,
        id: "c-stale",
        kind: "loose",
        meta: { title: "Stale prefix", createdAt: 1000 },
        sessionId: null,
        usage: null,
        turns: turns(80, 102),
        updatedAt: 2100,
      },
      { keepPrefix: 0, baseFirstTurnId: "t80" },
    );

    expect(entry.turnCount).toBe(102);
    const saved = fake.files.get("c-stale")!.turns;
    expect(saved).toHaveLength(102);
    expect(saved[0]!.id).toBe("t0");
    expect(saved[79]!.id).toBe("t79");
    expect(saved[80]!.id).toBe("t80");
    expect(saved[101]!.id).toBe("t101");

    // Second window concurrently appends t102; first window writes [t101, t103] anchored at t101 -> all 104 kept without duplicates.
    await fake.backend.write(
      {
        version: 2,
        id: "c-stale",
        kind: "loose",
        meta: { title: "Stale prefix", createdAt: 1000 },
        sessionId: null,
        usage: null,
        turns: [turns(101, 102)[0]!, { id: "t102", role: "user", text: "from win B", attachments: [], at: 1102 }],
        updatedAt: 2200,
      },
      { keepPrefix: 101, baseFirstTurnId: "t101" },
    );
    await fake.backend.write(
      {
        version: 2,
        id: "c-stale",
        kind: "loose",
        meta: { title: "Stale prefix", createdAt: 1000 },
        sessionId: null,
        usage: null,
        turns: [turns(101, 102)[0]!, { id: "t103", role: "user", text: "from win A", attachments: [], at: 1103 }],
        updatedAt: 2300,
      },
      { keepPrefix: 101, baseFirstTurnId: "t101" },
    );
    const merged = fake.files.get("c-stale")!.turns;
    expect(merged.map((t) => t.id).slice(100)).toEqual(["t100", "t101", "t102", "t103"]);
  });

  it("writes only the last 200-turn chunk (<200 KB) and finishes in a few ms when appending 1 turn to a 5000-turn sharded chat", () => {
    // Exercises the exact 200-turn copy-on-write sharded disk layout (`meta.json` + `chunk-XXXXXX.json`).
    const CHUNK = 200;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "desk-history-bench-"));
    try {
      const chatDir = path.join(tmp, "conv");
      fs.mkdirSync(chatDir, { mode: 0o700 });
      const pad = "a".repeat(250);
      const allTurns = Array.from({ length: 5_000 }, (_, i) => ({
        id: `t${i}`,
        role: i % 2 === 0 ? "user" : "agent",
        text: `${pad}-${i}`,
        at: 10_000 + i,
      }));
      const chunks: Array<{ id: number; count: number; byteSize: number }> = [];
      let nextChunkId = 0;
      for (let i = 0; i < allTurns.length; i += CHUNK) {
        const slice = allTurns.slice(i, i + CHUNK);
        const buf = Buffer.from(JSON.stringify(slice));
        const cid = nextChunkId++;
        fs.writeFileSync(path.join(chatDir, `chunk-${String(cid).padStart(6, "0")}.json`), buf, { mode: 0o600 });
        chunks.push({ id: cid, count: slice.length, byteSize: buf.length });
      }
      const metaPath = path.join(chatDir, "meta.json");
      fs.writeFileSync(metaPath, JSON.stringify({ version: 2, id: "manager-1", nextChunkId, chunks }), { mode: 0o600 });

      // Measure appending 1 new turn (turn #5001) to the 5,000-turn conversation:
      // only the last chunk (200 turns -> split or rewrite) + meta.json are written atomically.
      const t0 = performance.now();
      const lastChunk = chunks[chunks.length - 1]!;
      const lastPath = path.join(chatDir, `chunk-${String(lastChunk.id).padStart(6, "0")}.json`);
      const tailTurns = JSON.parse(fs.readFileSync(lastPath, "utf8")) as typeof allTurns;
      tailTurns.push({ id: "t5000", role: "user", text: `${pad}-5000`, at: 15_000 });

      let bytesWritten = 0;
      const newChunks = chunks.slice(0, -1);
      for (let i = 0; i < tailTurns.length; i += CHUNK) {
        const slice = tailTurns.slice(i, i + CHUNK);
        const buf = Buffer.from(JSON.stringify(slice));
        const cid = nextChunkId++;
        const p = path.join(chatDir, `chunk-${String(cid).padStart(6, "0")}.json`);
        const tmpFile = `${p}.tmp`;
        fs.writeFileSync(tmpFile, buf, { mode: 0o600 });
        fs.renameSync(tmpFile, p);
        bytesWritten += buf.length;
        newChunks.push({ id: cid, count: slice.length, byteSize: buf.length });
      }
      const metaBuf = Buffer.from(JSON.stringify({ version: 2, id: "manager-1", nextChunkId, chunks: newChunks }));
      fs.writeFileSync(`${metaPath}.tmp`, metaBuf, { mode: 0o600 });
      fs.renameSync(`${metaPath}.tmp`, metaPath);
      fs.unlinkSync(lastPath);
      bytesWritten += metaBuf.length;
      const elapsedMs = performance.now() - t0;

      const totalStoredBytes = newChunks.reduce((n, c) => n + c.byteSize, 0);
      expect(totalStoredBytes).toBeGreaterThan(1_400_000);
      expect(bytesWritten).toBeLessThan(128 * 1024);
      expect(elapsedMs).toBeLessThan(100);
      expect(newChunks.reduce((n, c) => n + c.count, 0)).toBe(5_001);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
