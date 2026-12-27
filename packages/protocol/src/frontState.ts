import type {
  FrontDataMode,
  FrontEvent,
  FrontProblem,
  FrontProject,
  FrontRun,
  FrontSize,
  FrontSnapshot,
  FrontState,
  FrontView,
} from "./front";

export interface FrontFilters {
  screen: string;
  size: "all" | FrontSize;
  theme: string;
  language: string;
  data: "all" | FrontDataMode;
  onlyProblems: boolean;
}

export const DEFAULT_FRONT_FILTERS: FrontFilters = {
  screen: "all",
  size: "all",
  theme: "all",
  language: "all",
  data: "all",
  onlyProblems: false,
};

export interface FrontStoreState {
  project: FrontProject;
  run: FrontRun | null;
  /** Bounded history of older run ids replaced by a newer run (ignores stale late events). */
  supersededRuns: string[];
  states: Record<string, FrontState>;
  stateOrder: string[];
  views: Record<string, FrontView>;
  viewOrder: string[];
  /** View ids touched during the active run (used to show scope "changed" views). */
  runViewIds: Record<string, true>;
  problems: Record<string, FrontProblem>;
  problemOrder: string[];
  /** Previous problem status before an optimistic local "kept" toggle (for Undo). */
  keptRestoreStatus: Record<string, FrontProblem["status"]>;
}

const MAX_SUPERSEDED_RUNS = 32;

const DATA_MODE_ORDER: FrontDataMode[] = ["normal", "empty", "error", "long"];

const SEVERITY_RANK: Record<FrontProblem["severity"], number> = {
  high: 0,
  medium: 1,
  low: 2,
};

const PROBLEM_GROUP_RANK: Record<FrontProblem["status"], number> = {
  back: 0,
  new: 0,
  fixing: 1,
  checking: 2,
  fixed: 3,
  kept: 4,
};

export function createFrontStoreState(project: FrontProject): FrontStoreState {
  return {
    project,
    run: null,
    supersededRuns: [],
    states: {},
    stateOrder: [],
    views: {},
    viewOrder: [],
    runViewIds: {},
    problems: {},
    problemOrder: [],
    keptRestoreStatus: {},
  };
}

/**
 * Hydrates the store from a saved FrontSnapshot (when opening a window or reconnecting).
 */
export function hydrateFrontSnapshot(snapshot: FrontSnapshot): FrontStoreState {
  const states: Record<string, FrontState> = {};
  const stateOrder: string[] = [];
  for (const st of snapshot.states) {
    if (!(st.id in states)) stateOrder.push(st.id);
    states[st.id] = st;
  }

  const views: Record<string, FrontView> = {};
  const viewOrder: string[] = [];
  for (const v of snapshot.views) {
    if (!(v.id in views)) viewOrder.push(v.id);
    views[v.id] = v;
  }

  const problems: Record<string, FrontProblem> = {};
  const problemOrder: string[] = [];
  for (const p of snapshot.problems) {
    if (!(p.id in problems)) problemOrder.push(p.id);
    problems[p.id] = p;
  }

  // Reconstruct in-scope views for a saved "changed" run from run.changedFiles and state.files
  const runViewIds: Record<string, true> = {};
  if (snapshot.run?.scope === "changed" && snapshot.run.changedFiles.length > 0) {
    const changedSet = new Set(snapshot.run.changedFiles);
    for (const v of snapshot.views) {
      const st = states[v.state];
      if (st?.files.some((f) => changedSet.has(f))) {
        runViewIds[v.id] = true;
      }
    }
  }

  return {
    project: snapshot.project,
    run: snapshot.run,
    supersededRuns: [],
    states,
    stateOrder,
    views,
    viewOrder,
    runViewIds,
    problems,
    problemOrder,
    keptRestoreStatus: {},
  };
}

function isSupersededRun(state: FrontStoreState, runId: string): boolean {
  return state.supersededRuns.includes(runId);
}

function pushSuperseded(list: string[], runId: string): string[] {
  if (list.includes(runId)) return list;
  const next = [...list, runId];
  return next.length > MAX_SUPERSEDED_RUNS ? next.slice(next.length - MAX_SUPERSEDED_RUNS) : next;
}

/**
 * Pure reducer for FrontEvent stream.
 * Each event carries whole items in their newest version, so items are replaced by id directly.
 * A new run NEVER wipes existing states, views, or open problems.
 */
