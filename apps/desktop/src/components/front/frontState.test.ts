import { describe, expect, it } from "vitest";
import type { FrontEvent, FrontProblem, FrontProject, FrontRun, FrontState, FrontView } from "@desk2/protocol";
import {
  applyFrontEvent,
  applyFrontEvents,
  createFrontStoreState,
  DEFAULT_FRONT_FILTERS,
  formatDuration,
  selectActiveProblems,
  selectFilteredViews,
  selectRunScope,
  selectSortedProblems,
  setProblemKept,
} from "./frontState";

const PROJECT: FrontProject = {
  root: "/proj/czajnik-i-lisc",
  dir: "",
  label: "React i Vite",
  start: "pnpm dev",
  screens: 14,
  sizes: ["desktop", "phone"],
  themes: ["light", "dark"],
  languages: ["pl", "de"],
  allowed: true,
};

function makeRun(over: Partial<FrontRun> = {}): FrontRun {
  return {
    id: "run-1",
    phase: "checking",
    startedAt: 1000,
    ms: 1000,
    states: 2,
    views: 4,
    checked: 0,
    changed: 0,
    problems: 0,
    skipped: [],
    ...over,
  };
}

function makeState(id: string, screen: string, files: string[] = ["src/App.tsx"]): FrontState {
  return {
    id,
    screen,
    name: "domyślny",
    steps: [{ act: "open", target: "/" }],
    files,
  };
}

function makeView(id: string, over: Partial<FrontView> = {}): FrontView {
  return {
    id,
    state: "st-cart",
    size: "phone",
    theme: "light",
    language: "pl",
    status: "waiting",
    changed: false,
    ...over,
  };
}

function makeProblem(id: string, over: Partial<FrontProblem> = {}): FrontProblem {
  return {
    id,
    kind: "overflow",
    severity: "high",
    title: "Przycisk wychodzi poza ekran",
    why: "Klient musi przewijać w bok.",
    places: [{ view: "v-1", rects: [{ x: 10, y: 20, width: 100, height: 32 }] }],
    file: "src/pages/Cart.tsx",
    status: "new",
    ...over,
  };
}

