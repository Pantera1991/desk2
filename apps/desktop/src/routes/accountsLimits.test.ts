import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Account, AccountUsage } from "@desk2/protocol";
import { deciding } from "@/lib/limits";
import { accountWithRoom } from "@/lib/childReports";
import { accountWeek, buildAccountRows, peak } from "./accountsModel";
import { Component } from "./dc/accounts.logic";
import { limitsOf } from "./startModel";
import { managerUsage } from "./managerModel";

const NOW = new Date(2026, 11, 16, 12).getTime() / 1000;
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW * 1000); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

// The backend lists a built-in account for agy too, though Desk adds no others to it.
const account = (id: string, agent: Account["agent"] | "agy", isDefault = true): Account => ({ id, agent: agent as Account["agent"], name: id, dir: `/x/${id}`, builtin: isDefault, isDefault });
const window_ = (label: "5h" | "7d", usedPercent: number, group?: string, resetsAt?: number) => ({ label, usedPercent, resetsAt: resetsAt ?? (NOW + (label === "5h" ? 3600 : 86_400)), ...(group && { group }) });
const agy: AccountUsage = {
  accountId: "agy-default", agent: "agy", checkedAt: NOW,
  windows: [window_("7d", 100, "Gemini"), window_("5h", 9, "Gemini"), window_("7d", 0, "Claude and GPT", 0), window_("5h", 0, "Claude and GPT", 0)],
};
type CardWindow = {
  label: string; value: string; percent: number; width: string; title: string;
  hasTick: boolean; tickLeft: string; hasMeta: boolean; resetText: string;
  hasElapsed: boolean; elapsedText: string; hasForecast: boolean; forecastText: string; forecastClass: string;
  hasBudget: boolean; budgetText: string;
};
type Card = { name: string; plan: string; avatar: string; note: string; canLogin: boolean; reset?: string; windows: CardWindow[]; login(): Promise<void> };
const cards = (accounts: Account[], usage: AccountUsage[], actions: Record<string, unknown> = {}) =>
  new Component({ rows: buildAccountRows(accounts, usage), history: [], actions }).renderVals() as {
    accounts: Card[]; count: number; readAt: string; chartPercent: string; days: { readout: string }[]; providers: { name: string }[];
  };

describe("limits of model groups", () => {
  it("let the account work while one group has room, and not be stopped by one model", () => {
    expect(deciding(agy.windows, (w) => w.usedPercent).map((w) => w.group)).toEqual(["Claude and GPT", "Claude and GPT"]);
    const claude = [window_("5h", 3), window_("7d", 54), window_("7d", 100, "Fable")];
    expect(deciding(claude, (w) => w.usedPercent)).toHaveLength(2);
    expect(peak(buildAccountRows([account("a", "claude")], [{ accountId: "a", agent: "claude", windows: claude }])[0])).toBe(54);
    expect(accountWithRoom([agy], "agy")).toContain("zajęte 0%");
    expect(managerUsage("agy-default", [agy])).toBe(0);
    expect(limitsOf([agy], [account("agy-default", "agy")])[0].left).toBe(100);
  });
});

