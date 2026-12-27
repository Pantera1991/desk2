import { describe, expect, it } from "vitest";
import type {
  FrontDataMode,
  FrontKind,
  FrontProblem,
  FrontProject,
  FrontReason,
  FrontRun,
  FrontSkipped,
  FrontSnapshot,
  FrontState,
  FrontView,
} from "@desk2/protocol";
import {
  DEFAULT_FRONT_FILTERS,
  applyFrontEvent,
  applyFrontEvents,
  createFrontStoreState,
  formatDuration,
  hydrateFrontSnapshot,
  selectCleanVerdict,
  selectDataModes,
  selectFilteredViews,
  selectOpenProblems,
  selectOpenProblemsByView,
  selectSortedProblems,
  selectThemes,
  selectViewCounts,
  setProblemKept,
} from "./frontState";
import {
  FRONT_DATA_MODE_LABEL,
  FRONT_KIND_WHY,
  FRONT_REASON_TEXT,
  FRONT_SKIPPED_WHY,
  changedCleanWithOpenSentence,
  countLanguages,
  countProblems,
  countScreens,
  countThemes,
  countViews,
  foundStatesLabel,
  frontThemeLabel,
} from "./frontText";

const PROJECT: FrontProject = {
  root: "/proj/tea-shop",
  dir: "",
  label: "React + Vite",
  start: "pnpm dev",
  screens: 3,
  sizes: ["desktop", "phone"],
  themes: ["light", "dark", "sepia"],
  languages: ["pl", "de"],
  dataModes: ["normal", "empty", "long"],
  allowed: true,
};

function mkRun(over: Partial<FrontRun> = {}): FrontRun {
  return {
    id: "run-1",
    scope: "all",
    changedFiles: [],
    phase: "done",
    startedAt: 1000,
    ms: 5000,
    states: 2,
    views: 2,
    checked: 2,
    changed: 0,
    problems: 0,
    skipped: [],
    ...over,
  };
}

function mkState(id: string, screen: string, files: string[] = ["src/App.tsx"]): FrontState {
  return { id, screen, name: "", steps: [{ act: "open", target: "/" }], files };
}

function mkView(id: string, state: string, over: Partial<FrontView> = {}): FrontView {
  return {
    id,
    state,
    size: "phone",
    theme: "light",
    language: "pl",
    data: "normal",
    status: "ok",
    changed: false,
    shot: { name: `${id}@1`, width: 390, height: 844 },
    ...over,
  };
}

function mkProblem(id: string, viewIds: string[], over: Partial<FrontProblem> = {}): FrontProblem {
  return {
    id,
    kind: "off-screen",
    severity: "high",
    title: { pl: `Problem ${id}`, en: `Problem ${id}` },
    places: viewIds.map((view) => ({ view, rects: [{ x: 10, y: 20, width: 100, height: 40 }] })),
    status: "new",
    ...over,
  };
}

