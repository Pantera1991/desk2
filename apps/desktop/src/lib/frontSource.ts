import { useSyncExternalStore } from "react";
import {
  applyFrontEvents,
  hydrateFrontSnapshot,
  selectOpenProblems,
  setProblemKept,
  type FrontEvent,
  type FrontPhase,
  type FrontProblem,
  type FrontSnapshot,
  type FrontStoreState,
} from "@desk2/protocol";
import { api, type FrontMeta } from "./api";

export interface FrontQueueInfo {
  queued: boolean;
  reason: string;
}

/**
 * Narrow data source interface for Front ("Ekrany").
 * Wired to `api.ts` once the Rust core commits land; tests and demos inject their own source.
 */
export interface FrontDataSource {
  /** Returns the project's FrontSnapshot if it has a recognized web front, or null otherwise. */
  snapshot(projectPath: string): Promise<FrontSnapshot | null>;
  /** Subscribes to ordered FrontEvent batches for a project. Returns an unsubscribe callback. */
  subscribe(projectPath: string, onEvents: (events: readonly FrontEvent[]) => void): () => void;
  /** Resolves an image URL strictly by shot.name (never view.id). */
  getShotUrl(projectPath: string, shotName: string, opts?: { thumb?: boolean }): string;
  /** Optional async image loader (for lazy loading + object URL release on eviction). */
  loadShotUrl?(projectPath: string, shotName: string, opts?: { thumb?: boolean }): Promise<string>;
  /** Commands. Throw an Error with a user-readable message on failure. */
  allowAndStart(projectPath: string): Promise<void>;
  startCheck(projectPath: string, scope?: "map" | "all" | "changed"): Promise<void>;
  stopCheck(projectPath: string): Promise<void>;
  fixProblem(projectPath: string, problemId: string): Promise<void>;
  fixAll(projectPath: string, problemIds: string[]): Promise<void>;
  keepProblem(projectPath: string, problemId: string): Promise<void>;
  undoKeep(projectPath: string, problemId: string): Promise<void>;
  askAgentStart(projectPath: string): Promise<void>;
  prepareSampleData(projectPath: string): Promise<void>;
  switchAccount(projectPath: string): Promise<void>;
  /** Optional queue status for the "Gotowe" card (honest queued state + why). */
  getQueueInfo?(projectPath: string): FrontQueueInfo | null;
  /** Optional list of problems fixed automatically before "Gotowe". */
  getAutoFixedBeforeDone?(projectPath: string): FrontProblem[];
}

export interface FrontProjectEntry {
  status: "idle" | "loading" | "none" | "ready";
  state: FrontStoreState | null;
  queue: FrontQueueInfo | null;
  autoFixed: FrontProblem[];
}

export interface FrontHeaderSummary {
  hasFront: boolean;
  openCount: number;
  phase: FrontPhase | null;
  isRunning: boolean;
  isClean: boolean;
  hasFailed: boolean;
}

const EMPTY_ENTRY: FrontProjectEntry = {
  status: "idle",
  state: null,
  queue: null,
  autoFixed: [],
};

const EMPTY_SUMMARY: FrontHeaderSummary = {
  hasFront: false,
  openCount: 0,
  phase: null,
  isRunning: false,
  isClean: false,
  hasFailed: false,
};

function computeSummary(entry: FrontProjectEntry): FrontHeaderSummary {
  const s = entry.state;
  if (entry.status !== "ready" || !s) return EMPTY_SUMMARY;
  const openCount = selectOpenProblems(s).length;
  const phase = s.run?.phase ?? null;
  const isRunning = phase === "starting" || phase === "mapping" || phase === "checking";
  const hasFailed = phase === "failed";
  const isClean = phase === "done" && openCount === 0 && s.viewOrder.length > 0;
  return { hasFront: true, openCount, phase, isRunning, isClean, hasFailed };
}

function sameSummary(a: FrontHeaderSummary, b: FrontHeaderSummary): boolean {
  return (
    a.hasFront === b.hasFront &&
    a.openCount === b.openCount &&
    a.phase === b.phase &&
    a.isRunning === b.isRunning &&
    a.isClean === b.isClean &&
    a.hasFailed === b.hasFailed
  );
}

/**
 * Default live source backed by Tauri commands & `front://event` stream in `api.ts`.
 * Outside Tauri (or for projects without a recognized front), `frontState` returns `null`,
 * so Sessions renders completely unchanged.
 */
const metaByProject = new Map<string, FrontMeta>();

