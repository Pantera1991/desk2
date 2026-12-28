// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FrontProblem, FrontReason, FrontSnapshot, ProofView } from "@desk2/protocol";
import { ProofCard } from "@/components/ProofCard";
import { buildFrontProofModel, FrontAutoFixSummary } from "./FrontProofParts";
import {
  getFrontStore,
  resetFrontStores,
  setFrontDataSource,
  type FrontDataSource,
} from "@/lib/frontSource";
import { hydrateFrontSnapshot } from "./frontState";
import { api } from "@/lib/api";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeProofView(overrides: Partial<ProofView> = {}): ProofView {
  return {
    projectRoot: "/proj/shop",
    cwd: "/proj/shop",
    codeState: { fingerprint: "fp-1", head: "a4c81e", dirty: false, label: "main (a4c81e)" },
    discovered: [],
    confirmed: [
      {
        id: "test",
        name: "Testy",
        command: "pnpm test",
        source: "package.json",
        confirmedAtMs: 1_700_000_000_000,
        baseline: {},
        cwd: "/proj/shop",
      },
    ],
    scriptChanges: {},
    needsConfirmation: false,
    overall: "passed",
    stale: false,
    testAudit: { baseRef: null, warnings: [] },
    run: {
      runId: "proof-run-1",
      projectRoot: "/proj/shop",
      cwd: "/proj/shop",
      codeState: { fingerprint: "fp-1", head: "a4c81e", dirty: false, label: "main (a4c81e)" },
      startedAtMs: 1_700_000_000_000,
      finishedAtMs: 1_700_000_005_000,
      checks: [
        {
          id: "test",
          name: "Testy",
          command: "pnpm test",
          source: "package.json",
          cwd: "/proj/shop",
          status: "passed",
          exitCode: 0,
          durationMs: 4000,
          finishedAtMs: 1_700_000_004_000,
          output: "",
          timedOut: false,
        },
      ],
    },
    ...overrides,
  };
}

function makeFrontSnapshot(overrides: Partial<FrontSnapshot> = {}): FrontSnapshot {
  return {
    project: {
      root: "/proj/shop",
      dir: "",
      label: "React + Vite",
      start: "pnpm dev",
      screens: 4,
      sizes: ["desktop", "phone"],
      themes: ["light", "dark"],
      languages: ["pl", "en"],
      dataModes: ["normal"],
      allowed: true,
    },
    run: {
      id: "run-1",
      scope: "changed",
      changedFiles: ["src/Cart.tsx"],
      phase: "done",
      startedAt: 1000,
      ms: 41000,
      states: 4,
      views: 12,
      checked: 12,
      changed: 2,
      problems: 0,
      skipped: [],
    },
    states: [
      { id: "st-cart", screen: "Koszyk", name: "", steps: [], files: ["src/Cart.tsx"] },
      { id: "st-home", screen: "Start", name: "", steps: [], files: ["src/Home.tsx"] },
    ],
    views: [
      {
        id: "v-cart",
        state: "st-cart",
        size: "desktop",
        theme: "light",
        language: "pl",
        data: "normal",
        status: "ok",
        changed: true,
        shot: { name: "after-cart.png", width: 1280, height: 800 },
        before: { name: "before-cart.png", width: 1280, height: 800 },
      },
      {
        id: "v-home",
        state: "st-home",
        size: "desktop",
        theme: "light",
        language: "pl",
        data: "normal",
        status: "ok",
        changed: false,
        shot: { name: "home.png", width: 1280, height: 800 },
      },
    ],
    problems: [],
    ...overrides,
  };
}

function makeSource(snap: FrontSnapshot | null): FrontDataSource {
  return {
    async snapshot() {
      return snap;
    },
    subscribe() {
      return () => {};
    },
    getShotUrl(_p, name) {
      return `data:image/svg+xml,<svg/>#${name}`;
    },
    async allowAndStart() {},
    async startCheck() {},
    async stopCheck() {},
    async fixProblem() {},
    async fixAll() {},
    async keepProblem() {},
    async undoKeep() {},
    async askAgentStart() {},
    async prepareSampleData() {},
    async switchAccount() {},
  };
}

