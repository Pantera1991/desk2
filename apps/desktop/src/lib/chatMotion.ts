import { useEffect, useState } from "react";
import { useVisibleChats } from "@/lib/visibleChats";

/** Shared chat motion durations in ms; mirrors `styles/motion.css` (`--m-*`). */
export const MOTION_MS = {
  fast: 140,
  base: 200,
  enter: 240,
  count: 260,
} as const;

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(prefersReducedMotion);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(mq.matches);
    update();
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, []);
  return reduced;
}

export function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => (typeof document === "undefined" ? true : !document.hidden));
  useEffect(() => {
    if (typeof document === "undefined") return;
    const update = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return visible;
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

/** True when CSS transitions are enabled on `el` (false under reduced motion or when no stylesheet is attached). */
export function hasCssTransition(el: Element | null): boolean {
  if (!el || typeof window === "undefined" || typeof window.getComputedStyle !== "function") return false;
  const raw = window.getComputedStyle(el).transitionDuration;
  if (!raw) return false;
  return raw.split(",").some((part) => parseFloat(part) > 0);
}