describe("accounts screen", () => {
  it("gives Antigravity its own name, mark and separate per-window reset times without a shared footer timer", () => {
    const { accounts, providers } = cards([account("agy-default", "agy")], [agy]);
    expect([accounts[0].plan, accounts[0].avatar]).toEqual(["Google", "antigravity"]);
    expect(accounts[0].reset).toBeUndefined();
    expect(accounts[0].windows.map((w) => `${w.label} ${w.value}`)).toEqual(["Gemini · 7 dni 100%", "Gemini · Okno 5 h 9%", "Claude i GPT · 7 dni 0%", "Claude i GPT · Okno 5 h 0%"]);
    expect(accounts[0].windows[0].resetText).toBe("reset czw. 12:00 · za 24 h 0 min");
    expect(accounts[0].windows[1].resetText).toBe("reset 13:00 · za 1 h 0 min");
    expect(accounts[0].windows[2].resetText).toBe("Nieznany czas odnowienia");
    expect(accounts[0].windows[3].resetText).toBe("Nieznany czas odnowienia");
    expect(accounts[0].windows[2].hasTick).toBe(false);
    expect(providers.map((p) => p.name)).not.toContain("Antigravity");
    expect(providers.map((p) => p.name)).not.toContain("Gemini");
  });

  it("hides Gemini CLI from Connected Accounts and its counter while keeping Antigravity and sign-in actions", async () => {
    const login = vi.fn(async () => {});
    const screen = cards(
      [account("two", "claude", false), account("gemini-default", "gemini"), account("agy-default", "agy")],
      [
        { accountId: "two", agent: "claude", windows: [], problem: "signedOut", loginCommand: "claude auth login" },
        { accountId: "gemini-default", agent: "gemini", windows: [], problem: "notShared" },
        agy,
      ],
      { login },
    );
    expect(screen.count).toBe(2);
    expect(screen.accounts.map((a) => a.name)).toEqual(["two", "agy-default"]);
    expect(screen.accounts[0].windows[0].value).toBe("brak odczytu");
    expect([screen.accounts[0].note, screen.accounts[0].canLogin]).toEqual(["Konto nie jest zalogowane.", true]);
    await screen.accounts[0].login();
    expect(login).toHaveBeenCalledWith("claude auth login");
  });

  it("shows Desk 1 elapsed share, pace forecast and daily budget separately for each window", () => {
    const screen = cards(
      [account("claude-default", "claude"), account("codex-default", "codex")],
      [
        {
          accountId: "claude-default", agent: "claude", checkedAt: NOW,
          windows: [
            window_("5h", 50, undefined, NOW + 2 * 3600 + 55 * 60),
            window_("7d", 40, undefined, NOW + 3 * 86_400),
            window_("7d", 85, "Fable", NOW + 5 * 86_400),
          ],
        },
        {
          accountId: "codex-default", agent: "codex", checkedAt: NOW,
          windows: [
            window_("5h", 12, undefined, NOW + 3 * 3600),
            window_("7d", 7, undefined, NOW + 6 * 86_400),
          ],
        },
      ],
    );
    const [claudeCard, codexCard] = screen.accounts;
    // 5h window running out before reset
    expect(claudeCard.windows[0].resetText).toBe("reset 14:55 · za 2 h 55 min");
    expect(claudeCard.windows[0].elapsedText).toBe("▲ minęło 42% okna");
    expect(claudeCard.windows[0].hasTick).toBe(true);
    expect(claudeCard.windows[0].forecastText).toContain("tempo 24%/h → 100%");
    expect(claudeCard.windows[0].forecastText).toContain("przed resetem");
    expect(claudeCard.windows[0].forecastClass).toBe("warn");
    expect(claudeCard.windows[0].hasBudget).toBe(false);
    // 7d window lasting until reset, with daily budget
    expect(claudeCard.windows[1].resetText).toBe("reset sob. 12:00 · za 3 d 0 h");
    expect(claudeCard.windows[1].elapsedText).toBe("▲ minęło 57% okna");
    expect(claudeCard.windows[1].forecastText).toContain("na koniec okna ok.");
    expect(claudeCard.windows[1].budgetText).toBe("żeby dociągnąć do resetu: najwyżej 20.0% dziennie");
    // Fable 7d window running out > 1 day before reset -> high warning
    expect(claudeCard.windows[2].label).toBe("Fable · 7 dni");
    expect(claudeCard.windows[2].resetText).toBe("reset pn. 12:00 · za 5 d 0 h");
    expect(claudeCard.windows[2].forecastClass).toBe("high");
    // Codex shows both 5h and 7d separately
    expect(codexCard.windows.map((w) => w.label)).toEqual(["Okno 5 h", "7 dni"]);
    expect(codexCard.windows[0].resetText).toBe("reset 15:00 · za 3 h 0 min");
    expect(codexCard.windows[1].resetText).toBe("reset wt. 12:00 · za 6 d 0 h");
  });

  it("does not borrow reset time for unknown windows and hides stale percent for expired windows", () => {
    const screen = cards(
      [account("a", "claude")],
      [{
        accountId: "a", agent: "claude", checkedAt: NOW,
        windows: [
          window_("5h", 0, undefined, 0),
          window_("7d", 78, undefined, NOW - 60),
          window_("7d", 55, "Fable", NOW + 2 * 86_400),
        ],
      }],
    );
    const [unknownWin, expiredWin, activeWin] = screen.accounts[0].windows;
    expect(unknownWin.value).toBe("0%");
    expect(unknownWin.resetText).toBe("Nieznany czas odnowienia");
    expect(unknownWin.hasTick).toBe(false);
    expect(unknownWin.hasForecast).toBe(false);
    expect(expiredWin.value).toBe("—");
    expect(expiredWin.percent).toBe(0);
    expect(expiredWin.width).toBe("0%");
    expect(expiredWin.resetText).toBe("Okno minęło · brak nowego odczytu");
    expect(expiredWin.hasTick).toBe(false);
    expect(activeWin.value).toBe("55%");
    expect(activeWin.resetText).toBe("reset pt. 12:00 · za 2 d 0 h");
  });

  it("says when it read last, and from when old numbers are", () => {
    const usage: AccountUsage[] = [
      { accountId: "a", agent: "claude", windows: [window_("5h", 7)], checkedAt: NOW - 120 },
      { accountId: "b", agent: "claude", windows: [window_("7d", 100)], checkedAt: NOW - 86_400 },
    ];
    const screen = cards([account("a", "claude"), account("b", "claude", false)], usage);
    expect(screen.readAt).toBe("Odczyt 11:58");
    expect([screen.accounts[0].note, screen.accounts[1].note]).toEqual(["", "Stan z 15.12 12:00."]);
  });

  it("shows the number of the card above the week, also when the history lags behind", () => {
    const screen = cards([account("a", "claude")], [{ accountId: "a", agent: "claude", windows: [window_("5h", 7), window_("7d", 7)] }]);
    expect(screen.chartPercent).toBe("7%");
    expect(screen.days[2].readout).toBe("7%");
    const earlier = { accountId: "a", agent: "claude", recordedAt: NOW - 3600, label: "5h" as const, usedPercent: 80, resetsAt: NOW };
    // The day keeps its highest reading.
    expect(accountWeek([earlier], "a", new Date(NOW * 1000), 7)[2].value).toBe(80);
    expect(accountWeek([earlier], "a", new Date(NOW * 1000), 7)[1].value).toBeNull();
  });

  it("does not show the active badge on signed-out, expired, or uninstalled accounts (M-14)", () => {
    const screen = cards(
      [
        account("claude-default", "claude", true),
        account("codex-default", "codex", true),
        account("agy-default", "agy", true),
        account("claude-ready", "claude", true),
      ],
      [
        { accountId: "claude-default", agent: "claude", windows: [], problem: "signedOut", loginCommand: "claude auth login" },
        { accountId: "codex-default", agent: "codex", windows: [], problem: "noCli", loginCommand: "codex login" },
        { accountId: "agy-default", agent: "agy", windows: [], problem: "expired", loginCommand: "agy login" },
        { accountId: "claude-ready", agent: "claude", windows: [window_("5h", 10)] },
      ],
    ) as unknown as { accounts: Array<{ id: string; active: boolean; inactive: boolean; classes: string }> };

    const byId = Object.fromEntries(screen.accounts.map((a) => [a.id, a]));
    expect(byId["claude-default"].active).toBe(false);
    expect(byId["claude-default"].inactive).toBe(false);
    expect(byId["claude-default"].classes).not.toContain("cyan-glow");
    expect(byId["codex-default"].active).toBe(false);
    expect(byId["agy-default"].active).toBe(false);
    expect(byId["claude-ready"].active).toBe(true);
    expect(byId["claude-ready"].classes).toContain("cyan-glow");
  });
});