describe("frontState reducer (shared contract)", () => {
  it("hydrates cleanly from a saved FrontSnapshot", () => {
    const snap: FrontSnapshot = {
      project: PROJECT,
      run: mkRun({ id: "run-snap", scope: "changed", changedFiles: ["src/Cart.tsx"], views: 1, checked: 1, problems: 1 }),
      states: [
        mkState("st-cart", "Koszyk", ["src/Cart.tsx"]),
        mkState("st-home", "Start", ["src/Home.tsx"]),
      ],
      views: [
        mkView("v-cart", "st-cart", { status: "ok", changed: true }),
        mkView("v-home", "st-home", { status: "problem" }),
      ],
      problems: [mkProblem("p-home", ["v-home"])],
    };

    const s = hydrateFrontSnapshot(snap);
    expect(s.run?.id).toBe("run-snap");
    expect(s.stateOrder).toEqual(["st-cart", "st-home"]);
    expect(s.viewOrder).toEqual(["v-cart", "v-home"]);
    expect(s.runViewIds).toEqual({ "v-cart": true });
    expect(selectOpenProblems(s)).toHaveLength(1);
    expect(selectCleanVerdict(s).kind).toBe("changed-clean-with-open");
  });

  it("keeps open problems in unchecked views after a fast changed run (never false clean)", () => {
    const initial = applyFrontEvents(createFrontStoreState(PROJECT), [
      { type: "run", run: mkRun({ id: "run-1", scope: "all", startedAt: 1000, problems: 2 }) },
      {
        type: "states",
        run: "run-1",
        states: [
          mkState("st-cart", "Koszyk", ["src/Cart.tsx"]),
          mkState("st-home", "Start", ["src/Home.tsx"]),
        ],
      },
      {
        type: "views",
        run: "run-1",
        views: [
          mkView("v-cart", "st-cart", { status: "problem" }),
          mkView("v-home", "st-home", { status: "problem" }),
        ],
      },
      {
        type: "problems",
        run: "run-1",
        problems: [
          mkProblem("p-cart", ["v-cart"]),
          mkProblem("p-home", ["v-home"]),
        ],
      },
    ]);

    // Fast run checks only Cart.tsx, fixes p-cart, leaves p-home untouched in Home.tsx
    const afterFast = applyFrontEvents(initial, [
      {
        type: "run",
        run: mkRun({
          id: "run-2",
          scope: "changed",
          changedFiles: ["src/Cart.tsx"],
          phase: "checking",
          startedAt: 2000,
          states: 1,
          views: 1,
          checked: 0,
          problems: 2,
        }),
      },
      {
        type: "views",
        run: "run-2",
        views: [mkView("v-cart", "st-cart", { status: "ok", changed: true, shot: { name: "v-cart@2", width: 390, height: 844 } })],
      },
      {
        type: "problems",
        run: "run-2",
        problems: [mkProblem("p-cart", ["v-cart"], { status: "fixed" })],
      },
      {
        type: "run",
        run: mkRun({
          id: "run-2",
          scope: "changed",
          changedFiles: ["src/Cart.tsx"],
          phase: "done",
          startedAt: 2000,
          states: 1,
          views: 1,
          checked: 1,
          changed: 1,
          problems: 1,
        }),
      },
    ]);

    // Untouched problem p-home MUST remain open!
    expect(selectOpenProblems(afterFast).map((p) => p.id)).toEqual(["p-home"]);
    const verdict = selectCleanVerdict(afterFast);
    expect(verdict.kind).toBe("changed-clean-with-open");
    expect(verdict.openCount).toBe(1);
    expect(changedCleanWithOpenSentence(9, "pl")).toBe("W zmienionych widokach nic nowego, w projekcie nadal 9 problemów.");
  });

  it("never marks failed or waiting views as clean", () => {
    const withFailed = applyFrontEvents(createFrontStoreState(PROJECT), [
      { type: "run", run: mkRun({ phase: "done", views: 2, checked: 2, problems: 0 }) },
      { type: "states", run: "run-1", states: [mkState("st-1", "Start")] },
      {
        type: "views",
        run: "run-1",
        views: [
          mkView("v-1", "st-1", { status: "ok" }),
          mkView("v-2", "st-1", { status: "failed" }),
        ],
      },
    ]);

    expect(selectViewCounts(Object.values(withFailed.views))).toEqual({
      total: 2,
      ok: 1,
      problem: 0,
      failed: 1,
      waiting: 0,
    });
    expect(selectCleanVerdict(withFailed).kind).toBe("incomplete-views");

    const withWaiting = applyFrontEvent(withFailed, {
      type: "views",
      run: "run-1",
      views: [mkView("v-2", "st-1", { status: "waiting" })],
    });
    expect(selectCleanVerdict(withWaiting).kind).toBe("incomplete-views");
  });

  it("returns 'repaired' verdict (not 'clean') when all problems are fixed", () => {
    const repaired = applyFrontEvents(createFrontStoreState(PROJECT), [
      { type: "run", run: mkRun({ phase: "done", views: 2, checked: 2, problems: 0 }) },
      { type: "states", run: "run-1", states: [mkState("st-1", "Start")] },
      {
        type: "views",
        run: "run-1",
        views: [
          mkView("v-1", "st-1", { status: "ok", changed: true }),
          mkView("v-2", "st-1", { status: "ok", changed: true }),
        ],
      },
      {
        type: "problems",
        run: "run-1",
        problems: [
          mkProblem("p-1", ["v-1"], { status: "fixed" }),
          mkProblem("p-2", ["v-2"], { status: "fixed" }),
        ],
      },
    ]);

    const verdict = selectCleanVerdict(repaired);
    expect(verdict.kind).toBe("repaired");
    expect(verdict.fixedCount).toBe(2);
  });

  it("handles 'gone' events by removing deleted states, views, and problems so counts shrink", () => {
    const s1 = applyFrontEvents(createFrontStoreState(PROJECT), [
      { type: "run", run: mkRun({ id: "run-1", views: 3, checked: 3, problems: 1 }) },
      {
        type: "states",
        run: "run-1",
        states: [mkState("st-1", "Start"), mkState("st-old", "Stary ekran")],
      },
      {
        type: "views",
        run: "run-1",
        views: [
          mkView("v-1", "st-1"),
          mkView("v-old-1", "st-old", { status: "problem" }),
          mkView("v-old-2", "st-old"),
        ],
      },
      { type: "problems", run: "run-1", problems: [mkProblem("p-old", ["v-old-1"])] },
    ]);

    expect(s1.viewOrder).toHaveLength(3);
    expect(s1.problemOrder).toHaveLength(1);

    const s2 = applyFrontEvent(s1, {
      type: "gone",
      run: "run-1",
      states: ["st-old"],
      views: ["v-old-1", "v-old-2"],
      problems: ["p-old"],
    });

    expect(s2.stateOrder).toEqual(["st-1"]);
    expect(s2.viewOrder).toEqual(["v-1"]);
    expect(s2.problemOrder).toEqual([]);
    expect(s2.states["st-old"]).toBeUndefined();
    expect(s2.views["v-old-1"]).toBeUndefined();
    expect(selectCleanVerdict(s2).kind).toBe("clean");
  });

  it("replaces items wholesale by id without merging stale places and drops late events from superseded runs", () => {
    const s1 = applyFrontEvents(createFrontStoreState(PROJECT), [
      { type: "run", run: mkRun({ id: "run-1", startedAt: 1000 }) },
      { type: "problems", run: "run-1", problems: [mkProblem("p-1", ["v-1", "v-2", "v-3"])] },
      // Updated problem now only occurs on v-2 (engine sends the complete newest places array)
      { type: "problems", run: "run-1", problems: [mkProblem("p-1", ["v-2"])] },
      // New run starts
      { type: "run", run: mkRun({ id: "run-2", startedAt: 2000, phase: "checking" }) },
      // Stale event from superseded run-1 must be ignored
      { type: "problems", run: "run-1", problems: [mkProblem("p-1", ["v-1", "v-2", "v-3"], { status: "back" })] },
    ]);

    expect(s1.problems["p-1"].places.map((pl) => pl.view)).toEqual(["v-2"]);
    expect(s1.problems["p-1"].status).toBe("new");
    expect(s1.run?.id).toBe("run-2");
  });

  it("supports data mode & custom theme filtering, sorting, and kept/undo", () => {
    const s = applyFrontEvents(createFrontStoreState(PROJECT), [
      { type: "run", run: mkRun() },
      { type: "states", run: "run-1", states: [mkState("st-1", "Start")] },
      {
        type: "views",
        run: "run-1",
        views: [
          mkView("v-norm", "st-1", { data: "normal", theme: "sepia" }),
          mkView("v-empty", "st-1", { data: "empty", theme: "dark", status: "problem" }),
          mkView("v-long", "st-1", { data: "long", theme: "contrast" }),
        ],
      },
      {
        type: "problems",
        run: "run-1",
        problems: [
          mkProblem("p-low", ["v-norm"], { severity: "low" }),
          mkProblem("p-high", ["v-empty"], { severity: "high", status: "back" }),
        ],
      },
    ]);

    expect(selectDataModes(s)).toEqual(["normal", "empty", "long"]);
    expect(selectThemes(s)).toEqual(["light", "dark", "sepia", "contrast"]);
    expect(selectFilteredViews(s, { ...DEFAULT_FRONT_FILTERS, data: "empty" }).map((v) => v.id)).toEqual(["v-empty"]);
    expect(selectFilteredViews(s, { ...DEFAULT_FRONT_FILTERS, theme: "sepia" }).map((v) => v.id)).toEqual(["v-norm"]);
    expect(selectSortedProblems(s).map((p) => p.id)).toEqual(["p-high", "p-low"]);
    expect(selectOpenProblemsByView(s).get("v-empty")?.[0]?.id).toBe("p-high");

    const kept = setProblemKept(s, "p-high", true);
    expect(kept.problems["p-high"].status).toBe("kept");
    const undone = setProblemKept(kept, "p-high", false);
    expect(undone.problems["p-high"].status).toBe("back");
    expect(formatDuration(125_000)).toBe("02:05");
  });
});

