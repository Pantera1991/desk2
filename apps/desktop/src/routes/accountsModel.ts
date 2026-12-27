import type { Account, AccountUsage, AccountUsageProblem, AgentInfo } from "@desk2/protocol";
import { deciding } from "../lib/limits";
import type { UsageSample, ApiProvider } from "@/lib/accountDataApi";

export interface QuotaWindow {
  label: "5h" | "7d";
  percent: number;
  resetsAt: number;
  group?: string;
}

export interface AccountRow {
  id: string;
  agent: Account["agent"];
  name: string;
  dir: string;
  builtin: boolean;
  isDefault: boolean;
  apiProvider?: ApiProvider;
  apiModel?: string;
  windows: QuotaWindow[];
  checkedAt?: number;
  problem?: AccountUsageProblem;
  loginCommand?: string;
  /** False when the agent CLI is known not to be installed on this computer. */
  cliInstalled?: boolean;
  /** True when Desk knows an official installer for this missing CLI. */
  installable?: boolean;
  installHint?: string;
}

/** "1 h 42 min", "3 d 4 h", "12 min": time left until a unix-seconds reset. */
export function fmtReset(resetsAt: number, nowSec: number): string {
  const left = Math.max(0, Math.round(resetsAt - nowSec));
  const min = Math.floor(left / 60);
  if (min < 1) return "< 1 min";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ${String(min % 60).padStart(2, "0")} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

export const WINDOW_SECONDS: Record<QuotaWindow["label"], number> = {
  "5h": 5 * 3600,
  "7d": 7 * 86_400,
};

/** Whether a window carries an explicit reset time that has already passed. */
export const isWindowExpired = (w: Pick<QuotaWindow, "resetsAt">, nowSec: number): boolean =>
  w.resetsAt > 0 && w.resetsAt <= nowSec;

/** Whether a window has a known future reset time. */
export const hasKnownReset = (w: Pick<QuotaWindow, "resetsAt">, nowSec: number): boolean =>
  w.resetsAt > nowSec;

/** Time left to reset, matching Desk 1 (`src/usage.ts` `resetsIn`): "30 min", "1 h 30 min", "3 d 2 h". */
export function resetsIn(resetsAt: number, nowSec: number): string {
  const min = Math.max(0, Math.round((resetsAt - nowSec) / 60));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h ${min % 60} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

/** Local 24-hour clock "HH:MM". */
export function clockHHMM(atSec: number): string {
  const d = new Date(atSec * 1000);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** "21:49" today, else "pt. 10:00" / "Fri 10:00", matching Desk 1 (`src/usage-view.ts` `dayClock`). */
export function dayClock(atSec: number, nowSec: number, shortDays: readonly string[]): string {
  const d = new Date(atSec * 1000);
  if (d.toDateString() === new Date(nowSec * 1000).toDateString()) return clockHHMM(atSec);
  return `${shortDays[d.getDay()]} ${clockHHMM(atSec)}`;
}

/** Fraction [0, 1] of the window elapsed, or null when the reset time is unknown or passed (`src/usage-view.ts` `gone`). */
export function windowElapsed(resetsAt: number, label: QuotaWindow["label"], nowSec: number): number | null {
  if (resetsAt <= nowSec) return null;
  const length = WINDOW_SECONDS[label];
  return Math.min(1, Math.max(0, (nowSec - (resetsAt - length)) / length));
}

export interface Desk1Forecast {
  pacePerHour: number;
  endsAt: number | null;
  beforeReset: number;
  endPercent: number;
  dailyBudget: number | null;
}

const DAY_SEC = 86_400;

/** Pace carried on to the reset, matching Desk 1 (`src/usage-stats.ts` `forecast`); null in the first 10% or without a future reset. */
export function windowForecast(usedPercent: number, resetsAt: number, label: QuotaWindow["label"], nowSec: number): Desk1Forecast | null {
  if (resetsAt <= nowSec) return null;
  const length = WINDOW_SECONDS[label];
  const left = resetsAt - nowSec;
  const elapsed = length - left;
  if (left <= 0 || elapsed < length * 0.1) return null;
  const pacePerHour = usedPercent / (elapsed / 3600);
  const toFull = pacePerHour > 0 ? (Math.max(0, 100 - usedPercent) / pacePerHour) * 3600 : Infinity;
  const endsAt = toFull < left ? nowSec + toFull : null;
  return {
    pacePerHour,
    endsAt,
    beforeReset: endsAt === null ? 0 : resetsAt - endsAt,
    endPercent: usedPercent + pacePerHour * (left / 3600),
    dailyBudget: length >= 2 * DAY_SEC ? Math.max(0, 100 - usedPercent) / (left / DAY_SEC) : null,
  };
}

/** Formats pace per hour as Desk 1 (`src/usage-view.ts` `pace`). */
export const fmtPace = (n: number): string => (n >= 10 ? String(Math.round(n)) : n.toFixed(1));

const catalogAgentId = (agent: string): string => (agent === "agy" ? "antigravity" : agent);

export function buildAccountRows(accounts: Account[], usage: AccountUsage[], agents?: AgentInfo[]): AccountRow[] {
  const byId = new Map(usage.map((u) => [u.accountId, u]));
  const agentById = new Map((agents ?? []).map((a) => [a.id, a]));
  // Gemini CLI gives no limit outside a conversation, so its empty card is omitted from Connected Accounts while Antigravity stays.
  return accounts
    .filter((a) => !(a.agent === "gemini" && !a.apiProvider))
    .map((a) => {
    const read = byId.get(a.id);
    const cli = a.apiProvider ? undefined : agentById.get(catalogAgentId(a.agent));
    const cliInstalled = cli ? cli.installed : read?.problem !== "noCli";
    const windows = (read?.windows ?? []).map((w) => ({ label: w.label, percent: Math.round(w.usedPercent), resetsAt: w.resetsAt, ...(w.group && { group: w.group }) }));
    let problem = read?.problem;
    if (!a.apiProvider && cli && !cli.installed && windows.length === 0 && (!problem || problem === "signedOut" || problem === "noReading")) {
      problem = "noCli";
    }
    return {
    id: a.id,
    agent: a.agent,
    name: a.name,
    dir: a.dir,
    builtin: a.builtin,
    isDefault: a.isDefault,
    apiProvider: a.apiProvider,
    apiModel: a.apiModel,
    windows,
    ...(read?.checkedAt && { checkedAt: read.checkedAt }),
    ...(problem && { problem }),
    ...(read?.loginCommand && { loginCommand: read.loginCommand }),
    cliInstalled,
    ...(cli?.installable && { installable: cli.installable }),
    ...(cli?.installHint && { installHint: cli.installHint }),
  };
  });
}

/** True only when the account can actually start new sessions (API key or installed, signed-in CLI). */
export const isAccountUsable = (
  a: Pick<AccountRow, "apiProvider" | "cliInstalled" | "problem">,
): boolean =>
  Boolean(
    a.apiProvider ||
      (a.cliInstalled !== false &&
        a.problem !== "noCli" &&
        a.problem !== "signedOut" &&
        a.problem !== "expired"),
  );

/** The windows that decide whether the account can work, excluding expired windows when `nowSec` is given. */
export const decidingOf = (a: Pick<AccountRow, "windows">, nowSec = 0): QuotaWindow[] =>
  deciding(nowSec > 0 ? a.windows.filter((w) => !isWindowExpired(w, nowSec)) : a.windows, (w) => w.percent);

/** Highest 5h/7d usage of an account (0 without readings). */
export const peak = (a: AccountRow, nowSec = 0): number => decidingOf(a, nowSec).reduce((m, w) => Math.max(m, w.percent), 0);

/** Suggest switching new sessions when the default account is >= 70% and a sibling of the same agent has room. */
export function switchAdvice(rows: AccountRow[], nowSec = 0): { from: AccountRow; to: AccountRow } | null {
  for (const from of rows.filter((r) => r.isDefault && peak(r, nowSec) >= 70)) {
    const to = rows
      .filter((r) => r.agent === from.agent && r.id !== from.id && decidingOf(r, nowSec).length > 0 && peak(r, nowSec) < peak(from, nowSec) - 20)
      .sort((a, b) => peak(a, nowSec) - peak(b, nowSec))[0];
    if (to) return { from, to };
  }
  return null;
}

export const quotaColor = (percent: number): string =>
  percent >= 90 ? "var(--rose)" : percent >= 70 ? "var(--amber)" : "var(--emerald)";

/**
 * Daily maxima of observed 5h quota only. Missing observations stay missing. `current`: what the card shows now, which
 * the history may not have yet; today's bar never says less.
 */
export function accountWeek(samples: UsageSample[], accountId: string | undefined, now: Date, current?: number) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  start.setDate(start.getDate() - (start.getDay() + 6) % 7);
  const names = [["Pn", "Poniedziałek"], ["Wt", "Wtorek"], ["Śr", "Środa"], ["Cz", "Czwartek"], ["Pt", "Piątek"], ["Sb", "Sobota"], ["Nd", "Niedziela"]];
  return names.map(([label, day], index) => {
    const date = new Date(start); date.setDate(start.getDate() + index);
    const end = new Date(date); end.setDate(date.getDate() + 1);
    const values = samples.filter(s => s.accountId === accountId && !s.group && s.label === "5h"
      && s.recordedAt >= date.getTime() / 1000 && s.recordedAt < end.getTime() / 1000
      && s.recordedAt <= now.getTime() / 1000 && Number.isFinite(s.usedPercent) && s.usedPercent >= 0 && s.usedPercent <= 100)
      .map(s => s.usedPercent);
    if (current !== undefined && date <= now && now < end) values.push(current);
    return { label, day, value: values.length ? Math.round(Math.max(...values)) : null };
  });
}