export function applyFrontEvent(state: FrontStoreState, event: FrontEvent): FrontStoreState {
  if (event.type === "run") {
    const incoming = event.run;
    if (state.run && state.run.id !== incoming.id) {
      if (isSupersededRun(state, incoming.id) || incoming.startedAt < state.run.startedAt) {
        return state;
      }
      return {
        ...state,
        run: incoming,
        supersededRuns: pushSuperseded(state.supersededRuns, state.run.id),
        runViewIds: {},
      };
    }
    return {
      ...state,
      run: incoming,
    };
  }

  if (isSupersededRun(state, event.run)) {
    return state;
  }
  // Ignore late events for a different run when another run is already active
  if (state.run && event.run !== state.run.id) {
    return state;
  }

  if (event.type === "states") {
    if (event.states.length === 0) return state;
    const states = { ...state.states };
    const stateOrder = [...state.stateOrder];
    for (const st of event.states) {
      if (!(st.id in states)) stateOrder.push(st.id);
      states[st.id] = st;
    }
    return { ...state, states, stateOrder };
  }

  if (event.type === "views") {
    if (event.views.length === 0) return state;
    const views = { ...state.views };
    const viewOrder = [...state.viewOrder];
    const runViewIds = { ...state.runViewIds };
    for (const v of event.views) {
      if (!(v.id in views)) viewOrder.push(v.id);
      views[v.id] = v;
      runViewIds[v.id] = true;
    }
    return { ...state, views, viewOrder, runViewIds };
  }

  if (event.type === "problems") {
    if (event.problems.length === 0) return state;
    const problems = { ...state.problems };
    const problemOrder = [...state.problemOrder];
    const keptRestoreStatus = { ...state.keptRestoreStatus };
    for (const p of event.problems) {
      if (!(p.id in problems)) problemOrder.push(p.id);
      problems[p.id] = p;
      if (p.status !== "kept") delete keptRestoreStatus[p.id];
    }
    return { ...state, problems, problemOrder, keptRestoreStatus };
  }

  if (event.type === "gone") {
    const goneStates = new Set(event.states);
    const goneViews = new Set(event.views);
    const goneProblems = new Set(event.problems);
    if (goneStates.size === 0 && goneViews.size === 0 && goneProblems.size === 0) {
      return state;
    }

    const states = goneStates.size > 0 ? { ...state.states } : state.states;
    const stateOrder =
      goneStates.size > 0 ? state.stateOrder.filter((id) => !goneStates.has(id)) : state.stateOrder;
    for (const id of goneStates) delete states[id];

    const views = goneViews.size > 0 ? { ...state.views } : state.views;
    const viewOrder =
      goneViews.size > 0 ? state.viewOrder.filter((id) => !goneViews.has(id)) : state.viewOrder;
    const runViewIds = goneViews.size > 0 ? { ...state.runViewIds } : state.runViewIds;
    for (const id of goneViews) {
      delete views[id];
      delete runViewIds[id];
    }

    const problems = goneProblems.size > 0 ? { ...state.problems } : state.problems;
    const problemOrder =
      goneProblems.size > 0
        ? state.problemOrder.filter((id) => !goneProblems.has(id))
        : state.problemOrder;
    const keptRestoreStatus =
      goneProblems.size > 0 ? { ...state.keptRestoreStatus } : state.keptRestoreStatus;
    for (const id of goneProblems) {
      delete problems[id];
      delete keptRestoreStatus[id];
    }

    return {
      ...state,
      states,
      stateOrder,
      views,
      viewOrder,
      runViewIds,
      problems,
      problemOrder,
      keptRestoreStatus,
    };
  }

  return state;
}

export function applyFrontEvents(state: FrontStoreState, events: readonly FrontEvent[]): FrontStoreState {
  let next = state;
  for (const ev of events) next = applyFrontEvent(next, ev);
  return next;
}

/** Optimistic local toggle for "Intentional" ("kept") / Undo before engine confirmation. */
export function setProblemKept(
  state: FrontStoreState,
  problemId: string,
  kept: boolean,
): FrontStoreState {
  const existing = state.problems[problemId];
  if (!existing) return state;
  const keptRestoreStatus = { ...state.keptRestoreStatus };
  let nextStatus: FrontProblem["status"];
  if (kept) {
    if (existing.status !== "kept") keptRestoreStatus[problemId] = existing.status;
    nextStatus = "kept";
  } else {
    nextStatus = keptRestoreStatus[problemId] ?? "new";
    delete keptRestoreStatus[problemId];
  }
  return {
    ...state,
    problems: {
      ...state.problems,
      [problemId]: { ...existing, status: nextStatus },
    },
    keptRestoreStatus,
  };
}

