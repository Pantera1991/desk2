import type { Account } from "@desk2/protocol";
import type { UsageSample } from "./accountDataApi";

const MINUTE = 60_000;
/** The pace is that of the last two hours. */
const PACE_MS = 120 * MINUTE;
/** Fewer readings, or readings closer together, say nothing about a pace. */
const MIN_SAMPLES = 3, MIN_SPAN_MS = 30 * MINUTE;
/** An account that was not read for so long may be anywhere by now. */
const STALE_MS = 45 * MINUTE;
/** Two readings of one window may differ a little in when it renews, in seconds. */
export const SAME_WINDOW_S = 600;

/** When an account runs out at its pace now, and when it is full again. Unix ms. */
export interface RunsOut { at: number; renews: number }

/** The limits of single models do not stop an account. Null: too little is known, it does not get fuller, or it renews before it is used up. */
export function runsOut(samples: readonly UsageSample[], account: string, now: number): RunsOut | null {
  const own = samples.filter((s) => s.accountId === account && !s.group && now - s.recordedAt * 1000 <= PACE_MS).sort((a, b) => a.recordedAt - b.recordedAt);
  const found = [...new Set(own.map((s) => s.label))].flatMap((label): RunsOut[] => {
    const all = own.filter((s) => s.label === label);
    const last = all.at(-1)!;
    const same = all.filter((s) => Math.abs(s.resetsAt - last.resetsAt) <= SAME_WINDOW_S);
    const span = (last.recordedAt - same[0].recordedAt) * 1000;
    const grown = last.usedPercent - same[0].usedPercent;
    if (same.length < MIN_SAMPLES || span < MIN_SPAN_MS || grown <= 0 || now - last.recordedAt * 1000 > STALE_MS) return [];
    const at = Math.max(now, last.recordedAt * 1000 + ((100 - last.usedPercent) / grown) * span);
    const renews = last.resetsAt * 1000;
    return at < renews ? [{ at, renews }] : [];
  });
  return found.sort((a, b) => a.at - b.at)[0] ?? null;
}

const HOUR = 3600, DAY = 24 * HOUR;
export type WindowLabel = "5h" | "7d";
/**
 * Of a window, in seconds: its length, the time its pace is said in, and how much of it has to pass before a forecast.
 * Sooner after a renewal a whole percent more or less would move the end far away.
 */
export const WINDOWS: Record<WindowLabel, { length: number; unit: number; early: number }> = {
  "5h": { length: 5 * HOUR, unit: HOUR, early: HOUR / 4 },
  "7d": { length: 7 * DAY, unit: DAY, early: 3 * HOUR },
};

/** How a limit is being used, at its average pace since it renewed. Percent of the limit; times in unix seconds. */
export interface LimitPace {
  /** How much of the window has passed, 0 to 100. */
  elapsed: number;
  /** Used per hour of a 5 h window, per day of a week. Null: too soon after the renewal to say. */
  rate: number | null;
  /** Used by the renewal when the pace stays; over 100 when the limit does not last. */
  atReset: number | null;
  /** When the limit is used up when the pace stays, also when it renews before that. Null: unknown, or nothing is used. */
  runsOutAt: number | null;
  /** The most to use per hour or day to last until the renewal. Null in the last one. */
  budget: number | null;
}

/** `readAt`: when the number was read; the use since then is not known, so the pace is that of the time before. */
export function limitPace(w: { label: WindowLabel; percent: number; resetsAt: number }, now: number, readAt = now): LimitPace {
  const { length, unit, early } = WINDOWS[w.label];
  const start = w.resetsAt - length;
  const read = Math.min(now, readAt);
  const left = w.resetsAt - now;
  const perSecond = read - start >= early ? w.percent / (read - start) : null;
  return {
    elapsed: Math.min(100, Math.max(0, ((now - start) / length) * 100)),
    rate: perSecond === null ? null : perSecond * unit,
    atReset: perSecond === null ? null : w.percent + perSecond * (w.resetsAt - read),
    runsOutAt: perSecond ? read + (100 - w.percent) / perSecond : null,
    budget: left >= unit ? ((100 - w.percent) / left) * unit : null,
  };
}

/** "About" is said to the nearest ten minutes. */
export const about = (at: number) => Math.round(at / (10 * MINUTE)) * 10 * MINUTE;

export interface Room { id: string; left: number }

/**
 * The account of the same agent with the most known room. The same accounts as those Desk takes by itself: signed in by
 * a plan, not paid by a key, with a reading. One that runs out this night too is no way out.
 */
export function roomiest(accounts: readonly Account[], limits: readonly Room[], from: string, spentTonight: ReadonlySet<string>): Room | null {
  const agent = accounts.find((a) => a.id === from)?.agent;
  return limits
    .filter((l) => l.id !== from && l.left >= 1 && !spentTonight.has(l.id) && accounts.some((a) => a.id === l.id && a.agent === agent && !a.apiProvider))
    .sort((a, b) => b.left - a.left)[0] ?? null;
}