const API_FRONT_SOURCE: FrontDataSource = {
  async snapshot(projectPath) {
    const env = await api.frontState(projectPath);
    if (!env) {
      metaByProject.delete(projectPath);
      return null;
    }
    metaByProject.set(projectPath, env.meta);
    return env.snapshot;
  },
  subscribe(projectPath, onEvents) {
    let alive = true;
    let off: (() => void) | null = null;
    void api
      .onFrontEvent((batch) => {
        if (!alive || batch.root !== projectPath) return;
        if (batch.meta) metaByProject.set(projectPath, batch.meta);
        if (batch.events.length > 0) onEvents(batch.events);
      })
      .then((unsub) => {
        if (alive) off = unsub;
        else unsub();
      })
      .catch(() => {});
    return () => {
      alive = false;
      off?.();
    };
  },
  getShotUrl(_projectPath, shotName) {
    return shotName;
  },
  async loadShotUrl(projectPath, shotName, opts) {
    const url = await api.frontShot(projectPath, shotName, Boolean(opts?.thumb));
    return url ?? "";
  },
  async allowAndStart(projectPath) {
    const env = await api.frontAllow(projectPath, null, true);
    if (env) {
      metaByProject.set(projectPath, env.meta);
      getFrontStore(projectPath).hydrate(env.snapshot);
    }
  },
  async startCheck(projectPath, scope = "all") {
    const env = await api.frontRun(projectPath, scope);
    if (env) {
      metaByProject.set(projectPath, env.meta);
      getFrontStore(projectPath).hydrate(env.snapshot);
    }
  },
  async stopCheck(projectPath) {
    await api.frontStop(projectPath);
  },
  async fixProblem(projectPath, problemId) {
    await api.frontFix(projectPath, [problemId]);
  },
  async fixAll(projectPath, problemIds) {
    await api.frontFix(projectPath, problemIds);
  },
  async keepProblem(projectPath, problemId) {
    const env = await api.frontKeep(projectPath, problemId, true);
    if (env) {
      metaByProject.set(projectPath, env.meta);
      getFrontStore(projectPath).hydrate(env.snapshot);
    }
  },
  async undoKeep(projectPath, problemId) {
    const env = await api.frontKeep(projectPath, problemId, false);
    if (env) {
      metaByProject.set(projectPath, env.meta);
      getFrontStore(projectPath).hydrate(env.snapshot);
    }
  },
  async askAgentStart(projectPath) {
    await api.frontFixStart(projectPath);
  },
  async prepareSampleData(projectPath) {
    await api.frontPrepareMocks(projectPath);
  },
  async switchAccount(projectPath) {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("desk2:switch-account", { detail: { projectPath } }));
    }
  },
  getQueueInfo(projectPath) {
    const meta = metaByProject.get(projectPath);
    if (!meta?.waitingReason) return null;
    return { queued: true, reason: meta.waitingReason.pl || meta.waitingReason.en };
  },
  getAutoFixedBeforeDone(projectPath) {
    const meta = metaByProject.get(projectPath);
    const fixed = meta?.lastAutoFix?.fixed ?? [];
    return fixed.map((rec) => ({
      id: rec.problemId,
      kind: rec.kind,
      severity: "medium",
      title: rec.title,
      places: [],
      status: "fixed",
    }));
  },
};

let activeSource: FrontDataSource = API_FRONT_SOURCE;

export function getFrontDataSource(): FrontDataSource {
  return activeSource;
}

export class FrontProjectStore {
  readonly projectPath: string;
  private entry: FrontProjectEntry = EMPTY_ENTRY;
  private summary: FrontHeaderSummary = EMPTY_SUMMARY;
  private listeners = new Set<() => void>();
  private summaryListeners = new Set<() => void>();
  private unsubEvents: (() => void) | null = null;
  private started = false;
  private disposed = false;

  constructor(projectPath: string) {
    this.projectPath = projectPath;
  }

  private ensureStarted() {
    if (this.started || this.disposed) return;
    this.started = true;
    this.setEntry({ ...this.entry, status: "loading" });

    const src = activeSource;
    this.unsubEvents = src.subscribe(this.projectPath, (events) => {
      if (this.disposed || events.length === 0) return;
      this.applyEvents(events);
    });

    void src
      .snapshot(this.projectPath)
      .then((snap) => {
        if (this.disposed) return;
        if (!snap) {
          this.setEntry({ status: "none", state: null, queue: null, autoFixed: [] });
          return;
        }
        const hydrated = hydrateFrontSnapshot(snap);
        this.setEntry({
          status: "ready",
          state: hydrated,
          queue: src.getQueueInfo?.(this.projectPath) ?? null,
          autoFixed: src.getAutoFixedBeforeDone?.(this.projectPath) ?? [],
        });
      })
      .catch(() => {
        if (this.disposed) return;
        this.setEntry({ status: "none", state: null, queue: null, autoFixed: [] });
      });
  }

  private setEntry(next: FrontProjectEntry) {
    this.entry = next;
    for (const fn of this.listeners) fn();

    const nextSummary = computeSummary(next);
    if (!sameSummary(this.summary, nextSummary)) {
      this.summary = nextSummary;
      for (const fn of this.summaryListeners) fn();
    }
  }