describe("frontText plurals, themes, and exhaustive PL/EN dictionaries", () => {
  it("declines Polish and English plurals properly for 1, 2, 5, 12, 22, 25", () => {
    const cases: [number, string, string, string, string][] = [
      [1, "1 ekran", "1 screen", "1 motyw", "znaleziony stan"],
      [2, "2 ekrany", "2 screens", "2 motywy", "znalezione stany"],
      [5, "5 ekranów", "5 screens", "5 motywów", "znalezionych stanów"],
      [12, "12 ekranów", "12 screens", "12 motywów", "znalezionych stanów"],
      [22, "22 ekrany", "22 screens", "22 motywy", "znalezione stany"],
      [25, "25 ekranów", "25 screens", "25 motywów", "znalezionych stanów"],
    ];
    for (const [n, plScr, enScr, plTh, plFound] of cases) {
      expect(countScreens(n, "pl")).toBe(plScr);
      expect(countScreens(n, "en")).toBe(enScr);
      expect(countThemes(n, "pl")).toBe(plTh);
      expect(foundStatesLabel(n, "pl")).toBe(plFound);
    }

    expect(countLanguages(3, "pl")).toBe("3 języki");
    expect(countViews(3, "pl")).toBe("3 widoki");
    expect(countViews(24, "pl")).toBe("24 widoki");
    expect(countProblems(2, "pl")).toBe("2 problemy");
    expect(countProblems(5, "pl")).toBe("5 problemów");
    expect(countProblems(22, "pl")).toBe("22 problemy");
  });

  it("keeps custom theme names untouched", () => {
    expect(frontThemeLabel("light", "pl")).toBe("Jasny");
    expect(frontThemeLabel("dark", "en")).toBe("Dark");
    expect(frontThemeLabel("sepia", "pl")).toBe("sepia");
    expect(frontThemeLabel("high-contrast", "en")).toBe("high-contrast");
  });

  it("provides non-empty PL and EN text for all 17 FrontKind, 8 FrontReason, 4 skipped reasons, and 4 data modes", () => {
    const allKinds: FrontKind[] = [
      "page-wide", "text-cut", "text-spill", "text-ellipsis", "overlap", "off-screen",
      "contrast", "touch-target", "broken-image", "blank", "loading", "leak",
      "no-name", "odd-one", "js-error", "request-failed", "dead-click",
    ];
    expect(Object.keys(FRONT_KIND_WHY).sort()).toEqual([...allKinds].sort());
    for (const k of allKinds) {
      expect(FRONT_KIND_WHY[k].pl.trim().length, `pl:${k}`).toBeGreaterThan(10);
      expect(FRONT_KIND_WHY[k].en.trim().length, `en:${k}`).toBeGreaterThan(10);
    }

    const allReasons: FrontReason[] = [
      "packages", "command", "code", "timeout", "browser", "lost", "limit", "person", "turn", "closed",
    ];
    expect(Object.keys(FRONT_REASON_TEXT).sort()).toEqual([...allReasons].sort());
    for (const r of allReasons) {
      expect(FRONT_REASON_TEXT[r].pl.trim().length, `pl:${r}`).toBeGreaterThan(10);
      expect(FRONT_REASON_TEXT[r].en.trim().length, `en:${r}`).toBeGreaterThan(10);
    }

    const allSkipped: FrontSkipped["why"][] = ["login", "server", "time", "unreachable"];
    expect(Object.keys(FRONT_SKIPPED_WHY).sort()).toEqual([...allSkipped].sort());
    for (const w of allSkipped) {
      expect(FRONT_SKIPPED_WHY[w].pl.trim().length, `pl:${w}`).toBeGreaterThan(3);
      expect(FRONT_SKIPPED_WHY[w].en.trim().length, `en:${w}`).toBeGreaterThan(3);
    }

    const allData: FrontDataMode[] = ["normal", "empty", "error", "long"];
    expect(Object.keys(FRONT_DATA_MODE_LABEL).sort()).toEqual([...allData].sort());
    for (const d of allData) {
      expect(FRONT_DATA_MODE_LABEL[d].pl.trim().length, `pl:${d}`).toBeGreaterThan(2);
      expect(FRONT_DATA_MODE_LABEL[d].en.trim().length, `en:${d}`).toBeGreaterThan(2);
    }
  });
});
