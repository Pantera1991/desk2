import { BOT_STORAGE_PREFIX, botThreadId } from "./botThread";
import {
  upsertLocalIndex,
  type ChatHistoryBackend,
  type ChatHistoryIndexEntry,
  type StoredConversation,
  type StoredKind,
} from "./chatHistory";
import type { ChatUsage, Turn } from "./chatModel";
import type { SessionOwner } from "./chatStore";
import { LOOSE_STORAGE_PREFIX, keptTurns } from "./keptChats";

type MigrationStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

export interface MigrationReport {
  migrated: number;
  skipped: number;
  failed: number;
  remaining: number;
}

interface LegacyLoose {
  meta?: Record<string, unknown>;
  sessionId?: unknown;
  usage?: unknown;
  turns?: unknown;
  owner?: SessionOwner;
  carryOver?: unknown;
  moveFrom?: { from?: string };
}

interface LegacyBot {
  sessionId?: unknown;
  turns?: unknown;
  owner?: SessionOwner;
  cwd?: unknown;
  carryOver?: unknown;
  moveFrom?: { from?: string };
}

function listLegacyKeys(storage: MigrationStorage): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key) continue;
    if (key.startsWith(LOOSE_STORAGE_PREFIX) || key.startsWith(BOT_STORAGE_PREFIX)) {
      keys.push(key);
    }
  }
  return keys;
}

function parseLegacyKey(key: string, raw: string): StoredConversation | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;

  if (key.startsWith(LOOSE_STORAGE_PREFIX)) {
    const id = key.slice(LOOSE_STORAGE_PREFIX.length);
    const v = parsed as LegacyLoose;
    if (!id || !v.meta || typeof v.meta !== "object" || !Array.isArray(v.turns)) return null;
    if ((v.meta as { temporary?: unknown }).temporary === true) return null;
    const turns = keptTurns(v.turns as Turn[]);
    const tile = typeof v.meta.tile === "string" && v.meta.tile ? v.meta.tile : null;
    const kind: StoredKind = tile ? "tile" : "loose";
    const createdAt = typeof v.meta.createdAt === "number" ? v.meta.createdAt : Date.now();
    const updatedAt = turns.at(-1)?.at ?? createdAt;
    return {
      version: 1,
      id,
      kind,
      meta: v.meta,
      sessionId: typeof v.sessionId === "string" && v.sessionId ? v.sessionId : null,
      usage: v.usage && typeof v.usage === "object" ? (v.usage as ChatUsage) : null,
      turns,
      ...(v.owner && typeof v.owner.agent === "string" && { owner: v.owner }),
      ...(v.carryOver === true && { carryOver: true }),
      ...(v.moveFrom && typeof v.moveFrom === "object" && { moveFrom: { from: typeof v.moveFrom.from === "string" ? v.moveFrom.from : undefined } }),
      updatedAt,
    };
  }

  if (key.startsWith(BOT_STORAGE_PREFIX)) {
    const botId = key.slice(BOT_STORAGE_PREFIX.length);
    const v = parsed as LegacyBot;
    if (!botId || !Array.isArray(v.turns)) return null;
    const turns = keptTurns(v.turns as Turn[]);
    const cwd = typeof v.cwd === "string" && v.cwd ? v.cwd : undefined;
    const createdAt = turns[0]?.at ?? Date.now();
    const updatedAt = turns.at(-1)?.at ?? createdAt;
    return {
      version: 1,
      id: botThreadId(botId),
      kind: "bot",
      meta: { title: "", createdAt, ...(cwd ? { cwd } : {}) },
      sessionId: typeof v.sessionId === "string" && v.sessionId ? v.sessionId : null,
      usage: null,
      turns,
      ...(v.owner && typeof v.owner.agent === "string" && { owner: v.owner }),
      ...(v.carryOver === true && { carryOver: true }),
      ...(v.moveFrom && typeof v.moveFrom === "object" && { moveFrom: { from: typeof v.moveFrom.from === "string" ? v.moveFrom.from : undefined } }),
      ...(cwd && { cwd }),
      updatedAt,
    };
  }

  return null;
}

const yieldTick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const activeMigrations = new WeakMap<object, Promise<MigrationReport>>();

/**
 * Migrates legacy `localStorage` conversation entries (`desk2.loose.*` and `desk2.bot.chat.*`)
 * into per-conversation files on disk.
 *
 * Safety guarantees:
 * - Concurrent invocations against the same storage share one in-flight run so parallel
 *   effects or StrictMode double-mounts never race or double-write.
 * - Each file is written atomically and read back from disk (`verify: true`) before its
 *   `localStorage` key is removed.
 * - `onlyIfLonger: true` ensures an interrupted run that already wrote a file (or a newer
 *   disk file) is never downgraded on retry.
 * - Any interruption or write/lock error leaves remaining `localStorage` keys intact so the
 *   next launch finishes the migration with zero data loss.
 */
export function migrateLegacyChatStorage(opts: {
  storage: MigrationStorage | null;
  backend: ChatHistoryBackend | null;
  onMigrated?: (entry: ChatHistoryIndexEntry) => void;
  isCancelled?: () => boolean;
  yieldEvery?: number;
}): Promise<MigrationReport> {
  const { storage, backend, onMigrated, isCancelled, yieldEvery = 10 } = opts;
  if (!storage || !backend) return Promise.resolve({ migrated: 0, skipped: 0, failed: 0, remaining: 0 });

  const existing = activeMigrations.get(storage);
  if (existing) return existing;

  const run = (async (): Promise<MigrationReport> => {
    const keys = listLegacyKeys(storage);
    if (!keys.length) return { migrated: 0, skipped: 0, failed: 0, remaining: 0 };

    let migrated = 0;
    let skipped = 0;
    let failed = 0;

    for (let i = 0; i < keys.length; i++) {
      if (isCancelled?.()) break;
      const key = keys[i]!;
      const raw = storage.getItem(key);
      if (raw === null) continue;
      const record = parseLegacyKey(key, raw);
      if (!record) {
        skipped++;
        continue;
      }
      try {
        const entry = await backend.write(record, { verify: true, onlyIfLonger: true });
        // Verify readback matched the conversation id before deleting legacy localStorage copy.
        if (!entry || entry.id !== record.id) {
          failed++;
          continue;
        }
        upsertLocalIndex(storage, entry);
        onMigrated?.(entry);
        storage.removeItem(key);
        migrated++;
      } catch (e) {
        failed++;
        if (/zablokowany|is locked/i.test(String(e))) break;
      }
      if (yieldEvery > 0 && (i + 1) % yieldEvery === 0) {
        await yieldTick();
      }
    }

    return {
      migrated,
      skipped,
      failed,
      remaining: listLegacyKeys(storage).length,
    };
  })();

  activeMigrations.set(storage, run);
  void run.finally(() => {
    if (activeMigrations.get(storage) === run) activeMigrations.delete(storage);
  });
  return run;
}
