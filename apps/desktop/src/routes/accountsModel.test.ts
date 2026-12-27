import { describe, expect, it } from "vitest";
import type { Account, AccountUsage } from "@desk2/protocol";
import { buildAccountRows, dayClock, fmtReset, peak, resetsIn, switchAdvice, windowElapsed, windowForecast } from "./accountsModel";

const acc = (id: string, agent: Account["agent"], isDefault = false): Account => ({ id, agent, name: id, dir: `/x/${id}`, builtin: false, isDefault });
const use = (accountId: string, pct: number, resetsAt = 0): AccountUsage => ({ accountId, agent: "claude", windows: [{ label: "5h", usedPercent: pct, resetsAt }] });

describe("accounts model", () => {
  it("formats the time left", () => {
    expect(fmtReset(6120, 0)).toBe("1 h 42 min");
    expect(fmtReset(30 * 60, 0)).toBe("30 min");
    expect(fmtReset(3 * 86400 + 4 * 3600, 0)).toBe("3 d 4 h");
    expect(fmtReset(0, 100)).toBe("< 1 min");
  });

  it("formats Desk 1 reset countdown, clock/day, elapsed share and pace forecast", () => {
    expect(resetsIn(1800, 0)).toBe("30 min");
    expect(resetsIn(5400, 0)).toBe("1 h 30 min");
    expect(resetsIn(3 * 86400 + 7200, 0)).toBe("3 d 2 h");

    const now = new Date(2026, 11, 16, 12, 0).getTime() / 1000;
    const days = ["nd.", "pn.", "wt.", "śr.", "czw.", "pt.", "sob."];
    expect(dayClock(now + 2 * 3600, now, days)).toBe("14:00");
    expect(dayClock(now + 2 * 86400 + 3600, now, days)).toBe("pt. 13:00");

    expect(windowElapsed(0, "5h", now)).toBeNull();
    expect(windowElapsed(now - 10, "5h", now)).toBeNull();
    expect(windowElapsed(now + 2.5 * 3600, "5h", now)).toBeCloseTo(0.5, 4);

    // First 10% of the window gives no forecast yet.
    expect(windowForecast(10, now + 4.8 * 3600, "5h", now)).toBeNull();
    // 50% used after 2h05m -> hits 100% before reset.
    const fast = windowForecast(50, now + 2 * 3600 + 55 * 60, "5h", now)!;
    expect(fast.pacePerHour).toBeCloseTo(24, 0);
    expect(fast.endsAt).not.toBeNull();
    expect(fast.beforeReset).toBeGreaterThan(2900);
    // 7d window gives daily budget.
    const week = windowForecast(40, now + 3 * 86400, "7d", now)!;
    expect(week.endsAt).toBeNull();
    expect(week.dailyBudget).toBeCloseTo(20, 1);
  });

  it("joins usage to accounts, omits Gemini CLI and keeps Antigravity", () => {
    const rows = buildAccountRows(
      [acc("a", "claude", true), acc("b", "claude"), acc("gemini-default", "gemini", true), acc("agy-default", "agy" as Account["agent"], true)],
      [use("a", 73.6)],
    );
    expect(rows.map((r) => r.id)).toEqual(["a", "b", "agy-default"]);
    expect(rows[0].windows[0].percent).toBe(74);
    expect(rows[1].windows).toEqual([]);
  });

  it("suggests the emptier sibling only when the default is near the limit and ignores expired windows", () => {
    const now = 1_800_000_000;
    const hot = buildAccountRows([acc("a", "claude", true), acc("b", "claude")], [use("a", 74, now + 3600), use("b", 12, now + 3600)]);
    expect(switchAdvice(hot, now)?.to.id).toBe("b");
    const expired = buildAccountRows([acc("a", "claude", true), acc("b", "claude")], [use("a", 95, now - 60), use("b", 12, now + 3600)]);
    expect(peak(expired[0], now)).toBe(0);
    expect(switchAdvice(expired, now)).toBeNull();
    const calm = buildAccountRows([acc("a", "claude", true), acc("b", "claude")], [use("a", 40), use("b", 12)]);
    expect(switchAdvice(calm)).toBeNull();
    const noSibling = buildAccountRows([acc("a", "claude", true)], [use("a", 90)]);
    expect(switchAdvice(noSibling)).toBeNull();
  });
});
