import { useSyncExternalStore } from "react";

/** The swarm shown on the Sessions screen in place of the tiles, with the agent picked in it. */
export interface ShownSwarm {
  run: string;
  agent: string | null;
}

let open: ShownSwarm | null = null;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** `null` brings the tiles back. Choosing a session does that too (`setActiveSlug`). */
export function showSwarm(run: string | null, agent: string | null = null): void {
  if (run === (open?.run ?? null) && (run === null || agent === open?.agent)) return;
  open = run === null ? null : { run, agent };
  listeners.forEach((l) => l());
}
export const useShownSwarm = (): ShownSwarm | null => useSyncExternalStore(subscribe, () => open);
