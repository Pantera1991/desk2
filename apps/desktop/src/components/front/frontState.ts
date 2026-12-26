import type {
  FrontEvent,
  FrontPhase,
  FrontProblem,
  FrontProject,
  FrontRect,
  FrontRun,
  FrontSize,
  FrontState,
  FrontView,
} from "@desk2/protocol";

export interface FrontFilters {
  screen: string;
  size: "all" | FrontSize;
  theme: string;
  language: string;
  onlyProblems: boolean;
}

export const DEFAULT_FRONT_FILTERS: FrontFilters = {
  screen: "all",
  size: "all",
  theme: "all",
  language: "all",
  onlyProblems: false,
};

export interface FrontStoreState {
  project: FrontProject;
  run: FrontRun | null;
  supersededRuns: Record<string, true>;
  states: Record<string, FrontState>;
  stateOrder: string[];
  views: Record<string, FrontView>;
  viewOrder: string[];
  /** View ids touched during the active run (distinguishes fast incremental runs from full runs). */
  runViewIds: Record<string, true>;
  problems: Record<string, FrontProblem>;
  problemOrder: string[];
  /** Problem ids seen as fixed in any run, so re-appearing defects are marked as "back". */
  everFixedProblemIds: Record<string, true>;
  /** Problem ids marked as intentional ("kept"). */
  keptProblemIds: Record<string, true>;
  /** Total views known from the full project map; persists into incremental fast runs. */
  mappedViewCount: number;
  /** Out-of-order events received for a run id before its "run" event arrived. */
  pendingByRun: Record<string, FrontEvent[]>;
}

const PHASE_RANK: Record<FrontPhase, number> = {
  starting: 0,
  mapping: 1,
  checking: 2,
  done: 3,
  stopped: 3,
  failed: 3,
};

const VIEW_STATUS_RANK: Record<FrontView["status"], number> = {
  waiting: 0,
  checking: 1,
  ok: 2,
  problem: 2,
  failed: 2,
};

const PROBLEM_STATUS_RANK: Record<FrontProblem["status"], number> = {
  new: 0,
  back: 0,
  fixing: 1,
  checking: 2,
  fixed: 3,
  kept: 3,
};

const SEVERITY_RANK: Record<FrontProblem["severity"], number> = {
  high: 0,
  medium: 1,
  low: 2,
};

export function createFrontStoreState(project: FrontProject): FrontStoreState {
  return {
    project,
    run: null,
    supersededRuns: {},
    states: {},
    stateOrder: [],
    views: {},
    viewOrder: [],
    runViewIds: {},
    problems: {},
    problemOrder: [],
    everFixedProblemIds: {},
    keptProblemIds: {},
    mappedViewCount: 0,
    pendingByRun: {},
  };
}

function mergePlaces(
  existing: FrontProblem["places"],
  incoming: FrontProblem["places"],
): FrontProblem["places"] {
  const byView = new Map<string, FrontRect[]>();
  const order: string[] = [];
  const add = (list: FrontProblem["places"]) => {
    for (const place of list) {
      if (!byView.has(place.view)) {
        order.push(place.view);
        byView.set(place.view, [...place.rects]);
      } else {
        const cur = byView.get(place.view)!;
        for (const r of place.rects) {
          const dup = cur.some(
            (c) => c.x === r.x && c.y === r.y && c.width === r.width && c.height === r.height,
          );
          if (!dup) cur.push(r);
        }
      }
    }
  };
  add(existing);
  add(incoming);
  return order.map((view) => ({ view, rects: byView.get(view)! }));
}

function mergeRun(current: FrontRun, incoming: FrontRun): FrontRun | null {
  const curRank = PHASE_RANK[current.phase];
  const nextRank = PHASE_RANK[incoming.phase];
  if (nextRank < curRank) return null;
  if (curRank === 3 && nextRank === 3 && current.phase !== incoming.phase) {
    // Once terminal (done/stopped/failed), ignore conflicting late terminal snapshots.
    return null;
  }
  if (
    nextRank === curRank &&
    incoming.checked < current.checked &&
    incoming.states <= current.states &&
    incoming.views <= current.views
  ) {
    return null;
  }

  return {
    ...current,
    ...incoming,
    ms: Math.max(current.ms, incoming.ms),
    states: Math.max(current.states, incoming.states),
    views: Math.max(current.views, incoming.views),
    checked: Math.max(current.checked, incoming.checked),
    changed: Math.max(current.changed, incoming.changed),
    problems: nextRank > curRank ? incoming.problems : Math.max(current.problems, incoming.problems),
    reason: incoming.reason ?? current.reason,
    skipped: incoming.skipped.length > 0 ? incoming.skipped : current.skipped,
  };
}

