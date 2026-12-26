import { describe, expect, it } from "vitest";
import type { UsageSample } from "@/lib/accountDataApi";
import { accountLimits, commonReset, firstToEnd, forecastEnd, fullHours, limitSpan, midnights, percentAt, spread, type LimitRow } from "./limitsModel";

const DAY = 86_400, NOW = new Date(2026, 11, 26, 16).getTime() / 1000;
/** A weekly limit that renewed so many days ago. */
const week = (percent: number, group?: string, days = 4) => ({ label: "7d" as const, percent, resetsAt: NOW + (7 - days) * DAY, ...(group && { group }) });
const row = (id: string, windows: LimitRow["windows"], over: Partial<LimitRow> = {}): LimitRow => ({ id, name: id, windows, avatar: "claude", from: "", ...over });
const read = (daysAgo: number, usedPercent: number, over: Partial<UsageSample> = {}): UsageSample =>
  ({ accountId: "a", agent: "claude", label: "7d", recordedAt: NOW - daysAgo * DAY, usedPercent, resetsAt: NOW + 3 * DAY, ...over });
const one = (w: LimitRow["windows"][number], over: Partial<LimitRow> = {}) => accountLimits([row("a", [w], over)], "a", [], NOW)[0];

describe("weekly limits", () => {
  it("begin with the active account and put it before its models", () => {
    const limits = accountLimits([row("b", [week(5)]), row("a", [{ ...week(9), label: "5h" }, week(72, "Fable"), week(28)]), row("c", [])], "a", [], NOW);
    expect(limits.map((l) => [l.account, l.group, l.percent])).toEqual([["a", undefined, 28], ["a", "Fable", 72], ["b", undefined, 5]]);
  });
  it("say what the pace of now leads to", () => {
    expect([week(100), week(72), week(28), week(0), week(1, undefined, 0.05)].map((w) => one(w).state)).toEqual(["spent", "ends", "lasts", "unused", "new"]);
    expect(one(week(90), { checkedAt: NOW - 1.5 * DAY }).state, "ran out after an old reading").toBe("past");
    expect(one(week(50, undefined, 7.1)), "renewed since").toBeUndefined();
  });
  it("take only the readings of the same limit in this week", () => {
    const samples = [
      read(3, 10), read(1, 20, { resetsAt: NOW + 3 * DAY + 40 }), read(2, 15), read(2, 50, { group: "Fable" }), read(2, 9, { accountId: "b" }), read(1, 99, { label: "5h" }), read(3.5, 95, { resetsAt: NOW - 4 * DAY }),
    ];
    const [all, model] = accountLimits([row("a", [week(28), week(72, "Fable")])], "a", samples, NOW);
    expect(all.points.map((p) => p[1])).toEqual([10, 15, 20, 28]);
    expect(model.points.map((p) => p[1])).toEqual([50, 72]);
  });
  it("are read in the window of five hours too, apart from the week", () => {
    const five = (percent: number, group?: string) => ({ label: "5h" as const, percent, resetsAt: NOW + 2 * 3600, ...(group && { group }) });
    const now5 = { label: "5h", resetsAt: NOW + 2 * 3600 };
    const samples = [read(2 / 24, 30, now5), read(1 / 24, 50, now5), read(1 / 24, 4, { ...now5, group: "Gemini" }), read(1 / 24, 26)];
    const limits = accountLimits([row("a", [five(60), five(6, "Gemini"), week(28)])], "a", samples, NOW, "5h");
    expect(limits.map((l) => [l.percent, l.state, l.points.map((p) => p[1])])).toEqual([[60, "lasts", [30, 50, 60]], [6, "lasts", [4, 6]]]);
    expect(limitSpan(limits)).toEqual([NOW - 3 * 3600, NOW + 2 * 3600]);
    expect(fullHours(NOW - 1800, NOW + 3600).map((d) => d.getHours()), "without the end").toEqual([16]);
    expect(accountLimits([row("a", [{ ...five(0), resetsAt: NOW + 5 * 3600 }])], "a", [], NOW, "5h")[0].state, "nothing has begun it").toBe("unused");
  });
  it("know the use at a moment, and nothing before the first reading", () => {
    const [l] = accountLimits([row("a", [week(72)])], "a", [read(2, 40)], NOW);
    expect(percentAt(l, NOW - 3 * DAY)).toBeNull();
    expect(percentAt(l, NOW - DAY)).toBeCloseTo(56);
    expect(percentAt(l, NOW + DAY)).toBeCloseTo(90);
    expect(percentAt(l, NOW + 2.5 * DAY), "after it has run out").toBe(100);
    expect(percentAt(one(week(100)), NOW + DAY), "already spent stays 100% until reset").toBe(100);
    expect(percentAt(one(week(0)), NOW + DAY), "no forecast").toBeNull();
    expect(forecastEnd(one(week(28)))).toEqual([NOW + 3 * DAY, 49]);
  });
  it("speak first of what is used up, then of what ends first", () => {
    const limits = accountLimits([row("a", [week(28), week(72, "Fable"), week(80, "Opus")])], "a", [], NOW);
    expect(firstToEnd(limits)!.group).toBe("Opus");
    expect(firstToEnd([...limits, one(week(100, "Haiku"))])!.group).toBe("Haiku");
    expect(firstToEnd([limits[0]])).toBeNull();
  });
  it("share one axis", () => {
    const limits = accountLimits([row("a", [week(1), week(1, "x", 3)])], "a", [], NOW);
    expect(limitSpan(limits)).toEqual([NOW - 4 * DAY, NOW + 4 * DAY]);
    expect(commonReset(limits)).toBeNull();
    expect(commonReset([limits[0]])).toBe(NOW + 3 * DAY);
    expect(midnights(NOW, NOW + 3 * DAY).map((d) => [d.getDate(), d.getHours()])).toEqual([[27, 0], [28, 0], [29, 0]]);
    expect(spread([50, 10, 52], 8)).toEqual([50, 10, 58]);
  });
});
