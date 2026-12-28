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
  type FrontText,
} from "@desk2/protocol";
import { api, type FrontConsentChange, type FrontEventBatch, type FrontMeta, type FrontStateEnvelope } from "./api";

export interface FrontQueueInfo {
  queued: boolean;
  reason: FrontText | string;
}

export interface FrontEventUpdate {
  epoch?: string;
  seq?: number;
  root?: string;
  dir?: string;
  events: readonly FrontEvent[];
  meta?: FrontMeta;
}

/**
 * Narrow data source interface for Front ("Ekrany").
 * Wired directly to Tauri commands & `front://event` in `api.ts`; tests inject their own source.
 */
export interface FrontDataSource {
  /** Returns the project's FrontStateEnvelope (with seq + snapshot + meta) or null if no front. */
  snapshot(projectPath: string, dir?: string | null): Promise<FrontStateEnvelope | FrontSnapshot | null>;
  /** Subscribes to ordered FrontEvent batches for a project. Returns an unsubscribe callback. */
  subscribe(
    projectPath: string,
    onUpdate: (update: FrontEventUpdate | readonly FrontEvent[]) => void,
    getResolvedTarget?: () => { root: string | null; dir: string | null },
  ): () => void;
  /** Synchronous shot URL resolver (used by demo/preview; returns null when async loading is needed). */
  getShotUrl?(projectPath: string, shotName: string, opts?: { thumb?: boolean; dir?: string | null }): string | null;
  /** Async shot loader backed by `api.frontShot` (returns a `data:image/...` URL). */
  loadShotUrl?(projectPath: string, shotName: string, opts?: { thumb?: boolean; dir?: string | null }): Promise<string>;
  /** Commands. Throw an Error with a user-readable message on failure. */
  allowAndStart(projectPath: string, dir?: string | null): Promise<void>;
  startCheck(projectPath: string, scope?: "map" | "all" | "changed", dir?: string | null): Promise<void>;
  stopCheck(projectPath: string, dir?: string | null): Promise<void>;
  fixProblem(projectPath: string, problemId: string, dir?: string | null): Promise<void>;
  fixAll(projectPath: string, problemIds: string[], dir?: string | null): Promise<void>;
  keepProblem(projectPath: string, problemId: string, dir?: string | null): Promise<void>;
  undoKeep(projectPath: string, problemId: string, dir?: string | null): Promise<void>;
  askAgentStart(projectPath: string, dir?: string | null): Promise<void>;
  prepareSampleData(projectPath: string, dir?: string | null): Promise<void>;
  switchAccount?(projectPath: string): Promise<void>;
  /** Optional metadata helpers for test sources that return raw FrontSnapshot instead of envelope. */
  getQueueInfo?(projectPath: string): FrontQueueInfo | null;
  getAutoFixedBeforeDone?(projectPath: string): FrontProblem[];
}

export interface FrontProjectEntry {
  status: "idle" | "loading" | "none" | "ready";
  state: FrontStoreState | null;
  seq: number;
  dir: string;
  queue: FrontQueueInfo | null;
  autoFixed: FrontProblem[];
  /** What changed since the owner allowed the project, when that consent no longer holds. */
  consentChanged?: FrontConsentChange | null;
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
  seq: 0,
  dir: "",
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

const MAX_BUFFERED_BATCHES = 256;

export function normalizeFrontPath(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, "");
  // macOS canonical_path resolves /var -> /private/var, /tmp -> /private/tmp, /etc -> /private/etc
  return trimmed.replace(/^\/private(?=\/(?:var|tmp|etc)(?:\/|$))/, "");
}

export function matchesFrontBatch(
  batch: Pick<FrontEventBatch, "root" | "dir">,
  projectPath: string,
  resolvedRoot: string | null,
  resolvedDir: string | null,
): boolean {
  const bRoot = normalizeFrontPath(batch.root);
  const pathMatch =
    bRoot === normalizeFrontPath(projectPath) ||
    (resolvedRoot !== null && bRoot === normalizeFrontPath(resolvedRoot));
  if (!pathMatch) return false;
  if (resolvedDir !== null && batch.dir !== resolvedDir) return false;
  return true;
}

function isEnvelope(val: FrontStateEnvelope | FrontSnapshot): val is FrontStateEnvelope {
  return "snapshot" in val && "seq" in val && "meta" in val;
}

function queueFromMeta(meta: FrontMeta | undefined): FrontQueueInfo | null {
  if (!meta?.waitingReason) return null;
  return { queued: true, reason: meta.waitingReason };
}