function applyStatesBatch(store: FrontStoreState, batch: FrontState[]): FrontStoreState {
  if (batch.length === 0) return store;
  const states = { ...store.states };
  let stateOrder = store.stateOrder;
  let orderCopied = false;

  for (const s of batch) {
    if (!states[s.id]) {
      if (!orderCopied) {
        stateOrder = [...stateOrder];
        orderCopied = true;
      }
      stateOrder.push(s.id);
    }
    states[s.id] = s;
  }

  const run =
    store.run && stateOrder.length > store.run.states
      ? { ...store.run, states: stateOrder.length }
      : store.run;

  return { ...store, states, stateOrder, run };
}

function applyViewsBatch(store: FrontStoreState, batch: FrontView[]): FrontStoreState {
  if (batch.length === 0) return store;
  const views = { ...store.views };
  const runViewIds = { ...store.runViewIds };
  let viewOrder = store.viewOrder;
  let orderCopied = false;

  for (const incoming of batch) {
    const prev = views[incoming.id];
    const alreadyInThisRun = Boolean(runViewIds[incoming.id]);

    if (!prev) {
      if (!orderCopied) {
        viewOrder = [...viewOrder];
        orderCopied = true;
      }
      viewOrder.push(incoming.id);
      views[incoming.id] = incoming;
      runViewIds[incoming.id] = true;
      continue;
    }

    if (alreadyInThisRun && VIEW_STATUS_RANK[incoming.status] < VIEW_STATUS_RANK[prev.status]) {
      // Ignore stale out-of-order downgrade within the same run.
      continue;
    }

    views[incoming.id] = {
      ...prev,
      ...incoming,
      changed: alreadyInThisRun ? prev.changed || incoming.changed : incoming.changed,
    };
    runViewIds[incoming.id] = true;
  }

  const mappedViewCount = Math.max(
    store.mappedViewCount,
    viewOrder.length,
    store.run?.views ?? 0,
  );

  return { ...store, views, viewOrder, runViewIds, mappedViewCount };
}

function applyProblemsBatch(store: FrontStoreState, batch: FrontProblem[]): FrontStoreState {
  if (batch.length === 0) return store;
  const problems = { ...store.problems };
  const everFixedProblemIds = { ...store.everFixedProblemIds };
  const keptProblemIds = { ...store.keptProblemIds };
  let problemOrder = store.problemOrder;
  let orderCopied = false;

  for (const incoming of batch) {
    const prev = problems[incoming.id];
    const wasFixedBefore = Boolean(everFixedProblemIds[incoming.id] || prev?.status === "fixed");

    if (incoming.status === "fixed") {
      everFixedProblemIds[incoming.id] = true;
    }
    if (incoming.status === "kept") {
      keptProblemIds[incoming.id] = true;
    }

    let nextStatus: FrontProblem["status"] = incoming.status;
    if (keptProblemIds[incoming.id] && (nextStatus === "new" || nextStatus === "back")) {
      nextStatus = "kept";
    } else if (wasFixedBefore && nextStatus === "new") {
      nextStatus = "back";
    } else if (prev && prev.status === "back" && nextStatus === "new") {
      nextStatus = "back";
    } else if (
      prev &&
      prev.status !== "back" &&
      nextStatus !== "back" &&
      PROBLEM_STATUS_RANK[nextStatus] < PROBLEM_STATUS_RANK[prev.status]
    ) {
      // Ignore stale out-of-order status downgrade within the same run.
      nextStatus = prev.status;
    }

    if (!prev) {
      if (!orderCopied) {
        problemOrder = [...problemOrder];
        orderCopied = true;
      }
      problemOrder.push(incoming.id);
      problems[incoming.id] = {
        ...incoming,
        status: nextStatus,
        places: mergePlaces([], incoming.places),
      };
    } else {
      problems[incoming.id] = {
        ...prev,
        ...incoming,
        status: nextStatus,
        places: mergePlaces(prev.places, incoming.places),
      };
    }
  }

  return {
    ...store,
    problems,
    problemOrder,
    everFixedProblemIds,
    keptProblemIds,
  };
}

