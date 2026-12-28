import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "./runtime";

/** The same limit as in `stall.rs`, which keeps the notes in a file on this computer. */
const STALL_MS = 250;
const TICK_MS = 1_000;

const note = (event: string, ms: number) => void invoke("stall_note", { event, ms: Math.round(ms) }).catch(() => {});

/**
 * Notes when the window stood still: how long a key or a click waited for the screen, and a clock that came late. Only
 * the kind of the event is noted, never the key or the text.
 */
export function startStallWatch() {
  if (!isTauriRuntime()) return;
  if (typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes?.includes("event")) {
    new PerformanceObserver((list) => {
      // One stop brings an entry for each event that waited.
      const worst = list.getEntries().reduce((a, b) => (b.duration > a.duration ? b : a));
      if (worst.duration >= STALL_MS) note(worst.name, worst.duration);
    }).observe({ type: "event", durationThreshold: STALL_MS } as PerformanceObserverInit);
  }
  let last = performance.now();
  let seen = !document.hidden;
  window.setInterval(() => {
    const now = performance.now();
    const late = now - last - TICK_MS;
    // The clock of a hidden window is slowed down on purpose.
    if (seen && !document.hidden && late >= STALL_MS) note("tick", late);
    last = now;
    seen = !document.hidden;
  }, TICK_MS);
  document.addEventListener("visibilitychange", () => { seen = false; });
}
