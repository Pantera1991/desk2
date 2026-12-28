import { useSyncExternalStore } from "react";
import { useVisibleChats, visibleChats } from "@/lib/visibleChats";

/** Shared chat motion durations in ms; mirrors `styles/motion.css` (`--m-*`). */
export const MOTION_MS = {
  fast: 140,
  base: 200,
  enter: 240,
  count: 260,
} as const;

/** The curve of an entrance for `element.animate`; mirrors `--m-ease-out`. */
export const MOTION_EASE = { out: "cubic-bezier(0.22, 1, 0.36, 1)" } as const;

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

// Single shared media-query subscription across all chat turns (avoids O(turns) matchMedia listeners).
const reducedListeners = new Set<() => void>();
let reducedMq: MediaQueryList | null = null;
const onReducedChange = () => {
  for (const fn of reducedListeners) fn();
};
function subscribeReduced(fn: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  if (reducedListeners.size === 0) {
    reducedMq = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMq.addEventListener?.("change", onReducedChange);
  }
  reducedListeners.add(fn);
  return () => {
    reducedListeners.delete(fn);
    if (reducedListeners.size === 0 && reducedMq) {
      reducedMq.removeEventListener?.("change", onReducedChange);
      reducedMq = null;
    }
  };
}

export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReduced, prefersReducedMotion, () => false);
}

// Single shared visibilitychange subscription across all chat turns.
const visListeners = new Set<() => void>();
const onVisChange = () => {
  for (const fn of visListeners) fn();
};
function subscribePageVisible(fn: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  if (visListeners.size === 0) document.addEventListener("visibilitychange", onVisChange);
  visListeners.add(fn);
  return () => {
    visListeners.delete(fn);
    if (visListeners.size === 0) document.removeEventListener("visibilitychange", onVisChange);
  };
}
const getPageVisible = () => (typeof document === "undefined" ? true : !document.hidden);

export function usePageVisible(): boolean {
  return useSyncExternalStore(subscribePageVisible, getPageVisible, () => true);
}

/**
 * Motion is active only when the OS allows it, the window is visible, and this chat tile is on screen.
 * When no panes have registered visibility (e.g. standalone views/tests), visibility defaults to true.
 */
export function useChatMotionActive(chatId: string): boolean {
  const reduced = useReducedMotion();
  const pageVisible = usePageVisible();
  const visibleChats = useVisibleChats();
  if (reduced || !pageVisible) return false;
  return visibleChats.size === 0 || visibleChats.has(chatId);
}

/** Imperative check matching `useChatMotionActive(chatId)` for non-hook callers (e.g. `chat.logic.ts`). */
export function isChatMotionActive(chatId: string): boolean {
  if (prefersReducedMotion()) return false;
  if (typeof document !== "undefined" && document.hidden) return false;
  const visible = visibleChats();
  return visible.size === 0 || visible.has(chatId);
}

/** True when CSS transitions are enabled on `el` (false under reduced motion or when no stylesheet is attached). */
export function hasCssTransition(el: Element | null): boolean {
  if (!el || typeof window === "undefined" || typeof window.getComputedStyle !== "function") return false;
  const raw = window.getComputedStyle(el).transitionDuration;
  if (!raw) return false;
  return raw.split(",").some((part) => parseFloat(part) > 0);
}