function startNewRun(store: FrontStoreState, incomingRun: FrontRun): FrontStoreState {
  const supersededRuns = { ...store.supersededRuns };
  const everFixedProblemIds = { ...store.everFixedProblemIds };

  if (store.run) {
    supersededRuns[store.run.id] = true;
  }
  for (const id of store.problemOrder) {
    if (store.problems[id]?.status === "fixed") {
      everFixedProblemIds[id] = true;
    }
  }

  const mappedViewCount = Math.max(
    store.mappedViewCount,
    store.viewOrder.length,
    store.run?.views ?? 0,
  );

  // Keep user's "kept" problems and fixed history across runs; problems for the new run stream in cleanly.
  const keptProblems: Record<string, FrontProblem> = {};
  const keptOrder: string[] = [];
  for (const id of store.problemOrder) {
    const p = store.problems[id];
    if (p && (p.status === "kept" || store.keptProblemIds[id])) {
      keptProblems[id] = p;
      keptOrder.push(id);
    }
  }

  let next: FrontStoreState = {
    ...store,
    run: incomingRun,
    supersededRuns,
    runViewIds: {},
    problems: keptProblems,
    problemOrder: keptOrder,
    everFixedProblemIds,
    mappedViewCount,
  };

  // Flush any out-of-order events that arrived before this run header.
  const queued = store.pendingByRun[incomingRun.id];
  if (queued && queued.length > 0) {
    const pendingByRun = { ...store.pendingByRun };
    delete pendingByRun[incomingRun.id];
    next = { ...next, pendingByRun };

    const statesEvents = queued.filter((e): e is Extract<FrontEvent, { type: "states" }> => e.type === "states");
    const viewsEvents = queued.filter((e): e is Extract<FrontEvent, { type: "views" }> => e.type === "views");
    const probEvents = queued.filter((e): e is Extract<FrontEvent, { type: "problems" }> => e.type === "problems");
    for (const e of statesEvents) next = applyStatesBatch(next, e.states);
    for (const e of viewsEvents) next = applyViewsBatch(next, e.views);
    for (const e of probEvents) next = applyProblemsBatch(next, e.problems);
  }

  return next;
}

/** Pure reducer: builds all UI state solely from FrontEvent messages. */
export function applyFrontEvent(store: FrontStoreState, event: FrontEvent): FrontStoreState {
  if (event.type === "run") {
    const incoming = event.run;
    if (store.supersededRuns[incoming.id]) {
      return store;
    }
    if (!store.run) {
      return startNewRun(store, incoming);
    }
    if (incoming.id === store.run.id) {
      const merged = mergeRun(store.run, incoming);
      if (!merged) return store;
      const mappedViewCount = Math.max(store.mappedViewCount, store.viewOrder.length, merged.views);
      return { ...store, run: merged, mappedViewCount };
    }
    // Different run id: ignore if older than current run, otherwise supersede current run.
    if (incoming.startedAt < store.run.startedAt) {
      return {
        ...store,
        supersededRuns: { ...store.supersededRuns, [incoming.id]: true },
      };
    }
    return startNewRun(store, incoming);
  }

  // Event belongs to a specific run id (states | views | problems).
  if (store.supersededRuns[event.run]) {
    return store;
  }

  if (!store.run || event.run !== store.run.id) {
    // Out-of-order: buffer until the matching "run" header arrives.
    const existing = store.pendingByRun[event.run] ?? [];
    return {
      ...store,
      pendingByRun: {
        ...store.pendingByRun,
        [event.run]: [...existing, event],
      },
    };
  }

  if (event.type === "states") return applyStatesBatch(store, event.states);
  if (event.type === "views") return applyViewsBatch(store, event.views);
  return applyProblemsBatch(store, event.problems);
}

export function applyFrontEvents(store: FrontStoreState, events: FrontEvent[]): FrontStoreState {
  let next = store;
  for (const event of events) {
    next = applyFrontEvent(next, event);
  }
  return next;
}

/** Local/optimistic update when the person clicks "To celowe" or "Cofnij" (until the engine confirms). */
export function setProblemKept(
  store: FrontStoreState,
  problemId: string,
  kept: boolean,
): FrontStoreState {
  const existing = store.problems[problemId];
  if (!existing) return store;
  const keptProblemIds = { ...store.keptProblemIds };
  if (kept) {
    keptProblemIds[problemId] = true;
  } else {
    delete keptProblemIds[problemId];
  }
  const restoredStatus: FrontProblem["status"] = store.everFixedProblemIds[problemId] ? "back" : "new";
  return {
    ...store,
    keptProblemIds,
    problems: {
      ...store.problems,
      [problemId]: {
        ...existing,
        status: kept ? "kept" : restoredStatus,
      },
    },
  };
}