describe("frontState reducer (FrontEvent stream)", () => {
  it("handles out-of-order events: views and states arriving before their run header", () => {
    const events: FrontEvent[] = [
      { type: "views", run: "run-1", views: [makeView("v-1", { status: "problem" })] },
      { type: "states", run: "run-1", states: [makeState("st-cart", "Koszyk", ["src/pages/Cart.tsx"])] },
      { type: "problems", run: "run-1", problems: [makeProblem("p-overflow")] },
      { type: "run", run: makeRun({ id: "run-1", phase: "checking", checked: 1, problems: 1 }) },
    ];

    const state = applyFrontEvents(createFrontStoreState(PROJECT), events);
    expect(state.run?.id).toBe("run-1");
    expect(state.stateOrder).toEqual(["st-cart"]);
    expect(state.views["v-1"]?.status).toBe("problem");
    expect(state.problems["p-overflow"]?.places).toHaveLength(1);
    expect(state.pendingByRun["run-1"]).toBeUndefined();
  });

  it("ignores stale out-of-order run and view downgrades within the same run", () => {
    let state = createFrontStoreState(PROJECT);
    state = applyFrontEvents(state, [
      { type: "run", run: makeRun({ id: "run-1", phase: "checking", checked: 10, ms: 5000 }) },
      { type: "views", run: "run-1", views: [makeView("v-1", { status: "ok", changed: true })] },
      // Stale older snapshots arriving late:
      { type: "run", run: makeRun({ id: "run-1", phase: "mapping", checked: 2, ms: 1000 }) },
      { type: "run", run: makeRun({ id: "run-1", phase: "checking", checked: 4, ms: 2000 }) },
      { type: "views", run: "run-1", views: [makeView("v-1", { status: "waiting", changed: false })] },
    ]);

    expect(state.run?.phase).toBe("checking");
    expect(state.run?.checked).toBe(10);
    expect(state.run?.ms).toBe(5000);
    expect(state.views["v-1"]?.status).toBe("ok");
    expect(state.views["v-1"]?.changed).toBe(true);
  });

  it("is idempotent on duplicate events and merges the same bug across 24 views into 1 entry", () => {
    const placesA = Array.from({ length: 12 }, (_, i) => ({
      view: `v-${i}`,
      rects: [{ x: 4, y: 8, width: 40, height: 16 }],
    }));
    const placesB = Array.from({ length: 16 }, (_, i) => ({
      view: `v-${i + 8}`, // overlaps v-8..v-11 with placesA
      rects: [{ x: 4, y: 8, width: 40, height: 16 }],
    }));

    const state = applyFrontEvents(createFrontStoreState(PROJECT), [
      { type: "run", run: makeRun({ id: "run-1", views: 24 }) },
      { type: "states", run: "run-1", states: [makeState("st-cat", "Katalog")] },
      { type: "states", run: "run-1", states: [makeState("st-cat", "Katalog")] },
      { type: "problems", run: "run-1", problems: [makeProblem("p-de", { places: placesA })] },
      { type: "problems", run: "run-1", problems: [makeProblem("p-de", { places: placesB })] },
      // Duplicate batch
      { type: "problems", run: "run-1", problems: [makeProblem("p-de", { places: placesA })] },
    ]);

    expect(state.stateOrder).toEqual(["st-cat"]);
    expect(state.problemOrder).toEqual(["p-de"]);
    expect(state.problems["p-de"]?.places).toHaveLength(24);
    expect(state.problems["p-de"]?.places[8]?.rects).toHaveLength(1);
  });

  it("preserves partial progress and findings on an interrupted run (stopped)", () => {
    const state = applyFrontEvents(createFrontStoreState(PROJECT), [
      { type: "run", run: makeRun({ id: "run-1", phase: "checking", views: 336, checked: 184, ms: 23000 }) },
      { type: "problems", run: "run-1", problems: [makeProblem("p-1")] },
      {
        type: "run",
        run: makeRun({
          id: "run-1",
          phase: "stopped",
          views: 336,
          checked: 184,
          problems: 1,
          ms: 23000,
          reason: "Zatrzymano po zmianie plików.",
        }),
      },
    ]);

    expect(state.run?.phase).toBe("stopped");
    expect(state.run?.checked).toBe(184);
    expect(state.run?.reason).toContain("zmianie plików");
    expect(selectActiveProblems(state)).toHaveLength(1);
  });

  it("handles a new run starting mid-old-run and ignores late events from the old run", () => {
    let state = createFrontStoreState(PROJECT);
    state = applyFrontEvents(state, [
      { type: "run", run: makeRun({ id: "run-old", phase: "checking", startedAt: 1000, views: 100, checked: 40 }) },
      { type: "views", run: "run-old", views: [makeView("v-old", { status: "checking" })] },
      { type: "problems", run: "run-old", problems: [makeProblem("p-old")] },
      // New run starts before run-old finished:
      { type: "run", run: makeRun({ id: "run-new", phase: "checking", startedAt: 2000, views: 100, checked: 5 }) },
      // Late events from run-old must be dropped:
      { type: "run", run: makeRun({ id: "run-old", phase: "done", startedAt: 1000, views: 100, checked: 100 }) },
      { type: "problems", run: "run-old", problems: [makeProblem("p-stale")] },
      { type: "views", run: "run-old", views: [makeView("v-old", { status: "problem" })] },
    ]);

    expect(state.run?.id).toBe("run-new");
    expect(state.run?.phase).toBe("checking");
    expect(state.problems["p-stale"]).toBeUndefined();
    expect(state.problems["p-old"]).toBeUndefined();
    expect(state.views["v-old"]?.status).toBe("checking");
  });

  it("marks a previously fixed problem as 'back' when it reappears in a later run", () => {
    let state = createFrontStoreState(PROJECT);
    state = applyFrontEvents(state, [
      { type: "run", run: makeRun({ id: "run-1", startedAt: 1000, phase: "done" }) },
      { type: "problems", run: "run-1", problems: [makeProblem("p-cart", { status: "fixed" })] },
      // Later run detects p-cart again with status "new"
      { type: "run", run: makeRun({ id: "run-2", startedAt: 2000, phase: "done", problems: 1 }) },
      { type: "problems", run: "run-2", problems: [makeProblem("p-cart", { status: "new" })] },
    ]);

    expect(state.problems["p-cart"]?.status).toBe("back");
    const sorted = selectSortedProblems(state);
    expect(sorted[0]?.id).toBe("p-cart");
  });

  it("remembers 'kept' (To celowe) across runs and supports undo", () => {
    let state = createFrontStoreState(PROJECT);
    state = applyFrontEvents(state, [
      { type: "run", run: makeRun({ id: "run-1", startedAt: 1000, phase: "done" }) },
      { type: "problems", run: "run-1", problems: [makeProblem("p-kept")] },
    ]);

    state = setProblemKept(state, "p-kept", true);
    expect(state.problems["p-kept"]?.status).toBe("kept");
    expect(selectActiveProblems(state)).toHaveLength(0);

    // Engine reports p-kept again in run-2 -> stays kept
    state = applyFrontEvents(state, [
      { type: "run", run: makeRun({ id: "run-2", startedAt: 2000, phase: "done" }) },
      { type: "problems", run: "run-2", problems: [makeProblem("p-kept", { status: "new" })] },
    ]);
    expect(state.problems["p-kept"]?.status).toBe("kept");

    // Undo restores it
    state = setProblemKept(state, "p-kept", false);
    expect(state.problems["p-kept"]?.status).toBe("new");
    expect(selectActiveProblems(state)).toHaveLength(1);
  });

  it("supports mapping phase with unknown total transitioning into checking and fast incremental runs", () => {
    const fullViews = Array.from({ length: 336 }, (_, i) =>
      makeView(`v-${i}`, {
        state: i < 12 ? "st-cart" : "st-home",
        status: "ok",
      }),
    );

    let state = createFrontStoreState(PROJECT);
    // 1. Mapping phase: views total is 0 (unknown), states grow
    state = applyFrontEvents(state, [
      { type: "run", run: makeRun({ id: "run-map", startedAt: 1000, phase: "mapping", states: 1, views: 0 }) },
      { type: "states", run: "run-map", states: [makeState("st-cart", "Koszyk", ["src/pages/Cart.tsx"])] },
      { type: "states", run: "run-map", states: [makeState("st-home", "Start", ["src/pages/Home.tsx"])] },
    ]);
    expect(state.run?.phase).toBe("mapping");
    expect(state.run?.states).toBe(2);
    expect(selectRunScope(state).isIncremental).toBe(false);

    // 2. Map finishes -> checking all 336 views -> done
    state = applyFrontEvents(state, [
      { type: "run", run: makeRun({ id: "run-map", startedAt: 1000, phase: "checking", states: 2, views: 336 }) },
      { type: "views", run: "run-map", views: fullViews },
      { type: "run", run: makeRun({ id: "run-map", startedAt: 1000, phase: "done", states: 2, views: 336, checked: 336 }) },
    ]);
    expect(state.mappedViewCount).toBe(336);

    // 3. Fast incremental run after editing src/pages/Cart.tsx: only 12 of 336 views checked
    const fastViews = fullViews.slice(0, 12).map((v) => ({ ...v, status: "checking" as const }));
    state = applyFrontEvents(state, [
      { type: "run", run: makeRun({ id: "run-fast", startedAt: 5000, phase: "checking", states: 1, views: 12, checked: 6 }) },
      { type: "views", run: "run-fast", views: fastViews },
    ]);

    const scope = selectRunScope(state);
    expect(scope.isIncremental).toBe(true);
    expect(scope.runViews).toBe(12);
    expect(scope.totalMappedViews).toBe(336);
    expect(scope.changedFiles).toEqual(["src/pages/Cart.tsx"]);
    expect(selectFilteredViews(state, DEFAULT_FRONT_FILTERS, true)).toHaveLength(12);
    expect(selectFilteredViews(state, DEFAULT_FRONT_FILTERS, false)).toHaveLength(336);
  });

  it("filters views by screen, size, theme, language, and onlyProblems", () => {
    const state = applyFrontEvents(createFrontStoreState(PROJECT), [
      { type: "run", run: makeRun({ id: "run-1", phase: "done", views: 3, checked: 3 }) },
      {
        type: "states",
        run: "run-1",
        states: [makeState("st-a", "Koszyk"), makeState("st-b", "Katalog")],
      },
      {
        type: "views",
        run: "run-1",
        views: [
          makeView("v-1", { state: "st-a", size: "phone", theme: "dark", language: "de", status: "problem" }),
          makeView("v-2", { state: "st-a", size: "desktop", theme: "light", language: "pl", status: "ok" }),
          makeView("v-3", { state: "st-b", size: "phone", theme: "dark", language: "de", status: "ok" }),
        ],
      },
      { type: "problems", run: "run-1", problems: [makeProblem("p-1", { places: [{ view: "v-1", rects: [] }] })] },
    ]);

    expect(
      selectFilteredViews(state, { ...DEFAULT_FRONT_FILTERS, screen: "Koszyk", size: "phone", theme: "dark", language: "de", onlyProblems: true }).map((v) => v.id),
    ).toEqual(["v-1"]);
    expect(formatDuration(42000)).toBe("00:42");
  });
});
