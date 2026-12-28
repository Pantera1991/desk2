import { describe, expect, it, vi } from "vitest";
import { makeFakeHistoryBackend } from "./chatHistory.test";
import { readLocalIndex } from "./chatHistory";
import { migrateLegacyChatStorage } from "./chatHistoryMigration";
import { ChatStore, type ChatBackend } from "./chatStore";
import { ClosedRecords } from "./closedProjects";
import { KeptChats } from "./keptChats";

function makeStorage() {
  const data = new Map<string, string>();
  return {
    data,
    get length() { return data.size; },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    removeItem: (k: string) => void data.delete(k),
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

function legacyLoose(title: string, sessionId: string | null, turnsCount: number, tile: string | null = null) {
  return JSON.stringify({
    meta: { title, createdAt: 1000, cwd: "/p", projectPath: tile ? "/p" : null, projectName: tile ? "p" : "", modelIdx: 0, effort: 1, perm: "ask", tile },
    sessionId,
    usage: null,
    turns: Array.from({ length: turnsCount }, (_, i) => ({
      id: `u${i}`,
      role: "user",
      text: `${title} msg ${i}`,
      attachments: [],
      at: 1000 + i,
    })),
  });
}

function legacyBot(sessionId: string | null, turnsCount: number) {
  return JSON.stringify({
    sessionId,
    cwd: "/bot-work",
    turns: Array.from({ length: turnsCount }, (_, i) => ({
      id: `b${i}`,
      role: "user",
      text: `Bot msg ${i}`,
      attachments: [],
      at: 2000 + i,
    })),
  });
}

describe("migrateLegacyChatStorage", () => {
  it("migrates loose, tile, and bot conversations with verify=true and removes legacy keys only after verification", async () => {
    const storage = makeStorage();
    storage.setItem("desk2.loose.c1", legacyLoose("Rozmowa 1", "0f096eef-0a11-4750-93d4-7f09562dc824", 4));
    storage.setItem("desk2.loose.seschat:app-1", legacyLoose("Kafelek 1", "18f4a809-bf1a-49c3-b7a3-ccbc13fbcd9f", 6, "app-1"));
    storage.setItem("desk2.bot.chat.bot-1", legacyBot("e873f5be-20e1-435c-b644-bacf67a3fb73", 3));

    const fake = makeFakeHistoryBackend();
    const writeSpy = vi.spyOn(fake.backend, "write");

    const report = await migrateLegacyChatStorage({ storage, backend: fake.backend, yieldEvery: 2 });
    expect(report).toEqual({ migrated: 3, skipped: 0, failed: 0, remaining: 0 });
    expect(writeSpy).toHaveBeenCalledTimes(3);
    for (const call of writeSpy.mock.calls) {
      expect(call[1]).toEqual({ verify: true, onlyIfLonger: true });
    }

    expect(storage.getItem("desk2.loose.c1")).toBeNull();
    expect(storage.getItem("desk2.loose.seschat:app-1")).toBeNull();
    expect(storage.getItem("desk2.bot.chat.bot-1")).toBeNull();

    expect(fake.files.get("c1")!.turns).toHaveLength(4);
    expect(fake.files.get("seschat:app-1")!.turns).toHaveLength(6);
    expect(fake.files.get("bot:bot-1")!.turns).toHaveLength(3);

    const index = readLocalIndex(storage);
    expect([...index.keys()].sort()).toEqual(["bot:bot-1", "c1", "seschat:app-1"]);
  });

  it("loses nothing when interrupted mid-way and finishes cleanly on the next launch", async () => {
    const storage = makeStorage();
    for (let i = 0; i < 5; i++) {
      storage.setItem(`desk2.loose.c${i}`, legacyLoose(`Chat ${i}`, null, 2 + i));
    }

    const fake = makeFakeHistoryBackend();
    let migratedCount = 0;
    const first = await migrateLegacyChatStorage({
      storage,
      backend: fake.backend,
      isCancelled: () => migratedCount >= 2,
      onMigrated: () => { migratedCount++; },
    });

    expect(first.migrated).toBe(2);
    expect(first.remaining).toBe(3);
    expect(fake.files.size).toBe(2);

    // Second launch completes the remaining 3 with zero loss.
    const second = await migrateLegacyChatStorage({ storage, backend: fake.backend });
    expect(second).toEqual({ migrated: 3, skipped: 0, failed: 0, remaining: 0 });
    expect(fake.files.size).toBe(5);
    for (let i = 0; i < 5; i++) {
      expect(fake.files.get(`c${i}`)!.turns).toHaveLength(2 + i);
    }
  });

  it("keeps the legacy localStorage entry intact when write or readback verification fails", async () => {
    const storage = makeStorage();
    const raw = legacyLoose("Ważna rozmowa", null, 5);
    storage.setItem("desk2.loose.c1", raw);

    const fake = makeFakeHistoryBackend();
    vi.spyOn(fake.backend, "write").mockRejectedValueOnce(new Error("verification failed: content mismatch"));

    const report = await migrateLegacyChatStorage({ storage, backend: fake.backend });
    expect(report).toEqual({ migrated: 0, skipped: 0, failed: 1, remaining: 1 });
    expect(storage.getItem("desk2.loose.c1")).toBe(raw);
  });

  it("does not overwrite a longer file already written before an earlier crash before removeItem", async () => {
    const storage = makeStorage();
    storage.setItem("desk2.loose.c1", legacyLoose("Stara krótsza", "0f096eef-0a11-4750-93d4-7f09562dc824", 3));

    const fake = makeFakeHistoryBackend();
    await fake.backend.write({
      version: 1,
      id: "c1",
      kind: "loose",
      meta: { title: "Nowsza pełna", createdAt: 1000, tile: null },
      sessionId: "0f096eef-0a11-4750-93d4-7f09562dc824",
      usage: null,
      turns: Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, role: "user", text: `m${i}`, attachments: [], at: 1000 + i })),
      updatedAt: 5000,
    });

    const report = await migrateLegacyChatStorage({ storage, backend: fake.backend });
    expect(report).toEqual({ migrated: 1, skipped: 0, failed: 0, remaining: 0 });
    expect(fake.files.get("c1")!.turns).toHaveLength(20);
    expect(storage.getItem("desk2.loose.c1")).toBeNull();
  });

  it("remains safe if an older Desk version reads post-migration localStorage", async () => {
    const storage = makeStorage();
    storage.setItem("desk2.loose.c1", legacyLoose("Rozmowa 1", "0f096eef-0a11-4750-93d4-7f09562dc824", 3));
    storage.setItem("desk2.loose-open", JSON.stringify(["c1"]));
    storage.setItem("desk2.closed", JSON.stringify([
      {
        id: "r1",
        at: 1000,
        kind: "session",
        name: "demo",
        path: "/p",
        sessions: [{ info: { slug: "demo-1", path: "/p", agent: "claude", instance: 1 }, title: "demo", manager: false, view: "chat", children: [], chat: JSON.stringify({ meta: { title: "demo", createdAt: 1000 }, sessionId: "s1", usage: null, turns: [], historyId: "closed:r1:demo-1" }), queue: [] }],
        layout: {},
      },
    ]));

    const fake = makeFakeHistoryBackend();
    await migrateLegacyChatStorage({ storage, backend: fake.backend });

    // Simulate older Desk without file backend reading the migrated localStorage: must not throw.
    const backend: ChatBackend = { start: vi.fn(), send: vi.fn(), interrupt: vi.fn(), answer: vi.fn(), close: vi.fn() };
    const oldStore = new ChatStore(backend);
    const oldKept = new KeptChats(oldStore, storage, null);
    expect(() => oldKept.connect()).not.toThrow();
    expect(() => new ClosedRecords(storage).list()).not.toThrow();
    expect(new ClosedRecords(storage).list()).toHaveLength(1);
  });

  it("deduplicates two concurrent migration calls against the same storage so nothing races or double-writes", async () => {
    const storage = makeStorage();
    storage.setItem("desk2.loose.c1", legacyLoose("Chat 1", null, 4));
    storage.setItem("desk2.loose.c2", legacyLoose("Chat 2", null, 5));

    const fake = makeFakeHistoryBackend();
    const writeSpy = vi.spyOn(fake.backend, "write").mockImplementation(async (rec, opts) => {
      await new Promise((r) => setTimeout(r, 10));
      return makeFakeWrite(fake, rec, opts);
    });

    function makeFakeWrite(
      f: ReturnType<typeof makeFakeHistoryBackend>,
      rec: Parameters<typeof f.backend.write>[0],
      opts: Parameters<typeof f.backend.write>[1],
    ) {
      f.files.set(rec.id, structuredClone(rec));
      return {
        id: rec.id,
        kind: rec.kind,
        meta: rec.meta,
        sessionId: rec.sessionId,
        usage: rec.usage,
        at: rec.turns.at(-1)?.at ?? rec.updatedAt,
        turnCount: rec.turns.length,
        byteSize: JSON.stringify(rec).length,
        updatedAt: rec.updatedAt,
      };
    }

    const [r1, r2] = await Promise.all([
      migrateLegacyChatStorage({ storage, backend: fake.backend }),
      migrateLegacyChatStorage({ storage, backend: fake.backend }),
    ]);

    expect(r1).toEqual({ migrated: 2, skipped: 0, failed: 0, remaining: 0 });
    expect(r2).toEqual(r1);
    expect(writeSpy).toHaveBeenCalledTimes(2);
    expect(storage.getItem("desk2.loose.c1")).toBeNull();
    expect(storage.getItem("desk2.loose.c2")).toBeNull();
  });
});