function autoFixedFromMeta(meta: FrontMeta | undefined): FrontProblem[] {
  const fixed = meta?.lastAutoFix?.fixed ?? [];
  return fixed.map((rec) => ({
    id: rec.problemId,
    kind: rec.kind,
    severity: "medium",
    title: rec.title,
    places: [],
    status: "fixed",
  }));
}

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
const API_FRONT_SOURCE: FrontDataSource = {
  async snapshot(projectPath, dir = null) {
    return api.frontState(projectPath, dir);
  },
  subscribe(projectPath, onUpdate, getResolvedTarget) {
    let alive = true;
    let off: (() => void) | null = null;
    void api
      .onFrontEvent((batch) => {
        if (!alive) return;
        const target = getResolvedTarget?.() ?? { root: null, dir: null };
        if (!matchesFrontBatch(batch, projectPath, target.root, target.dir)) return;
        onUpdate({
          epoch: batch.epoch,
          seq: batch.seq,
          root: batch.root,
          dir: batch.dir,
          events: batch.events,
          meta: batch.meta,
        });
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
  async loadShotUrl(projectPath, shotName, opts) {
    const url = await api.frontShot(projectPath, shotName, Boolean(opts?.thumb), opts?.dir ?? null);
    if (!url) throw new Error("Nie udało się wczytać zdjęcia.");
    return url;
  },
  async allowAndStart(projectPath, dir = null) {
    const env = await api.frontAllow(projectPath, dir, true);
    if (env) getFrontStore(projectPath).applyEnvelope(env);
  },
  async startCheck(projectPath, scope = "all", dir = null) {
    const env = await api.frontRun(projectPath, scope, dir);
    if (env) getFrontStore(projectPath).applyEnvelope(env);
  },
  async stopCheck(projectPath, dir = null) {
    await api.frontStop(projectPath, dir);
  },
  async fixProblem(projectPath, problemId, dir = null) {
    await api.frontFix(projectPath, [problemId], dir);
  },
  async fixAll(projectPath, problemIds, dir = null) {
    await api.frontFix(projectPath, problemIds, dir);
  },
  async keepProblem(projectPath, problemId, dir = null) {
    const env = await api.frontKeep(projectPath, problemId, true, dir);
    if (env) getFrontStore(projectPath).applyEnvelope(env);
  },
  async undoKeep(projectPath, problemId, dir = null) {
    const env = await api.frontKeep(projectPath, problemId, false, dir);
    if (env) getFrontStore(projectPath).applyEnvelope(env);
  },
  async askAgentStart(projectPath, dir = null) {
    await api.frontFixStart(projectPath, dir);
  },
  async prepareSampleData(projectPath, dir = null) {
    await api.frontPrepareMocks(projectPath, dir);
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
  private subscribed = false;
  private loading = false;
  private hydrated = false;
  private disposed = false;
  private lastSeq = 0;
  private epoch: string | null = null;
  private resolvedRoot: string | null = null;
  private resolvedDir: string | null = null;
  private buffered: FrontEventUpdate[] = [];

  constructor(projectPath: string) {
    this.projectPath = projectPath;
  }

  private ensureSubscribed() {
    if (this.subscribed || this.disposed) return;
    this.subscribed = true;
    const src = activeSource;
    this.unsubEvents = src.subscribe(
      this.projectPath,
      (raw) => {
        if (this.disposed) return;
        const update: FrontEventUpdate = Array.isArray(raw) ? { events: raw } : (raw as FrontEventUpdate);
        this.handleUpdate(update);
      },
      () => ({ root: this.resolvedRoot, dir: this.resolvedDir }),
    );
  }

  /** Fetches the latest snapshot from the engine. Safe to call on mount, on gap, or when recovering from "none". */
  refresh() {
    if (this.disposed || this.loading) return;
    this.ensureSubscribed();
    this.loading = true;
    if (!this.hydrated) {
      this.setEntry({ ...this.entry, status: "loading" });
    }

    const src = activeSource;
    void src
      .snapshot(this.projectPath, this.resolvedDir)
      .then((res) => {
        if (this.disposed) return;
        this.loading = false;
        if (!res) {
          if (!this.hydrated) {
            this.setEntry({ status: "none", state: null, seq: 0, dir: "", queue: null, autoFixed: [] });
          }
          return;
        }
        if (isEnvelope(res)) {
          this.applyEnvelope(res);
        } else {
          this.hydrated = true;
          this.resolvedRoot = res.project.root;
          this.resolvedDir = res.project.dir;
          this.setEntry({
            status: "ready",
            state: hydrateFrontSnapshot(res),
            seq: this.lastSeq,
            dir: res.project.dir,
            queue: src.getQueueInfo?.(this.projectPath) ?? null,
            autoFixed: src.getAutoFixedBeforeDone?.(this.projectPath) ?? [],
          });
        }
        this.drainBuffered();
      })
      .catch(() => {
        if (this.disposed) return;
        this.loading = false;
        if (!this.hydrated) {
          // Stay subscribed so a later event or re-open can recover cleanly.
          this.setEntry({ status: "none", state: null, seq: 0, dir: "", queue: null, autoFixed: [] });
        }
      });
  }

  private ensureStarted() {
    this.ensureSubscribed();
    if (this.entry.status === "idle" || this.entry.status === "none") {
      this.refresh();
    }
  }

  private drainBuffered() {
    if (this.buffered.length === 0) return;
    const pending = this.buffered.slice().sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
    this.buffered = [];
    for (const item of pending) {
      this.handleUpdate(item);
    }
  }

  private handleUpdate(update: FrontEventUpdate) {
    if (!this.hydrated) {
      if (this.buffered.length < MAX_BUFFERED_BATCHES) {
        this.buffered.push(update);
      }
      // If we previously resolved to "none" (e.g. project got a frontend later or first read failed), recover!
      if (this.entry.status === "none" && !this.loading) {
        this.refresh();
      }
      return;
    }

    if (update.epoch && this.epoch && update.epoch !== this.epoch) {
      // Desk restarted with a new engine epoch -> reset cursor and resync full snapshot.
      this.epoch = update.epoch;
      this.lastSeq = 0;
      this.refresh();
      return;
    }
    if (update.epoch && !this.epoch) {
      this.epoch = update.epoch;
    }

    if (typeof update.seq === "number") {
      // Lower seq than already applied -> Desk restarted and reset seq to 0 -> resync!
      if (this.lastSeq > 0 && update.seq < this.lastSeq) {
        this.lastSeq = 0;
        this.refresh();
        return;
      }
      // Exact duplicate batch
      if (update.seq === this.lastSeq) return;
      // Sequence gap -> resync from authoritative snapshot
      if (this.lastSeq > 0 && update.seq > this.lastSeq + 1) {
        this.refresh();
        return;
      }
      this.lastSeq = update.seq;
    }

    const currentState = this.entry.state;
    if (!currentState) {
      this.refresh();
      return;
    }

    const nextState =
      update.events.length > 0 ? applyFrontEvents(currentState, update.events) : currentState;
    const hasMeta = update.meta !== undefined;
    const nextQueue = hasMeta
      ? queueFromMeta(update.meta)
      : activeSource.getQueueInfo?.(this.projectPath) ?? this.entry.queue;
    const nextAutoFixed = hasMeta
      ? autoFixedFromMeta(update.meta)
      : activeSource.getAutoFixedBeforeDone?.(this.projectPath) ?? this.entry.autoFixed;

    if (nextState === currentState && !hasMeta) return;

    this.setEntry({
      ...this.entry,
      status: "ready",
      state: nextState,
      seq: this.lastSeq,
      queue: nextQueue,
      autoFixed: nextAutoFixed,
      consentChanged: update.meta ? update.meta.consentChanged ?? null : this.entry.consentChanged,
    });
  }

  /** Applies an authoritative envelope (from initial load, resync, or command response). Never rolls back a newer seq within the same epoch. */
  applyEnvelope(env: FrontStateEnvelope) {
    const epochChanged = Boolean(env.epoch && this.epoch && env.epoch !== this.epoch);
    if (this.hydrated && !epochChanged && env.seq < this.lastSeq) {
      return;
    }
    this.hydrated = true;
    this.lastSeq = env.seq;
    if (env.epoch) this.epoch = env.epoch;
    this.resolvedRoot = env.snapshot.project.root;
    this.resolvedDir = env.snapshot.project.dir;
    this.setEntry({
      status: "ready",
      state: hydrateFrontSnapshot(env.snapshot),
      seq: env.seq,
      dir: env.snapshot.project.dir,
      queue: queueFromMeta(env.meta),
      autoFixed: autoFixedFromMeta(env.meta),
      consentChanged: env.meta.consentChanged ?? null,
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
  hydrate(snapshot: FrontSnapshot | null, extra?: { queue?: FrontQueueInfo | null; autoFixed?: FrontProblem[]; seq?: number }) {
    this.ensureSubscribed();
    if (!snapshot) {
      this.hydrated = false;
      this.lastSeq = 0;
      this.setEntry({ status: "none", state: null, seq: 0, dir: "", queue: null, autoFixed: [] });
      return;
    }
    this.hydrated = true;
    if (typeof extra?.seq === "number") this.lastSeq = extra.seq;
    this.resolvedRoot = snapshot.project.root;
    this.resolvedDir = snapshot.project.dir;
    this.setEntry({
      status: "ready",
      state: hydrateFrontSnapshot(snapshot),
      seq: this.lastSeq,
      dir: snapshot.project.dir,
      queue: extra?.queue ?? activeSource.getQueueInfo?.(this.projectPath) ?? null,
      autoFixed: extra?.autoFixed ?? activeSource.getAutoFixedBeforeDone?.(this.projectPath) ?? [],
    });
  }

  /** Applies incoming FrontEvent batch through the shared pure reducer. */
  applyEvents(events: readonly FrontEvent[]) {
    this.handleUpdate({ events });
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
    this.buffered = [];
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
