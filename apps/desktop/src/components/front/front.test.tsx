// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { makeTr } from "@/i18n/tpl";
import {
  buildDemoScenario,
  createDemoImageResolver,
  type DemoSceneId,
} from "./frontDemo";
import { applyFrontEvents, createFrontStoreState, type FrontStoreState } from "./frontState";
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
  let state = applyFrontEvents(createFrontStoreState(scenario.project), scenario.initialEvents);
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
  it("renders first-run detection with one-sentence summary and separate copy notice in PL and EN", () => {
    const { state } = buildState("detect");
    const resolver = createDemoImageResolver(state.views, state.problems);

    const htmlPl = renderToStaticMarkup(
      <FrontScreensView state={state} getViewImage={resolver.getViewImage} tr={trPl} />,
    );
    expect(htmlPl).toContain("Front: React i Vite, 14 ekranów, dwa motywy, dwa języki.");
    expect(htmlPl).toContain("osobnej kopii");
    expect(htmlPl).toContain("Uruchom i sprawdź ekrany");

    const htmlEn = renderToStaticMarkup(
      <FrontScreensView state={state} getViewImage={resolver.getViewImage} tr={trEn} />,
    );
    expect(htmlEn).toContain("Frontend: React i Vite, 14 screens, two themes, two languages.");
    expect(htmlEn).toContain("separate copy");
    expect(htmlEn).toContain("Start and check screens");
  });

  it("renders mapping phase with growing states count (no fake total) and one-time notice", () => {
    const scenario = buildDemoScenario("mapping");
    // Apply only the first few mapping events so run is still in phase: "mapping"
    const partialEvents = scenario.playbackEvents.slice(0, 6);
    const state = applyFrontEvents(
      createFrontStoreState(scenario.project),
      [...scenario.initialEvents, ...partialEvents],
    );
    expect(state.run?.phase).toBe("mapping");

    const resolver = createDemoImageResolver(state.views, state.problems);
    const html = renderToStaticMarkup(
      <FrontScreensView state={state} getViewImage={resolver.getViewImage} tr={trPl} />,
    );
    expect(html).toContain("Mapowanie projektu");
    expect(html).toContain("znalezionych stanów");
    expect(html).toContain("to potrzebne tylko raz");
    expect(html).not.toContain("/ 336");
  });

  it("renders fast incremental run showing only affected views out of the full map", () => {
    const { state } = buildState("fast", true);
    const resolver = createDemoImageResolver(state.views, state.problems);

    const html = renderToStaticMarkup(
      <FrontScreensView state={state} getViewImage={resolver.getViewImage} tr={trPl} />,
    );
    expect(html).toContain("Szybki przebieg po zmianie");
    expect(html).toContain("12 / 336");
    expect(html).toContain("src/pages/Cart.tsx");
    expect(html).toContain("Pokaż całą mapę (336)");
  });

  it("renders edge states: failed start, clean result, stopped, login skipped, and AI limit", () => {
    const failed = buildState("edge-failed");
    const failedHtml = renderToStaticMarkup(
      <FrontScreensView
        state={failed.state}
        getViewImage={createDemoImageResolver(failed.state.views, failed.state.problems).getViewImage}
        startErrorLog={failed.scenario.startErrorLog}
        actions={{ onAskAgentStart: vi.fn(), onStartCheck: vi.fn() }}
        tr={trPl}
      />,
    );
    expect(failedHtml).toContain("Front projektu się nie uruchamia");
    expect(failedHtml).toContain("Niech agent to naprawi");
    expect(failedHtml).toContain("vite-plugin-svg");

    const clean = buildState("edge-clean");
    const cleanHtml = renderToStaticMarkup(
      <FrontScreensView
        state={clean.state}
        getViewImage={createDemoImageResolver(clean.state.views, clean.state.problems).getViewImage}
        tr={trPl}
      />,
    );
    expect(cleanHtml).toContain("Nic nie znaleziono");
    expect(cleanHtml).toContain("Czego Desk nie sprawdza");

    const stopped = buildState("edge-stopped");
    const stoppedHtml = renderToStaticMarkup(
      <FrontScreensView
        state={stopped.state}
        getViewImage={createDemoImageResolver(stopped.state.views, stopped.state.problems).getViewImage}
        tr={trPl}
      />,
    );
    expect(stoppedHtml).toContain("Sprawdzanie przerwane");
    expect(stoppedHtml).toContain("184 z 336");

    const login = buildState("edge-login");
    const loginHtml = renderToStaticMarkup(
      <FrontScreensView
        state={login.state}
        getViewImage={createDemoImageResolver(login.state.views, login.state.problems).getViewImage}
        tr={trPl}
      />,
    );
    expect(loginHtml).toContain("Pominięte części");
    expect(loginHtml).toContain("wymaga logowania");

    const aiLimit = buildState("edge-ai-limit");
    const aiLimitHtml = renderToStaticMarkup(
      <FrontScreensView
        state={aiLimit.state}
        getViewImage={createDemoImageResolver(aiLimit.state.views, aiLimit.state.problems).getViewImage}
        aiLimit={aiLimit.scenario.aiLimit}
        actions={{ onFixAll: vi.fn(), onSwitchAccount: vi.fn() }}
        tr={trPl}
      />,
    );
    expect(aiLimitHtml).toContain("Limit AI wyczerpany — sprawdzanie działa dalej");
    expect(aiLimitHtml).toContain("Czeka na limit AI");
  });

  it("supports interactive problem detail, before/after slider, keep/undo, and Fix All callbacks", () => {
    const { state } = buildState("result");
    const resolver = createDemoImageResolver(state.views, state.problems);
    const onFixAll = vi.fn();
    const onFixProblem = vi.fn();
    const onKeepProblem = vi.fn();
    const actions: FrontActions = { onFixAll, onFixProblem, onKeepProblem };

    const { container, unmount } = mountView(
      <FrontScreensView
        state={state}
        getViewImage={resolver.getViewImage}
        actions={actions}
        tr={trPl}
      />,
    );

    // Screen-reader status is present
    const statusEl = container.querySelector('[role="status"][aria-live="polite"]');
    expect(statusEl?.textContent).toContain("336");
    expect(statusEl?.textContent).toContain("6");

    // All 6 grouped problems render
    const probBtns = container.querySelectorAll<HTMLButtonElement>(".fr-prob-item");
    expect(probBtns.length).toBe(6);

    // Click Fix All
    const fixAllBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("Napraw wszystkie"),
    );
    expect(fixAllBtn).toBeDefined();
    act(() => fixAllBtn!.click());
    expect(onFixAll).toHaveBeenCalledTimes(1);
    expect(onFixAll.mock.calls[0][0]).toHaveLength(6);

    // Open first problem detail
    act(() => probBtns[0].click());
    expect(container.querySelector(".fr-detail")).not.toBeNull();

    const keepBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent?.trim() === "To celowe",
    );
    expect(keepBtn).toBeDefined();
    act(() => keepBtn!.click());
    expect(onKeepProblem).toHaveBeenCalledTimes(1);

    unmount();

    // Verify before/after slider renders on repaired state with separate top bar labels
    const repaired = buildState("repair", true);
    const repResolver = createDemoImageResolver(repaired.state.views, repaired.state.problems);
    const { container: c2, unmount: unmount2 } = mountView(
      <FrontScreensView
        state={repaired.state}
        getViewImage={repResolver.getViewImage}
        initialProblemId="overflow-phone"
        tr={trPl}
      />,
    );
    const slider = c2.querySelector<HTMLInputElement>('input[type="range"].fr-ba-range');
    expect(slider).not.toBeNull();
    expect(c2.querySelector(".fr-ba-bar")?.textContent).toContain("Przed");
    expect(c2.querySelector(".fr-ba-bar")?.textContent).toContain("Po poprawce");
    unmount2();
  });

  it("virtualizes 3,000 views, loads thumbnails lazily only for visible rows, and handles keyboard navigation", () => {
    const { state } = buildState("stress3000");
    expect(state.viewOrder.length).toBe(3000);
    const resolver = createDemoImageResolver(state.views, state.problems);

    const { container, unmount } = mountView(
      <FrontScreensView state={state} getViewImage={resolver.getViewImage} tr={trPl} />,
    );

    // Only visible viewport rows + overscan should be mounted (well under 250 out of 3,000!)
    const initialTiles = container.querySelectorAll<HTMLButtonElement>(".fr-tile");
    expect(initialTiles.length).toBeGreaterThan(20);
    expect(initialTiles.length).toBeLessThan(220);

    // Lazy thumbnail generation only ran for mounted tiles
    const initialThumbs = resolver.stats().thumbsGenerated;
    expect(initialThumbs).toBe(initialTiles.length);
    expect(initialThumbs).toBeLessThan(220);

    // Scroll deep into the 3,000-view wall
    const scroller = container.querySelector<HTMLDivElement>(".fr-wall-scroll")!;
    act(() => {
      scroller.scrollTop = 4400;
      scroller.dispatchEvent(new Event("scroll"));
    });

    const scrolledTiles = container.querySelectorAll<HTMLButtonElement>(".fr-tile");
    expect(scrolledTiles.length).toBeLessThan(220);
    // First rendered index moved well past row 0
    const firstIdx = Number(scrolledTiles[0].dataset.wallIdx);
    expect(firstIdx).toBeGreaterThan(500);
    // Still far fewer thumbnails generated than 3,000
    expect(resolver.stats().thumbsGenerated).toBeLessThan(500);

    // Keyboard navigation updates roving tabindex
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
  });
});
