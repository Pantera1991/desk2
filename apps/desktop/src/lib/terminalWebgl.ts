export interface WebglAddonLike {
  onContextLoss(cb: () => void): { dispose(): void };
  dispose(): void;
}

/**
 * Loads the WebGL renderer. Context loss disposes the addon so xterm falls
 * back to its canvas/DOM renderer; the caller can attach again to recover.
 */
export function attachWebglRenderer<T extends WebglAddonLike>(
  term: { loadAddon(addon: T): void },
  Addon: new () => T,
  onLost?: () => void,
): T | null {
  try {
    const addon = new Addon();
    addon.onContextLoss(() => {
      try {
        addon.dispose();
      } catch {
        /* already gone */
      }
      onLost?.();
    });
    term.loadAddon(addon);
    return addon;
  } catch {
    return null;
  }
}

/**
 * Whose WebGL context another terminal takes over: the hidden one that was shown longest ago.
 * Undefined while there is room, null when every context is on the screen.
 */
export function webglToFree<T extends { webgl: unknown; host: unknown; shownAt: number }>(all: T[], max: number): T | null | undefined {
  const holding = all.filter((t) => t.webgl);
  if (holding.length < max) return undefined;
  return holding.filter((t) => !t.host).sort((a, b) => a.shownAt - b.shownAt)[0] ?? null;
}
