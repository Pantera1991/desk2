import type { UsageSample } from "@/lib/accountDataApi";
import { limitPace, SAME_WINDOW_S, WINDOWS, type LimitPace, type WindowLabel } from "@/lib/limitForecast";
import type { AccountRow } from "./accountsModel";

/** An account as the section shows it: with its mark, and since when its numbers are when they are old. */
export type LimitRow = Pick<AccountRow, "id" | "name" | "windows" | "checkedAt"> & { avatar: string; from: string };

/**
 * `ends`: used up before it renews; `lasts`: renews before that; `past`: by its pace it ran out after the last reading;
 * `new`: too soon after the renewal to say; `unused`: nothing is used.
 */
export type LimitState = "spent" | "past" | "ends" | "lasts" | "new" | "unused";

/** One limit of an account. Times in unix seconds, shares in percent. */
export interface AccountLimit {
  id: string;
  window: WindowLabel;
  accountId: string;
  account: string;
  avatar: string;
  from: string;
  /** The group of models it is for; none: the whole account. */
  group?: string;
  percent: number;
  resetsAt: number;
  readAt: number;
  pace: LimitPace;
  state: LimitState;
  /** What was read in this window, the oldest first, up to the number shown. */
  points: [at: number, percent: number][];
}

function stateOf(percent: number, resetsAt: number, pace: LimitPace, now: number): LimitState {
  if (percent >= 100) return "spent";
  // A window that nothing has begun yet moves on with the clock.
  if (percent === 0) return "unused";
  if (pace.runsOutAt === null) return "new";
  if (pace.runsOutAt >= resetsAt) return "lasts";
  return pace.runsOutAt <= now ? "past" : "ends";
}

/** The limits of these accounts in one window, the active one first, and in each the whole account before single models. */
export function accountLimits(rows: readonly LimitRow[], activeId: string | undefined, samples: readonly UsageSample[], now: number, window: WindowLabel = "7d"): AccountLimit[] {
  const sorted = [...rows].sort((a, b) => Number(b.id === activeId) - Number(a.id === activeId));
  return sorted.flatMap((row) => {
    const open = row.windows.filter((w) => w.label === window && w.resetsAt > now);
    return [...open.filter((w) => !w.group), ...open.filter((w) => w.group)].map((w): AccountLimit => {
      const readAt = Math.min(now, row.checkedAt ?? now);
      const pace = limitPace(w, now, readAt);
      const read = samples
        .filter((s) => s.accountId === row.id && s.label === window && s.group === w.group && Math.abs(s.resetsAt - w.resetsAt) <= SAME_WINDOW_S && s.recordedAt < readAt)
        .map((s): [number, number] => [s.recordedAt, s.usedPercent])
        .sort((a, b) => a[0] - b[0]);
      return {
        id: `${row.id}\n${w.group ?? ""}`, window, accountId: row.id, account: row.name, avatar: row.avatar, from: row.from, group: w.group,
        percent: w.percent, resetsAt: w.resetsAt, readAt, pace, state: stateOf(w.percent, w.resetsAt, pace, now), points: [...read, [readAt, w.percent]],
      };
    });
  });
}

/** Where the line of the forecast ends: at the full limit or at the renewal. Null: there is no forecast. */
export function forecastEnd(l: AccountLimit): [at: number, percent: number] | null {
  if (l.state === "lasts") return [l.resetsAt, l.pace.atReset!];
  return l.state === "ends" || l.state === "past" ? [l.pace.runsOutAt!, 100] : null;
}

/** The use at a moment: between two readings, or by the forecast. Null: nothing is known of it. */
export function percentAt(l: AccountLimit, at: number): number | null {
  const end = forecastEnd(l);
  const line = end ? [...l.points, end] : l.points;
  if (at < line[0][0] || at > l.resetsAt) return null;
  const next = line.findIndex((p) => p[0] >= at);
  if (next < 0) return l.percent >= 100 || (end && end[1] >= 100) ? 100 : null;
  if (next === 0) return line[0][1];
  const [[t0, v0], [t1, v1]] = [line[next - 1], line[next]];
  return t1 === t0 ? v1 : v0 + ((v1 - v0) * (at - t0)) / (t1 - t0);
}

/** The limit to speak of first: one that is used up, else the one that ends first. */
export function firstToEnd(limits: readonly AccountLimit[]): AccountLimit | null {
  const order: LimitState[] = ["spent", "past", "ends"];
  return limits.filter((l) => order.includes(l.state))
    .sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || (a.state === "spent" ? b.resetsAt - a.resetsAt : a.pace.runsOutAt! - b.pace.runsOutAt!))[0] ?? null;
}

/** The midnights after `from` and before `to`, by the clock of this computer. */
export function midnights(from: number, to: number): Date[] {
  const out: Date[] = [];
  const day = new Date(from * 1000);
  day.setHours(24, 0, 0, 0);
  for (; day.getTime() < to * 1000; day.setDate(day.getDate() + 1)) out.push(new Date(day));
  return out;
}

/** The full hours after `from` and before `to`. */
export function fullHours(from: number, to: number): Date[] {
  const out: Date[] = [];
  const hour = new Date(from * 1000);
  hour.setMinutes(60, 0, 0);
  for (; hour.getTime() < to * 1000; hour.setTime(hour.getTime() + 3_600_000)) out.push(new Date(hour));
  return out;
}

/** The time of the limits of one account in one window; accounts with groups may have more than one renewal. */
export const limitSpan = (limits: readonly AccountLimit[]): [from: number, to: number] =>
  [Math.min(...limits.map((l) => l.resetsAt - WINDOWS[l.window].length)), Math.max(...limits.map((l) => l.resetsAt))];

/** The renewal when all of them have the same one. */
export const commonReset = (limits: readonly AccountLimit[]): number | null =>
  (limits.length && limits.every((l) => Math.abs(l.resetsAt - limits[0].resetsAt) <= SAME_WINDOW_S) ? limits[0].resetsAt : null);

/** Labels that keep `gap` between them, each as near to its place as the ones before it allow. */
export function spread(places: readonly number[], gap: number): number[] {
  const order = places.map((_, i) => i).sort((a, b) => places[a] - places[b]);
  const out = [...places];
  order.forEach((i, n) => { if (n) out[i] = Math.max(out[i], out[order[n - 1]] + gap); });
  return out;
}

/** A choice that comes back after a restart; the first one when there is none. */
function remembered<T extends string>(key: string, choices: readonly [T, ...T[]]) {
  return {
    read: (): T => { try { return choices.find((c) => c === localStorage.getItem(key)) ?? choices[0]; } catch { return choices[0]; } },
    store: (choice: T) => { try { localStorage.setItem(key, choice); } catch { /* until the app closes */ } },
  };
}
export type LimitsView = "bars" | "chart" | "time";
export const limitsView = remembered<LimitsView>("desk-limits-view", ["bars", "chart", "time"]);
export const chartWindow = remembered<WindowLabel>("desk-limits-window", ["7d", "5h"]);