  /** Directly hydrate from a snapshot (useful for tests or manual refresh). */
  hydrate(snapshot: FrontSnapshot | null, extra?: { queue?: FrontQueueInfo | null; autoFixed?: FrontProblem[] }) {
    this.started = true;
    if (!snapshot) {
      this.setEntry({ status: "none", state: null, queue: null, autoFixed: [] });
      return;
    }
    this.setEntry({
      status: "ready",
      state: hydrateFrontSnapshot(snapshot),
      queue: extra?.queue ?? activeSource.getQueueInfo?.(this.projectPath) ?? null,
      autoFixed: extra?.autoFixed ?? activeSource.getAutoFixedBeforeDone?.(this.projectPath) ?? [],
    });
  }

  /** Applies incoming FrontEvent batch through the shared pure reducer. */
  applyEvents(events: readonly FrontEvent[]) {
    if (!this.entry.state || events.length === 0) return;
    const nextState = applyFrontEvents(this.entry.state, events);
    if (nextState === this.entry.state) return;
    this.setEntry({
      ...this.entry,
      state: nextState,
      queue: activeSource.getQueueInfo?.(this.projectPath) ?? this.entry.queue,
      autoFixed: activeSource.getAutoFixedBeforeDone?.(this.projectPath) ?? this.entry.autoFixed,
    });
  }

  /** Optimistic toggle for "To celowe" / Undo. */
  setKeptOptimistic(problemId: string, kept: boolean) {
    if (!this.entry.state) return;
    const nextState = setProblemKept(this.entry.state, problemId, kept);
    if (nextState === this.entry.state) return;
    this.setEntry({ ...this.entry, state: nextState });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    this.ensureStarted();
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): FrontProjectEntry => this.entry;

  /**
   * Fine-grained subscription for Sessions header/tree: only fires when
   * hasFront / openCount / phase / isRunning / isClean / hasFailed actually change.
   * Streaming 300 views without changing the open problem count causes ZERO re-renders.
   */
  subscribeSummary = (listener: () => void): (() => void) => {
    this.summaryListeners.add(listener);
    this.ensureStarted();
    return () => {
      this.summaryListeners.delete(listener);
    };
  };

  getSummarySnapshot = (): FrontHeaderSummary => this.summary;

  dispose() {
    this.disposed = true;
    this.unsubEvents?.();
    this.unsubEvents = null;
    this.listeners.clear();
    this.summaryListeners.clear();
  }
}

const stores = new Map<string, FrontProjectStore>();

export function getFrontStore(projectPath: string): FrontProjectStore {
  let store = stores.get(projectPath);
  if (!store) {
    store = new FrontProjectStore(projectPath);
    stores.set(projectPath, store);
  }
  return store;
}

/** Replaces the active data source and resets cached per-project stores (for core wiring or tests). */
export function setFrontDataSource(source: FrontDataSource | null) {
  for (const s of stores.values()) s.dispose();
  stores.clear();
  metaByProject.clear();
  activeSource = source ?? API_FRONT_SOURCE;
}

export function resetFrontStores() {
  for (const s of stores.values()) s.dispose();
  stores.clear();
}

const subscribeNoop = () => () => {};
const getEmptyEntry = () => EMPTY_ENTRY;
const getEmptySummary = () => EMPTY_SUMMARY;

/** Full per-project front store hook (used inside FrontScreensView / ProofCard). */
export function useFrontProject(projectPath: string | null | undefined): FrontProjectEntry {
  const store = projectPath ? getFrontStore(projectPath) : null;
  return useSyncExternalStore(
    store ? store.subscribe : subscribeNoop,
    store ? store.getSnapshot : getEmptyEntry,
    getEmptyEntry,
  );
}

/** Lightweight header/tree summary hook (does NOT re-render when views stream in). */
export function useFrontSummary(projectPath: string | null | undefined): FrontHeaderSummary {
  const store = projectPath ? getFrontStore(projectPath) : null;
  return useSyncExternalStore(
    store ? store.subscribeSummary : subscribeNoop,
    store ? store.getSummarySnapshot : getEmptySummary,
    getEmptySummary,
  );
}

export interface OpenFrontRequest {
  projectPath: string;
  problemId?: string | null;
}

const OPEN_FRONT_STORAGE_KEY = "desk.openFront";

/** Opens the "Ekrany" tab for a project in Sessions (from ProofCard, Start/Morning, etc.). */
export function openProjectFront(projectPath: string, problemId?: string | null) {
  const detail: OpenFrontRequest = { projectPath, problemId: problemId ?? null };
  try {
    sessionStorage.setItem(OPEN_FRONT_STORAGE_KEY, JSON.stringify(detail));
  } catch {
    /* ignore */
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<OpenFrontRequest>("desk2:open-front", { detail }));
  }
}

export function consumePendingOpenFront(): OpenFrontRequest | null {
  try {
    const raw = sessionStorage.getItem(OPEN_FRONT_STORAGE_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(OPEN_FRONT_STORAGE_KEY);
    const parsed = JSON.parse(raw) as OpenFrontRequest;
    return parsed?.projectPath ? parsed : null;
  } catch {
    return null;
  }
}
