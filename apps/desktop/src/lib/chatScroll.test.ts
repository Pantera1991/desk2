import { describe, expect, it, vi } from "vitest";
import { createScrollKeeper, isNearHistoryTop, SCROLL_AWAY_THRESHOLD, SCROLL_BOTTOM_THRESHOLD, SCROLL_NEAR_TOP_THRESHOLD } from "./chatScroll";

interface FakeRow {
  id: string;
  height: number;
  connected: boolean;
}

/**
 * Browser-free model of a `flex-direction: column-reverse` scroll container (`.dc-talk .history`).
 *
 * In `column-reverse`, `scrollTop = 0` aligns the bottom of `.turns` with the bottom of `.history`,
 * and negative `scrollTop` scrolls upward toward older turns. For a row at document offset `y` from
 * the top of `.turns` (total height `H`, viewport `V`):
 *   visualTop = y - (H - V + scrollTop)
 */
function createFakeColumnReverse(rows: FakeRow[], viewport = 300) {
  let scrollTop = 0;
  let findCalls = 0;
  const awayEvents: boolean[] = [];

  const totalHeight = () => rows.reduce((sum, r) => sum + r.height, 0);
  const minScrollTop = () => Math.min(0, viewport - totalHeight());
  const clamp = (v: number) => Math.max(minScrollTop(), Math.min(0, v));

  const docTopOf = (row: FakeRow) => {
    let y = 0;
    for (const r of rows) {
      if (r === row) return y;
      y += r.height;
    }
    return y;
  };

  const visualTopOf = (row: FakeRow) => docTopOf(row) - (totalHeight() - viewport + scrollTop);

  const keeper = createScrollKeeper<FakeRow>({
    getScrollTop: () => scrollTop,
    setScrollTop: (next) => { scrollTop = clamp(next); },
    isConnected: (el) => el.connected && rows.includes(el),
    topOf: visualTopOf,
    findFirstVisible: () => {
      findCalls += 1;
      for (const r of rows) {
        const top = visualTopOf(r);
        if (top + r.height > 1) return r;
      }
      return null;
    },
    onAwayChange: (a) => awayEvents.push(a),
  });

  return {
    keeper,
    get scrollTop() { return scrollTop; },
    set scrollTop(v: number) { scrollTop = clamp(v); },
    get findCalls() { return findCalls; },
    awayEvents,
    visualTopOf,
    userScrollTo(next: number) {
      scrollTop = clamp(next);
      keeper.onScroll();
    },
    userScrollBy(delta: number) {
      scrollTop = clamp(scrollTop + delta);
      keeper.onScroll();
    },
    growRow(row: FakeRow, delta: number) {
      row.height += delta;
      keeper.onResize();
    },
  };
}