export function selectSortedProblems(store: FrontStoreState): FrontProblem[] {
  const list = store.problemOrder
    .map((id) => store.problems[id])
    .filter((p): p is FrontProblem => Boolean(p));

  return list.sort((a, b) => {
    const aMuted = a.status === "kept" || a.status === "fixed" ? 1 : 0;
    const bMuted = b.status === "kept" || b.status === "fixed" ? 1 : 0;
    if (aMuted !== bMuted) return aMuted - bMuted;
    // Returning problems rise to the very top of active defects.
    const aBack = a.status === "back" ? 0 : 1;
    const bBack = b.status === "back" ? 0 : 1;
    if (aBack !== bBack) return aBack - bBack;
    if (SEVERITY_RANK[a.severity] !== SEVERITY_RANK[b.severity]) {
      return SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    }
    return b.places.length - a.places.length;
  });
}

export function selectActiveProblems(store: FrontStoreState): FrontProblem[] {
  return selectSortedProblems(store).filter((p) => p.status !== "kept" && p.status !== "fixed");
}

export function selectActiveProblemsByView(store: FrontStoreState): Map<string, FrontProblem[]> {
  const map = new Map<string, FrontProblem[]>();
  for (const p of selectActiveProblems(store)) {
    for (const place of p.places) {
      const list = map.get(place.view);
      if (list) list.push(p);
      else map.set(place.view, [p]);
    }
  }
  return map;
}

export function selectScreenNames(store: FrontStoreState): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of store.stateOrder) {
    const s = store.states[id];
    if (s && !seen.has(s.screen)) {
      seen.add(s.screen);
      out.push(s.screen);
    }
  }
  return out;
}

export function selectFilteredViews(
  store: FrontStoreState,
  filters: FrontFilters,
  runOnly = false,
): FrontView[] {
  const activeByView = filters.onlyProblems ? selectActiveProblemsByView(store) : null;
  const out: FrontView[] = [];
  for (const id of store.viewOrder) {
    if (runOnly && !store.runViewIds[id]) continue;
    const v = store.views[id];
    if (!v) continue;
    if (filters.size !== "all" && v.size !== filters.size) continue;
    if (filters.theme !== "all" && v.theme !== filters.theme) continue;
    if (filters.language !== "all" && v.language !== filters.language) continue;
    if (filters.screen !== "all") {
      const st = store.states[v.state];
      if (!st || st.screen !== filters.screen) continue;
    }
    if (activeByView && !activeByView.has(v.id) && v.status !== "problem" && v.status !== "failed") {
      continue;
    }
    out.push(v);
  }
  return out;
}

export interface FrontRunScope {
  isIncremental: boolean;
  runViews: number;
  totalMappedViews: number;
  changedFiles: string[];
}

export function selectRunScope(store: FrontStoreState): FrontRunScope {
  const run = store.run;
  const runViewCount = run ? Math.max(run.views, Object.keys(store.runViewIds).length) : 0;
  const totalMappedViews = Math.max(store.mappedViewCount, store.viewOrder.length, runViewCount);
  const isIncremental = Boolean(
    run &&
      run.phase !== "mapping" &&
      run.phase !== "starting" &&
      runViewCount > 0 &&
      totalMappedViews > runViewCount,
  );

  if (!isIncremental) {
    return { isIncremental: false, runViews: runViewCount, totalMappedViews, changedFiles: [] };
  }

  // Find files shared by the states checked in this incremental run.
  const stateIds = new Set<string>();
  for (const vid of Object.keys(store.runViewIds)) {
    const v = store.views[vid];
    if (v) stateIds.add(v.state);
  }
  const fileCounts = new Map<string, number>();
  for (const sid of stateIds) {
    const st = store.states[sid];
    if (!st) continue;
    for (const f of st.files) {
      fileCounts.set(f, (fileCounts.get(f) ?? 0) + 1);
    }
  }
  const nStates = stateIds.size;
  const shared = [...fileCounts.entries()]
    .filter(([, count]) => count === nStates && nStates > 0)
    .map(([file]) => file);
  const changedFiles =
    shared.length > 0
      ? shared
      : [...fileCounts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([file]) => file);

  return { isIncremental: true, runViews: runViewCount, totalMappedViews, changedFiles };
}

export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
