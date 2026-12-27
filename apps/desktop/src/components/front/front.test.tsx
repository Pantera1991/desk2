// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { FrontProject, FrontSnapshot } from "@desk2/protocol";
import { makeTr } from "@/i18n/tpl";
import {
  buildDemoScenario,
  createDemoShotResolver,
  type DemoSceneId,
} from "./frontDemo";
import { applyFrontEvents, hydrateFrontSnapshot, selectSortedProblems, type FrontStoreState } from "./frontState";
import { FrontScreensView, type FrontActions } from "./FrontView";

vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const trPl = makeTr("pl");
const trEn = makeTr("en");

function buildState(scene: DemoSceneId, playToEnd = true): {
  state: FrontStoreState;
  scenario: ReturnType<typeof buildDemoScenario>;
} {
  const scenario = buildDemoScenario(scene);
  let state = hydrateFrontSnapshot(scenario.snapshot);
  if (playToEnd && scenario.playbackEvents.length > 0) {
    state = applyFrontEvents(state, scenario.playbackEvents);
  }
  return { state, scenario };
}

function mountView(element: React.ReactElement): {
  container: HTMLDivElement;
  unmount: () => void;
} {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe("FrontScreensView", () => {
  it("renders first-run detection with proper PL/EN plurals and separate copy notice", () => {
    const { state } = buildState("detect");
    const resolver = createDemoShotResolver();

    const htmlPl = renderToStaticMarkup(
      <FrontScreensView state={state} getShotImage={resolver.getShotImage} lang="pl" tr={trPl} />,
    );
    expect(htmlPl).toContain("Front: React + Vite, 14 ekranów, 2 motywy, 2 języki.");
    expect(htmlPl).toContain("osobnej kopii");
    expect(htmlPl).toContain("Uruchom i sprawdź ekrany");

    const htmlEn = renderToStaticMarkup(
      <FrontScreensView state={state} getShotImage={resolver.getShotImage} lang="en" tr={trEn} />,
    );
    expect(htmlEn).toContain("Frontend: React + Vite, 14 screens, 2 themes, 2 languages.");
    expect(htmlEn).toContain("separate copy");
    expect(htmlEn).toContain("Start and check screens");
  });

  it("names the variants absent from the initial desktop map and points to a full check", () => {
    const { state } = buildState("result");
    const id = state.viewOrder[0];
    const mapped: FrontStoreState = {
      ...state, run: { ...state.run!, scope: "map", phase: "done" }, viewOrder: [id],
      views: { [id]: { ...state.views[id], size: "desktop", theme: "light" } },
    };
    const html = (lang: "pl" | "en") => renderToStaticMarkup(
      <FrontScreensView state={mapped} lang={lang} tr={lang === "pl" ? trPl : trEn} />,
    );
    expect(html("pl")).toContain("Pominięte warianty to Telefon, Ciemny");
    expect(html("en")).toContain("It skipped Phone, Dark");
  });

  it("renders mapping phase with growing states count (no fake total) and one-time notice", () => {
    const scenario = buildDemoScenario("mapping");
    const partialEvents = scenario.playbackEvents.slice(0, 6);
    const state = applyFrontEvents(hydrateFrontSnapshot(scenario.snapshot), partialEvents);
    expect(state.run?.phase).toBe("mapping");

    const resolver = createDemoShotResolver();
    const html = renderToStaticMarkup(
      <FrontScreensView state={state} getShotImage={resolver.getShotImage} lang="pl" tr={trPl} />,
    );
    expect(html).toContain("Mapowanie projektu");
    expect(html).toContain("znalezionych stanów");
    expect(html).toContain("to potrzebne tylko raz");
    expect(html).not.toContain("/ 336");
  });

  it("keeps untouched open problems after a fast changed run and never reports false clean", () => {
    const { state } = buildState("fast", true);
    const resolver = createDemoShotResolver();

    const html = renderToStaticMarkup(
      <FrontScreensView state={state} getShotImage={resolver.getShotImage} lang="pl" tr={trPl} />,
    );
    expect(html).toContain("Szybki przebieg po zmianie");
    expect(html).toContain("12 / 336");
    expect(html).toContain("src/pages/Cart.tsx");
    expect(html).toContain("W zmienionych widokach nic nowego, w projekcie nadal 5 problemów.");
    expect(html).not.toContain("Nic nie znaleziono");
  });

  it("says 'Naprawione: 6' (not 'Nic nie znaleziono') after all problems are repaired", () => {
    const { state } = buildState("repair", true);
    const resolver = createDemoShotResolver();

    const htmlPl = renderToStaticMarkup(
      <FrontScreensView state={state} getShotImage={resolver.getShotImage} lang="pl" tr={trPl} />,
    );
    expect(htmlPl).toContain("Naprawione: 6");
    expect(htmlPl).not.toContain("Nic nie znaleziono");

    const htmlEn = renderToStaticMarkup(
      <FrontScreensView state={state} getShotImage={resolver.getShotImage} lang="en" tr={trEn} />,
    );
    expect(htmlEn).toContain("Fixed: 6");
    expect(htmlEn).not.toContain("No problems found");
  });

  it("keeps previous wall below a failed run card with collapsible log, and handles edge states", () => {
    const failed = buildState("edge-failed");
    const failedHtml = renderToStaticMarkup(
      <FrontScreensView
        state={failed.state}
        getShotImage={createDemoShotResolver().getShotImage}
        actions={{ onAskAgentStart: vi.fn(), onStartCheck: vi.fn() }}
        lang="pl"
        tr={trPl}
      />,
    );
    expect(failedHtml).toContain("Front projektu się nie uruchamia");
    expect(failedHtml).toContain("Pakiety projektu nie są jeszcze zainstalowane.");
    expect(failedHtml).toContain("Poprzednie wyniki są nadal widoczne poniżej.");
    expect(failedHtml).toContain("<details");
    expect(failedHtml).toContain("Pokaż szczegóły z uruchomienia");
    expect(failedHtml).toContain("vite-plugin-svg");
    // Previous problems & wall remain rendered underneath, without a bogus "checking 0 views" banner!
    expect(failedHtml).toContain("Problemy od najważniejszych");
    expect(failedHtml).toContain("Ściana widoków");
    expect(failedHtml).not.toContain("Szybki przebieg po zmianie");

    const clean = buildState("edge-clean");
    const cleanHtml = renderToStaticMarkup(
      <FrontScreensView
        state={clean.state}
        getShotImage={createDemoShotResolver().getShotImage}
        lang="pl"
        tr={trPl}
      />,
    );
    expect(cleanHtml).toContain("Nic nie znaleziono");
    expect(cleanHtml).toContain("Czego Desk nie sprawdza");

    const stopped = buildState("edge-stopped");
    const stoppedHtml = renderToStaticMarkup(
      <FrontScreensView
        state={stopped.state}
        getShotImage={createDemoShotResolver().getShotImage}
        lang="pl"
        tr={trPl}
      />,
    );
    expect(stoppedHtml).toContain("Sprawdzanie przerwane");
    expect(stoppedHtml).toContain("Sprawdzanie zostało zatrzymane przez Ciebie.");

    const aiLimit = buildState("edge-ai-limit");
    const aiLimitHtml = renderToStaticMarkup(
      <FrontScreensView
        state={aiLimit.state}
        getShotImage={createDemoShotResolver().getShotImage}
        aiLimit={aiLimit.scenario.aiLimit}
        actions={{ onFixAll: vi.fn(), onSwitchAccount: vi.fn() }}
        lang="pl"
        tr={trPl}
      />,
    );
    expect(aiLimitHtml).toContain("Limit AI wyczerpany — sprawdzanie działa dalej");
    expect(aiLimitHtml).toContain("Czeka na limit AI");
  });

  it("exposes clean accessible filter names, hides Data filter when single mode, and preserves custom theme names", () => {
    const singleDataProject: FrontProject = {
      root: "/proj/custom",
      dir: "",
      label: "Vue + Vite",
      start: "pnpm dev",
      screens: 1,
      sizes: ["desktop"],
      themes: ["light", "sepia"],
      languages: ["pl"],
      dataModes: ["normal"],
      allowed: true,
    };
    const snap: FrontSnapshot = {
      project: singleDataProject,
      run: {
        id: "r1",
        scope: "all",
        changedFiles: [],
        phase: "done",
        startedAt: 1,
        ms: 1000,
        states: 1,
        views: 2,
        checked: 2,
        changed: 0,
        problems: 1,
        skipped: [],
      },
      states: [{ id: "s1", screen: "Start", name: "", steps: [{ act: "open", target: "/" }], files: [] }],
      views: [
        {
          id: "v1",
          state: "s1",
          size: "desktop",
          theme: "sepia",
          language: "pl",
          data: "normal",
          status: "problem",
          changed: false,
          shot: { name: "thumb:v1@1", width: 520, height: 360 },
        },
        {
          id: "v2",
          state: "s1",
          size: "desktop",
          theme: "light",
          language: "pl",
          data: "normal",
          status: "ok",
          changed: false,
          shot: { name: "thumb:v2@1", width: 520, height: 360 },
        },
      ],
      problems: [
        {
          id: "p1",
          kind: "contrast",
          severity: "medium",
          title: { pl: "Słaby kontrast", en: "Low contrast" },
          places: [{ view: "v1", rects: [{ x: 52, y: 36, width: 104, height: 72 }] }],
          status: "new",
        },
      ],
    };

    const state = hydrateFrontSnapshot(snap);
    const resolver = createDemoShotResolver();
    const { container, unmount } = mountView(
      <FrontScreensView state={state} getShotImage={resolver.getShotImage} lang="pl" tr={trPl} />,
    );

    const selects = Array.from(container.querySelectorAll<HTMLSelectElement>("select"));
    const labels = selects.map((s) => s.getAttribute("aria-label"));
    expect(labels).toEqual(["Ekran", "Urządzenie", "Motyw", "Język"]);
    // Data filter is hidden when only one data mode exists
    expect(labels).not.toContain("Dane");
    // Custom theme "sepia" is preserved in filter options and tile aria-label
    expect(container.textContent).toContain("sepia");
    const sepiaTile = container.querySelector<HTMLButtonElement>('button[data-view-id="v1"]');
    expect(sepiaTile?.getAttribute("aria-label")).toContain("sepia");

    // Open problem detail: custom theme "sepia" stays "sepia" (not "Jasny") and rect overlay scales by shot.width!
    act(() => container.querySelector<HTMLButtonElement>(".fr-prob-item")!.click());
    expect(container.querySelector(".fr-stage-head")?.textContent).toContain("sepia");
    const rectEl = container.querySelector<HTMLDivElement>(".fr-rect-mark")!;
    expect(rectEl).not.toBeNull();
    expect(rectEl.style.left).toBe("10%");
    expect(rectEl.style.top).toBe("10%");
    expect(rectEl.style.width).toBe("20%");
    expect(rectEl.style.height).toBe("20%");

    unmount();
  });

  it("opens the most important problem of the clicked view, at that view", () => {
    const { state } = buildState("result");
    const { container, unmount } = mountView(
      <FrontScreensView state={state} getShotImage={createDemoShotResolver().getShotImage} lang="pl" tr={trPl} />,
    );
    const sorted = selectSortedProblems(state);
    const placesOf = (viewId: string) =>
      sorted.flatMap((p) => p.places.flatMap((pl, at) => (pl.view === viewId ? [{ problem: p, at }] : [])));
    const tiles = Array.from(container.querySelectorAll<HTMLButtonElement>("button[data-view-id]"));
    const tile = tiles.find((t) => (placesOf(t.dataset.viewId!)[0]?.at ?? 0) > 0)!;
    const { problem, at } = placesOf(tile.dataset.viewId!)[0];

    act(() => tile.click());
    expect(container.querySelector(".fr-info-title")?.textContent).toBe(problem.title.pl);
    expect(container.querySelector(".fr-place-nav")?.textContent).toContain(`${at + 1} / ${problem.places.length}`);
    unmount();
  });

  it("navigates EVERY place of a problem (> 5) and renders Before/After keyed by before.name and shot.name", () => {
    const { state } = buildState("result");
    const resolver = createDemoShotResolver();
    const { container, unmount } = mountView(
      <FrontScreensView
        state={state}
        getShotImage={resolver.getShotImage}
        initialProblemId="overflow-phone"
        lang="pl"
        tr={trPl}
      />,
    );

    // Data filter is NOT mounted in detail view; place selector has ALL 12 places (not just 5!)
    const placeSelect = container.querySelector<HTMLSelectElement>('select[aria-label="Wybierz miejsce problemu"]')!;
    expect(placeSelect).not.toBeNull();
    expect(placeSelect.options.length).toBe(12);

    // Navigate all the way to place #12
    act(() => {
      placeSelect.value = "11";
      placeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.querySelector(".fr-place-nav")?.textContent).toContain("12 / 12");
    unmount();

    // Verify repaired detail uses distinct before.name and shot.name with non-colliding Before/After bar
    const repaired = buildState("repair", true);
    const requestedShots: string[] = [];
    const repResolver = createDemoShotResolver();
    const spyGetShot = (shotName: string) => {
      requestedShots.push(shotName);
      return repResolver.getShotImage(shotName);
    };

    const { container: c2, unmount: unmount2 } = mountView(
      <FrontScreensView
        state={repaired.state}
        getShotImage={spyGetShot}
        initialProblemId="overflow-phone"
        lang="pl"
        tr={trPl}
      />,
    );
    const imgs = Array.from(c2.querySelectorAll<HTMLImageElement>("img.fr-shot-img"));
    expect(imgs.length).toBe(2);
    expect(imgs[0].dataset.shotName).toContain(":before:");
    expect(imgs[1].dataset.shotName).toContain(":after:");
    expect(imgs[0].dataset.shotName).not.toBe(imgs[1].dataset.shotName);
    expect(requestedShots).toContain(imgs[0].dataset.shotName);
    expect(requestedShots).toContain(imgs[1].dataset.shotName);
    expect(c2.querySelector(".fr-ba-bar")?.textContent).toContain("Przed");
    expect(c2.querySelector(".fr-ba-bar")?.textContent).toContain("Po poprawce");
    unmount2();
  });

  it("virtualizes 3,000 views, loads shots lazily by shot.name, and handles keyboard navigation", () => {
    const { state } = buildState("stress3000");
    expect(state.viewOrder.length).toBe(3000);
    const resolver = createDemoShotResolver();

    const { container, unmount } = mountView(
      <FrontScreensView state={state} getShotImage={resolver.getShotImage} lang="pl" tr={trPl} />,
    );

    // Data filter is visible because stress3000 has 3 data modes
    expect(container.querySelector('select[aria-label="Dane"]')).not.toBeNull();

    const initialTiles = container.querySelectorAll<HTMLButtonElement>(".fr-tile");
    expect(initialTiles.length).toBeGreaterThan(20);
    expect(initialTiles.length).toBeLessThan(220);
    expect(resolver.stats().shotsGenerated).toBe(initialTiles.length);

    const scroller = container.querySelector<HTMLDivElement>(".fr-wall-scroll")!;
    act(() => {
      scroller.scrollTop = 4400;
      scroller.dispatchEvent(new Event("scroll"));
    });

    const scrolledTiles = container.querySelectorAll<HTMLButtonElement>(".fr-tile");
    expect(scrolledTiles.length).toBeLessThan(220);
    expect(Number(scrolledTiles[0].dataset.wallIdx)).toBeGreaterThan(500);
    expect(resolver.stats().shotsGenerated).toBeLessThan(500);

    act(() => {
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event("scroll"));
    });
    const firstTile = container.querySelector<HTMLButtonElement>('button[data-wall-idx="0"]')!;
    expect(firstTile.tabIndex).toBe(0);
    act(() => {
      scroller.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    const secondTile = container.querySelector<HTMLButtonElement>('button[data-wall-idx="1"]')!;
    expect(secondTile.tabIndex).toBe(0);

    unmount();
  }, 30_000); // 3,000 views: slow when the whole suite runs in parallel
});
