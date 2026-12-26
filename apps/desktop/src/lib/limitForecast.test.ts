import { describe, expect, it } from "vitest";
import type { Account } from "@desk2/protocol";
import type { UsageSample } from "./accountDataApi";
import { about, roomiest, runsOut, limitPace } from "./limitForecast";

const NOW = new Date(2027, 0, 10, 22).getTime();
const MIN = 60_000;
const RENEWS = NOW / 1000 + 7 * 3600;
/** A reading so many minutes ago. */
const read = (ago: number, usedPercent: number, over: Partial<UsageSample> = {}): UsageSample =>
  ({ accountId: "a", agent: "claude", label: "5h", recordedAt: (NOW - ago * MIN) / 1000, usedPercent, resetsAt: RENEWS, ...over });
const hours = (samples: UsageSample[]) => {
  const out = runsOut(samples, "a", NOW);
  return out && (out.at - NOW) / (60 * MIN);
};

describe("when an account runs out", () => {
  it("goes by the pace of the last two hours", () => {
    expect(hours([read(120, 20), read(60, 30), read(0, 40)])).toBe(6);
    expect(runsOut([read(120, 20), read(60, 30), read(0, 40)], "a", NOW)!.renews).toBe(RENEWS * 1000);
    expect(hours([read(300, 0), read(120, 20), read(60, 30), read(0, 40)]), "what is older does not count").toBe(6);
    expect(hours([read(140, 20), read(80, 30), read(20, 40)]), "counted from the last reading").toBeNull();
    expect(hours([read(110, 20), read(65, 30), read(20, 40)])).toBeCloseTo(4.5 - 1 / 3);
  });
  it("says nothing when it knows too little", () => {
    expect(hours([])).toBeNull();
    expect(hours([read(60, 30), read(0, 90)]), "two readings").toBeNull();
    expect(hours([read(20, 30), read(10, 50), read(0, 90)]), "all within minutes").toBeNull();
    expect(hours([read(115, 30), read(90, 50), read(60, 80)]), "an old reading").toBeNull();
    expect(runsOut([read(120, 20), read(60, 30), read(0, 40)], "b", NOW), "another account").toBeNull();
    const model = { label: "7d", group: "Fable" };
    expect(hours([read(120, 20, model), read(60, 30, model), read(0, 40, model)]), "the limit of one model").toBeNull();
  });
  it("says nothing of an account that lasts", () => {
    expect(hours([read(120, 40), read(60, 40), read(0, 40)])).toBeNull();
    expect(hours([read(120, 10), read(60, 11), read(0, 12)]), "it renews before").toBeNull();
  });
  it("starts anew in a window that has renewed", () => {
    const old = { resetsAt: NOW / 1000 - 1800 };
    expect(hours([read(110, 80, old), read(70, 95, old), read(20, 5), read(0, 10)])).toBeNull();
    expect(hours([read(120, 20, { resetsAt: RENEWS + 40 }), read(60, 30, { resetsAt: RENEWS - 40 }), read(0, 40)]), "the same window").toBe(6);
  });
  it("takes the window that ends the work first", () => {
    const week = { label: "7d", resetsAt: RENEWS + 90_000 };
    expect(hours([read(120, 20), read(60, 30), read(0, 40), read(120, 94, week), read(60, 95, week), read(0, 96, week)])).toBe(4);
  });
  it("is said to ten minutes", () => {
    expect(new Date(about(new Date(2027, 0, 11, 1, 57).getTime())).getHours()).toBe(2);
    expect(new Date(about(new Date(2027, 0, 11, 2, 4).getTime())).getMinutes()).toBe(0);
  });
});

describe("the pace of a limit", () => {
  const DAY = 86_400, now = NOW / 1000;
  /** A week that renewed so many days ago. */
  const week = (days: number, percent: number) => ({ label: "7d" as const, percent, resetsAt: now + (7 - days) * DAY });

  it("is the average since the renewal and says when the limit ends", () => {
    const pace = limitPace(week(2, 40), now);
    expect(pace.elapsed).toBeCloseTo(200 / 7);
    expect(pace.rate).toBeCloseTo(20);
    expect(pace.atReset).toBeCloseTo(140);
    expect((pace.runsOutAt! - now) / DAY).toBeCloseTo(3);
    expect(pace.budget).toBeCloseTo(12);
  });
  it("ends sooner at a higher pace, and after the renewal at a low one", () => {
    expect(limitPace(week(2, 60), now).runsOutAt!).toBeLessThan(limitPace(week(2, 40), now).runsOutAt!);
    const slow = limitPace(week(2, 10), now);
    expect(slow.atReset).toBeCloseTo(35);
    expect(slow.runsOutAt!).toBeGreaterThan(week(2, 10).resetsAt);
  });
  it("counts an old reading from when it was read", () => {
    const pace = limitPace(week(3, 40), now, now - DAY);
    expect(pace.rate).toBeCloseTo(20);
    expect((pace.runsOutAt! - now) / DAY).toBeCloseTo(2);
    expect(pace.elapsed).toBeCloseTo(300 / 7);
  });
  it("is said by the hour in a window of five hours", () => {
    const pace = limitPace({ label: "5h", percent: 40, resetsAt: now + 3 * 3600 }, now);
    expect(pace.elapsed).toBeCloseTo(40);
    expect(pace.rate).toBeCloseTo(20);
    expect(pace.atReset).toBeCloseTo(100);
    expect((pace.runsOutAt! - now) / 3600).toBeCloseTo(3);
    expect(pace.budget).toBeCloseTo(20);
    expect(limitPace({ label: "5h", percent: 3, resetsAt: now + 4.9 * 3600 }, now).rate, "just begun").toBeNull();
    expect(limitPace({ label: "5h", percent: 3, resetsAt: now + 1800 }, now).budget, "the last hour").toBeNull();
  });
  it("invents nothing for a new week, an unused limit or the last day", () => {
    expect(limitPace(week(0.1, 2), now)).toMatchObject({ rate: null, atReset: null, runsOutAt: null });
    expect(limitPace(week(2, 0), now)).toMatchObject({ rate: 0, atReset: 0, runsOutAt: null });
    expect(limitPace(week(6.5, 50), now).budget).toBeNull();
    expect(limitPace(week(2, 100), now)).toMatchObject({ runsOutAt: now, budget: 0 });
  });
});

describe("the account to go on with", () => {
  const account = (id: string, over: Partial<Account> = {}): Account => ({ id, agent: "claude", name: id, dir: "", builtin: false, isDefault: false, ...over });
  const accounts = [account("a"), account("b"), account("c"), account("paid", { apiProvider: "anthropic" }), account("x", { agent: "codex" })];
  const left = (rooms: Record<string, number>) => Object.entries(rooms).map(([id, n]) => ({ id, left: n }));

  it("is the one of the same agent with the most room, and never one paid by a key", () => {
    expect(roomiest(accounts, left({ a: 99, b: 40, c: 71, paid: 100, x: 100 }), "a", new Set())).toEqual({ id: "c", left: 71 });
  });
  it("is none when nothing is known, all is used up or it ends this night too", () => {
    expect(roomiest(accounts, left({ a: 30 }), "a", new Set())).toBeNull();
    expect(roomiest(accounts, left({ a: 30, b: 0 }), "a", new Set())).toBeNull();
    expect(roomiest(accounts, left({ a: 30, b: 60 }), "a", new Set(["b"]))).toBeNull();
    expect(roomiest(accounts, left({ gone: 90 }), "gone", new Set())).toBeNull();
  });
});
