import { useEffect, useState } from "react";

export type FrontShotLoadFn = (shotName: string, opts: { thumb: boolean }) => Promise<string>;

export interface FrontShotState {
  status: "idle" | "loading" | "ready" | "error";
  src: string | null;
}

const MAX_CACHE_ENTRIES = 160;
const cache = new Map<string, string>();
const inFlight = new Map<string, Promise<string>>();

function cacheGet(key: string): string | undefined {
  const val = cache.get(key);
  if (val === undefined) return undefined;
  // Refresh LRU order
  cache.delete(key);
  cache.set(key, val);
  return val;
}

function cacheSet(key: string, value: string) {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) {
      const evicted = cache.get(oldest);
      cache.delete(oldest);
      if (evicted?.startsWith("blob:") && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(evicted);
      }
    }
  }
  cache.set(key, value);
}

export function getFrontShotCacheSize(): number {
  return cache.size;
}

export function clearFrontShotCache() {
  cache.clear();
  inFlight.clear();
}

/**
 * Loads a frontend screenshot lazily (thumbnail on the wall, full image in details).
 * Uses a bounded LRU cache keyed by `(runKey, thumb, shotName)` so a new run with the same
 * shot name never shows a stale cached image.
 * Falls back to synchronous `getShotImage` when `loadShotImage` is not provided (demo/preview).
 */
export function useFrontShot(
  shotName: string | undefined,
  opts: {
    thumb: boolean;
    cacheScope?: string;
    getShotImage?: (shotName: string) => string;
    loadShotImage?: FrontShotLoadFn;
  },
): FrontShotState {
  const { thumb, cacheScope = "", getShotImage, loadShotImage } = opts;
  const cacheKey = shotName ? `${cacheScope}\0${thumb ? "t" : "f"}\0${shotName}` : "";

  const syncSrc = !shotName
    ? null
    : loadShotImage
      ? cacheGet(cacheKey) ?? null
      : getShotImage
        ? getShotImage(shotName)
        : null;

  const [asyncState, setAsyncState] = useState<{ key: string; status: "loading" | "ready" | "error"; src: string | null }>(() => ({
    key: cacheKey,
    status: syncSrc ? "ready" : shotName && loadShotImage ? "loading" : "ready",
    src: syncSrc,
  }));

  useEffect(() => {
    if (!shotName || !loadShotImage) return;
    const hit = cacheGet(cacheKey);
    if (hit !== undefined) {
      setAsyncState({ key: cacheKey, status: "ready", src: hit });
      return;
    }

    let alive = true;
    setAsyncState({ key: cacheKey, status: "loading", src: null });

    let pending = inFlight.get(cacheKey);
    if (!pending) {
      pending = loadShotImage(shotName, { thumb }).then(
        (url) => {
          inFlight.delete(cacheKey);
          if (!url) throw new Error("Empty screenshot");
          cacheSet(cacheKey, url);
          return url;
        },
        (err) => {
          inFlight.delete(cacheKey);
          throw err;
        },
      );
      inFlight.set(cacheKey, pending);
    }

    void pending.then(
      (url) => {
        if (!alive) return;
        setAsyncState({ key: cacheKey, status: "ready", src: url });
      },
      () => {
        if (!alive) return;
        setAsyncState({ key: cacheKey, status: "error", src: null });
      },
    );

    return () => {
      alive = false;
    };
  }, [cacheKey, shotName, thumb, loadShotImage]);

  if (!shotName) return { status: "idle", src: null };
  if (syncSrc !== null) return { status: "ready", src: syncSrc };
  if (!loadShotImage) return { status: "error", src: null };
  if (asyncState.key !== cacheKey) return { status: "loading", src: null };
  return { status: asyncState.status, src: asyncState.src };
}