describe("ProofCard & Front appearance proof (items 8-12)", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    resetFrontStores();
    vi.spyOn(api, "proofView").mockResolvedValue(null as unknown as ProofView);
    vi.spyOn(api, "onProofChanged").mockResolvedValue(() => {});
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    setFrontDataSource(null);
    resetFrontStores();
    vi.restoreAllMocks();
  });

  it("8. renders Wygląd row with counts, duration, Otwórz ścianę button, and zoomable Before/After pair", async () => {
    const snap = makeFrontSnapshot();
    setFrontDataSource(makeSource(snap));
    const onOpenWall = vi.fn();

    await act(async () => {
      root.render(
        <ProofCard
          cwd="/proj/shop"
          inChat
          initialView={makeProofView()}
          onOpenWall={onOpenWall}
        />,
      );
    });

    // Before/After thumbnails above lists
    const shotBtns = host.querySelectorAll<HTMLButtonElement>(".dw-shot-btn");
    expect(shotBtns.length).toBe(2);

    // Clicking enlarges in a zoom dialog
    await act(async () => shotBtns[0].click());
    expect(host.querySelector('[role="dialog"] .dw-zoom-img')).not.toBeNull();

    // Row in Sprawdzone with counts, duration and Otwórz ścianę button
    expect(host.querySelector(".is-tak")?.textContent).toContain("12");
    expect(host.querySelector(".is-tak")?.textContent).toContain("41 s");
    const openWallBtn = host.querySelector<HTMLButtonElement>(".dw-open-wall")!;
    expect(openWallBtn).not.toBeNull();
    await act(async () => openWallBtn.click());
    expect(onOpenWall).toHaveBeenCalledTimes(1);
  });

  it("9. honest states: never green when skipped/unchecked, and pre-existing problems are counted separately", () => {
    const tr = (s: string) => s;

    // Queued with reason
    const queued = buildFrontProofModel(null, { queued: true, reason: "czeka na inny projekt" }, [], tr, "pl");
    expect(queued?.section).toBe("active");
    expect(queued?.subtitle).toContain("czeka na inny projekt");

    // Failed to start with reason
    const failedSnap = makeFrontSnapshot({
      run: {
        ...makeFrontSnapshot().run!,
        phase: "failed",
        reason: "packages",
      },
    });
    for (const reason of ["packages", "command"] as const) {
      const unavailable = makeFrontSnapshot({ run: { ...failedSnap.run!, reason } });
      const model = buildFrontProofModel(hydrateFrontSnapshot(unavailable), null, [], tr, "pl");
      expect(model?.section).toBe("notRun");
      expect(model?.title).toBe("Wygląd: nie sprawdzono");
    }
    const broken = makeFrontSnapshot({ run: { ...failedSnap.run!, reason: "code" } });
    const failed = buildFrontProofModel(hydrateFrontSnapshot(broken), null, [], tr, "pl");
    expect(failed?.section).toBe("failed");
    expect(failed?.title).toContain("nie wstało");
    expect(failed?.subtitle).toContain("błąd w kodzie");

    // Skipped / incomplete -> MUST be in "notRun" (Niesprawdzone), NEVER "passed"
    const incompleteSnap = makeFrontSnapshot({
      run: {
        ...makeFrontSnapshot().run!,
        skipped: [{ what: "/admin", why: "login" }],
      },
    });
    const incomplete = buildFrontProofModel(hydrateFrontSnapshot(incompleteSnap), null, [], tr, "pl");
    expect(incomplete?.section).toBe("notRun");
    expect(incomplete?.subtitle).toContain("Nie wszystko sprawdzone");

    // Pre-existing problem outside changed files -> does NOT fail the current change, counted separately
    const preExistingProb: FrontProblem = {
      id: "p-old",
      kind: "contrast",
      severity: "low",
      title: { pl: "Słaby kontrast", en: "Low contrast" },
      places: [{ view: "v-home", rects: [] }],
      status: "new",
    };
    const preSnap = makeFrontSnapshot({ problems: [preExistingProb] });
    const withPre = buildFrontProofModel(hydrateFrontSnapshot(preSnap), null, [], tr, "pl");
    expect(withPre?.section).toBe("passed");
    expect(withPre?.title).toContain("0 problemów");
    expect(withPre?.subtitle).toContain("wcześniej w projekcie: 1 problem (nie z tej zmiany)");
  });

  it("10. renders collapsed auto-fix summary row above reply when issues were fixed before done", async () => {
    const fixed: FrontProblem[] = [
      {
        id: "p-1",
        kind: "text-cut",
        severity: "high",
        title: { pl: "Ucięty przycisk w wersji niemieckiej", en: "Cut button in German" },
        places: [],
        file: "src/Cart.tsx",
        status: "fixed",
      },
    ];

    await act(async () => {
      root.render(<FrontAutoFixSummary cwd="/proj/shop" items={fixed} />);
    });

    const details = host.querySelector<HTMLDetailsElement>(".dw-autofix")!;
    expect(details).not.toBeNull();
    expect(details.open).toBe(false); // collapsed by default
    expect(details.querySelector("summary")?.textContent).toContain("1");
    expect(details.textContent).toContain("src/Cart.tsx");
  });

  it("12. ProofCard transitions cleanly from no data -> data -> newer run without hook-order errors", async () => {
    const snap1 = makeFrontSnapshot();
    setFrontDataSource(makeSource(null));

    // Step 1: no data
    await act(async () => {
      root.render(<ProofCard cwd="/proj/shop" inChat initialView={null} />);
    });
    expect(host.innerHTML).toBe("");

    // Step 2: populated ProofView + run-1
    await act(async () => {
      getFrontStore("/proj/shop").hydrate(snap1);
      root.render(<ProofCard cwd="/proj/shop" inChat initialView={makeProofView()} />);
    });
    expect(host.textContent).toContain("41 s");

    // Step 3: newer run-2 via applyEvents
    await act(async () => {
      getFrontStore("/proj/shop").applyEvents([
        {
          type: "run",
          run: {
            ...snap1.run!,
            id: "run-2",
            startedAt: 2000,
            ms: 19000,
            checked: 15,
          },
        },
      ]);
      root.render(
        <ProofCard
          cwd="/proj/shop"
          inChat
          initialView={makeProofView({ codeState: { fingerprint: "fp-2", head: "b7d92f", dirty: false, label: "main (b7d92f)" } })}
        />,
      );
    });
    expect(host.textContent).toContain("19 s");
    expect(host.textContent).toContain("15");
  });

  const problem: FrontProblem = {
    id: "p-new", kind: "contrast", severity: "low", title: { pl: "Słaby kontrast", en: "Low contrast" },
    places: [{ view: "v-cart", rects: [] }], status: "new",
  };

  it("M-27: passing commands are not a green card while the look has a problem or is still being checked", async () => {
    const draw = async (snap: FrontSnapshot) => {
      resetFrontStores();
      setFrontDataSource(makeSource(snap));
      await act(async () => { root.render(<ProofCard key={Math.random()} cwd="/proj/shop" inChat initialView={makeProofView()} />); });
      return host.querySelector<HTMLElement>("article.dw")!;
    };
    expect((await draw(makeFrontSnapshot())).dataset.stan).toBe("ok");
    const bad = await draw(makeFrontSnapshot({ problems: [problem] }));
    expect(bad.dataset.stan).toBe("blad");
    expect(bad.querySelector("h3")?.textContent).toBe("Check failed");
    expect(bad.querySelector("header")?.textContent).toContain("1 problem");
    const busy = await draw(makeFrontSnapshot({ run: { ...makeFrontSnapshot().run!, phase: "checking" } }));
    expect(busy.dataset.stan).toBe("sprawdza");
    // Nobody agreed to look, or the check was interrupted: the commands have still passed.
    expect((await draw(makeFrontSnapshot({ run: { ...makeFrontSnapshot().run!, phase: "stopped", reason: "person" } }))).dataset.stan).toBe("ok");
  });

  it("M-26: only a check the person stopped says so", () => {
    const why = (reason: FrontReason, views = 12) =>
      buildFrontProofModel(hydrateFrontSnapshot(makeFrontSnapshot({ run: { ...makeFrontSnapshot().run!, phase: "stopped", reason, checked: 0, views } })), null, [], (s) => s, "pl")!.subtitle;
    expect(why("person")).toContain("zatrzymane przez Ciebie");
    expect(why("turn")).toContain("nowa wiadomość do agenta");
    expect(why("closed")).toContain("Desk albo sesja");
    expect(why("turn", 0)).not.toContain("0 / 0");
  });
});
