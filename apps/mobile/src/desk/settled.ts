import { useEffect, useState } from 'react';

/** Longer than a second between two taps: the second one was meant for what stood there before. */
export const SETTLE_MS = 1200;

/**
 * Whether what is under a finger has stood still for a moment. When something is answered, the next one moves into its
 * place, also one that was on the screen for long, so its own age says nothing: `order` names all that can move.
 * The first moment after it appears counts too.
 */
export function useSettled(order: string): boolean {
  const [still, setStill] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setStill(order), SETTLE_MS);
    // An order that comes back moved twice, so it starts to wait again.
    return () => { clearTimeout(timer); setStill(null); };
  }, [order]);
  return still === order;
}