describe("chatScroll (column-reverse place keeper)", () => {
  it("keeps the read row fixed during 40 bottom growths and scans the list only once on scroll", () => {
    const rows: FakeRow[] = Array.from({ length: 40 }, (_, i) => ({ id: `r${i}`, height: 40, connected: true }));
    const sim = createFakeColumnReverse(rows, 300);

    // Scroll up 700px above the bottom.
    sim.userScrollTo(-700);
    expect(sim.findCalls).toBe(1);
    expect(sim.keeper.isAway()).toBe(true);

    const readRow = rows[15]!;
    const startTop = sim.visualTopOf(readRow);

    // Grow the last block 40 times by 25px each (+1000px total) as an answer streams.
    const last = rows[rows.length - 1]!;
    for (let i = 0; i < 40; i++) {
      sim.growRow(last, 25);
      // Simulate the browser firing a scroll event for our own scrollTop compensation.
      sim.keeper.onScroll();
    }

    expect(Math.round(sim.visualTopOf(readRow) - startTop)).toBe(0);
    // Crucial perf invariant (point 13): zero full-list re-scans during streaming growth!
    expect(sim.findCalls).toBe(1);
  });

  it("preserves exact user scroll distance when scrolling while the answer grows simultaneously", () => {
    const rows: FakeRow[] = Array.from({ length: 40 }, (_, i) => ({ id: `r${i}`, height: 40, connected: true }));
    const sim = createFakeColumnReverse(rows, 300);
    sim.userScrollTo(-600);

    const mark = rows[18]!;
    const startTop = sim.visualTopOf(mark);
    const last = rows[rows.length - 1]!;

    // User scrolls up 10px per tick (200px total) while the bottom grows 25px per tick (+500px).
    // Even if growth happens in the same frame right before scroll fires (without onResize first),
    // onScroll compensates the growth so text moves only by the user's +200px scroll.
    for (let i = 0; i < 20; i++) {
      last.height += 25;
      sim.userScrollBy(-10);
    }

    expect(Math.round(sim.visualTopOf(mark) - startTop)).toBe(200);
  });

  it("keeps the read row fixed when older turns load above it", () => {
    const rows: FakeRow[] = Array.from({ length: 30 }, (_, i) => ({ id: `r${i}`, height: 40, connected: true }));
    const sim = createFakeColumnReverse(rows, 300);
    sim.userScrollTo(-500);

    const mark = rows[12]!;
    const before = sim.visualTopOf(mark);
    sim.growRow(rows[0]!, 240);
    expect(Math.round(sim.visualTopOf(mark) - before)).toBe(0);
  });

  it("keeps a clicked disclosure row in place on expand and collapse, even when starting at the bottom", () => {
    const rows: FakeRow[] = Array.from({ length: 20 }, (_, i) => ({ id: `r${i}`, height: 40, connected: true }));
    const sim = createFakeColumnReverse(rows, 300);
    expect(sim.scrollTop).toBe(0);

    // User is at the bottom and clicks a step row near the top of the viewport.
    const clicked = rows[14]!;
    const before = sim.visualTopOf(clicked);
    sim.keeper.pinElement(clicked);

    // Disclosure expands by 180px: clicked line stays at the exact same y!
    sim.growRow(clicked, 180);
    expect(Math.round(sim.visualTopOf(clicked) - before)).toBe(0);

    // Disclosure collapses back by 180px: clicked line stays put and scroll returns to 0 (bottom follow).
    sim.growRow(clicked, -180);
    expect(Math.round(sim.visualTopOf(clicked) - before)).toBe(0);
    expect(sim.scrollTop).toBe(0);
    expect(sim.keeper.isAway()).toBe(false);
  });

  it("keeps following at the bottom and manages away + smooth goToBottom without flicker", () => {
    const rows: FakeRow[] = Array.from({ length: 20 }, (_, i) => ({ id: `r${i}`, height: 40, connected: true }));
    const sim = createFakeColumnReverse(rows, 300);

    // At the bottom, growing content stays pinned at scrollTop = 0.
    sim.growRow(rows[rows.length - 1]!, 400);
    expect(sim.scrollTop).toBe(0);
    expect(sim.keeper.isAway()).toBe(false);
    expect(sim.findCalls).toBe(0);

    // Scrolling above SCROLL_AWAY_THRESHOLD shows "Na dół"; smooth goToBottom hides it immediately.
    sim.userScrollTo(-(SCROLL_AWAY_THRESHOLD + 40));
    expect(sim.keeper.isAway()).toBe(true);

    sim.keeper.goToBottom(true);
    expect(sim.keeper.isAway()).toBe(false);
    // Intermediate scroll events during the smooth glide must not flash away back to true.
    sim.scrollTop = -(SCROLL_AWAY_THRESHOLD + 20);
    sim.keeper.onScroll();
    expect(sim.keeper.isAway()).toBe(false);

    // Landing at bottom ends the glide cleanly.
    sim.scrollTop = 0;
    sim.keeper.onScroll();
    expect(sim.keeper.isAway()).toBe(false);

    // User interrupting a glide with wheel/touch lets them stop above bottom again.
    sim.userScrollTo(-(SCROLL_AWAY_THRESHOLD + 100));
    sim.keeper.goToBottom(true);
    sim.keeper.onUserInterrupt();
    sim.userScrollTo(-(SCROLL_BOTTOM_THRESHOLD + 120));
    expect(sim.keeper.isAway()).toBe(true);
    expect(vi.fn()).toBeDefined();
  });

  it("triggers near-top detection and keeps the read turn fixed when 30 older turns prepend above it", () => {
    const rows: FakeRow[] = Array.from({ length: 30 }, (_, i) => ({ id: `t${i + 30}`, height: 40, connected: true }));
    const sim = createFakeColumnReverse(rows, 300);

    // Total height = 1200, viewport = 300 => minScrollTop = -900.
    expect(isNearHistoryTop(0, 1200, 300)).toBe(false);
    expect(isNearHistoryTop(-500, 1200, 300)).toBe(false);
    expect(isNearHistoryTop(-(900 - SCROLL_NEAR_TOP_THRESHOLD), 1200, 300)).toBe(true);
    // Non-scrollable short log never triggers near-top loading.
    expect(isNearHistoryTop(0, 200, 300)).toBe(false);

    // User scrolls near the top and reads t31.
    sim.userScrollTo(-750);
    const readRow = rows[1]!;
    const before = sim.visualTopOf(readRow);

    // Prepend 30 older turns above rows[0] (total height +1200px) and notify ResizeObserver.
    const older: FakeRow[] = Array.from({ length: 30 }, (_, i) => ({ id: `t${i}`, height: 40, connected: true }));
    rows.unshift(...older);
    sim.keeper.onResize();

    expect(Math.round(sim.visualTopOf(readRow) - before)).toBe(0);
  });
});