// ---- Selectors ----

export function isOpenProblem(p: FrontProblem): boolean {
  return p.status === "new" || p.status === "back" || p.status === "fixing" || p.status === "checking";
}

export function selectOpenProblems(state: FrontStoreState): FrontProblem[] {
  const out: FrontProblem[] = [];
  for (const id of state.problemOrder) {
    const p = state.problems[id];
    if (p && isOpenProblem(p)) out.push(p);
  }
  return out;
}

export function selectFixedProblems(state: FrontStoreState): FrontProblem[] {
  const out: FrontProblem[] = [];
  for (const id of state.problemOrder) {
    const p = state.problems[id];
    if (p && p.status === "fixed") out.push(p);
  }
  return out;
}

export function selectSortedProblems(state: FrontStoreState): FrontProblem[] {
  const list = state.problemOrder
    .map((id) => state.problems[id])
    .filter((p): p is FrontProblem => Boolean(p));
  return list.sort((a, b) => {
    const grp = PROBLEM_GROUP_RANK[a.status] - PROBLEM_GROUP_RANK[b.status];
    if (grp !== 0) return grp;
    const sev = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sev !== 0) return sev;
    return b.places.length - a.places.length;
  });
}

export function selectOpenProblemsByView(state: FrontStoreState): Map<string, FrontProblem[]> {
  const map = new Map<string, FrontProblem[]>();
  for (const p of selectOpenProblems(state)) {
    for (const place of p.places) {
      const arr = map.get(place.view);
      if (arr) arr.push(p);
      else map.set(place.view, [p]);
    }
  }
  return map;
}

export interface FrontViewCounts {
  total: number;
  ok: number;
  problem: number;
  failed: number;
  waiting: number;
}

export function selectViewCounts(views: readonly FrontView[]): FrontViewCounts {
  let ok = 0;
  let problem = 0;
  let failed = 0;
  let waiting = 0;
  for (const v of views) {
    if (v.status === "ok") ok++;
    else if (v.status === "problem") problem++;
    else if (v.status === "failed") failed++;
    else waiting++;
  }
  return { total: views.length, ok, problem, failed, waiting };
}

export function selectAllViews(state: FrontStoreState): FrontView[] {
  return state.viewOrder
    .map((id) => state.views[id])
    .filter((v): v is FrontView => Boolean(v));
}

export function selectRunViews(state: FrontStoreState): FrontView[] {
  return state.viewOrder
    .filter((id) => state.runViewIds[id])
    .map((id) => state.views[id])
    .filter((v): v is FrontView => Boolean(v));
}

/**
 * Splits open problems into problems affecting the current changed-scope run vs pre-existing
 * problems outside the changed files, so pre-existing issues do not look like the agent's fault.
 */
export function selectProblemAttribution(state: FrontStoreState): {
  currentRun: FrontProblem[];
  preExisting: FrontProblem[];
} {
  const open = selectOpenProblems(state);
  if (state.run?.scope !== "changed") {
    return { currentRun: open, preExisting: [] };
  }
  const hasScope = Object.keys(state.runViewIds).length > 0;
  if (!hasScope) {
    return { currentRun: [], preExisting: open };
  }
  const currentRun: FrontProblem[] = [];
  const preExisting: FrontProblem[] = [];
  for (const p of open) {
    if (p.places.some((pl) => Boolean(state.runViewIds[pl.view]))) {
      currentRun.push(p);
    } else {
      preExisting.push(p);
    }
  }
  return { currentRun, preExisting };
}

/**
 * Picks the most important visually changed view (with both `before` and `shot`) for the "Gotowe" card.
 * Prefers views associated with a high-severity or fixed problem, then any changed view.
 */
export function selectMostImportantChange(state: FrontStoreState): FrontView | null {
  const changedWithPair = selectAllViews(state).filter(
    (v) => v.changed && Boolean(v.before) && Boolean(v.shot),
  );
  if (changedWithPair.length === 0) return null;

  const byId = new Map(changedWithPair.map((v) => [v.id, v]));
  for (const p of selectSortedProblems(state)) {
    for (const pl of p.places) {
      const hit = byId.get(pl.view);
      if (hit) return hit;
    }
  }
  return changedWithPair[0];
}

export type FrontCleanVerdictKind =
  | "clean"
  | "repaired"
  | "changed-clean-with-open"
  | "incomplete-views"
  | "none";

export interface FrontCleanVerdict {
  kind: FrontCleanVerdictKind;
  openCount: number;
  fixedCount: number;
  failedCount: number;
  waitingCount: number;
}

/**
 * Determines the honest top-level verdict for a finished run.
 * Green "clean" is ONLY returned when the run finished, there are zero open problems in the
 * whole project, zero fixed-only banner override, and every known view is status === "ok".
 */
export function selectCleanVerdict(state: FrontStoreState): FrontCleanVerdict {
  const openProblems = selectOpenProblems(state);
  const fixedProblems = selectFixedProblems(state);
  const allViews = selectAllViews(state);
  const allCounts = selectViewCounts(allViews);

  const base = {
    openCount: openProblems.length,
    fixedCount: fixedProblems.length,
    failedCount: allCounts.failed,
    waitingCount: allCounts.waiting,
  };

  if (!state.run || state.run.phase !== "done") {
    return { ...base, kind: "none" };
  }

  if (state.run.scope === "changed") {
    const runViews = selectRunViews(state);
    const runCounts = selectViewCounts(runViews);
    const runHasIncomplete = runCounts.failed > 0 || runCounts.waiting > 0;
    const runHasProblem = runCounts.problem > 0;

    if (runHasIncomplete) {
      return { ...base, failedCount: runCounts.failed, waitingCount: runCounts.waiting, kind: "incomplete-views" };
    }
    if (runHasProblem) {
      return { ...base, kind: "none" };
    }
    if (openProblems.length > 0) {
      return { ...base, kind: "changed-clean-with-open" };
    }
    if (allCounts.failed > 0 || allCounts.waiting > 0 || allCounts.problem > 0) {
      return { ...base, kind: "incomplete-views" };
    }
    if (fixedProblems.length > 0) {
      return { ...base, kind: "repaired" };
    }
    return allCounts.total > 0 ? { ...base, kind: "clean" } : { ...base, kind: "none" };
  }

  if (openProblems.length > 0) {
    return { ...base, kind: "none" };
  }
  if (allCounts.failed > 0 || allCounts.waiting > 0 || allCounts.problem > 0) {
    return { ...base, kind: "incomplete-views" };
  }
  if (fixedProblems.length > 0) {
    return { ...base, kind: "repaired" };
  }
  return allCounts.total > 0 ? { ...base, kind: "clean" } : { ...base, kind: "none" };
}

export function selectScreenNames(state: FrontStoreState): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const id of state.stateOrder) {
    const st = state.states[id];
    if (st && !seen.has(st.screen)) {
      seen.add(st.screen);
      names.push(st.screen);
    }
  }
  return names;
}

export function selectThemes(state: FrontStoreState): string[] {
  const seen = new Set<string>(state.project.themes);
  const out = [...state.project.themes];
  for (const id of state.viewOrder) {
    const v = state.views[id];
    if (v && !seen.has(v.theme)) {
      seen.add(v.theme);
      out.push(v.theme);
    }
  }
  return out;
}

export function selectDataModes(state: FrontStoreState): FrontDataMode[] {
  const present = new Set<FrontDataMode>(state.project.dataModes);
  for (const id of state.viewOrder) {
    const v = state.views[id];
    if (v) present.add(v.data);
  }
  return DATA_MODE_ORDER.filter((m) => present.has(m));
}

export function selectFilteredViews(
  state: FrontStoreState,
  filters: FrontFilters,
  runOnly = false,
): FrontView[] {
  const openByView = selectOpenProblemsByView(state);
  const sourceIds = runOnly
    ? state.viewOrder.filter((id) => state.runViewIds[id])
    : state.viewOrder;

  const out: FrontView[] = [];
  for (const id of sourceIds) {
    const v = state.views[id];
    if (!v) continue;
    if (filters.size !== "all" && v.size !== filters.size) continue;
    if (filters.theme !== "all" && v.theme !== filters.theme) continue;
    if (filters.language !== "all" && v.language !== filters.language) continue;
    if (filters.data !== "all" && v.data !== filters.data) continue;
    if (filters.screen !== "all") {
      const st = state.states[v.state];
      if (!st || st.screen !== filters.screen) continue;
    }
    if (filters.onlyProblems) {
      const hasOpen = openByView.has(v.id);
      if (!hasOpen && v.status !== "problem" && v.status !== "failed") continue;
    }
    out.push(v);
  }
  return out;
}

export function formatFrontDuration(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
