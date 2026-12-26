import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import changelog from "../../../../CHANGELOG.md?raw";
import { requireWhatsNew, WHATS_NEW_DIR, whatsNewProblems } from "../../../../scripts/whats-new.mjs";
import { compareSemver, parseChangelog } from "./changelog";
import { SCREENS } from "./nav";
import { OPTION_GROUPS } from "./optionTabs";
import { DESCRIBED, loadNotes, mixTops, newsDate, newsTarget, shownVersion, unseenVersions, type NewsItem, type VersionNotes } from "./whatsNew";

const LIST = ["2.0.14", "2.0.13", "2.0.12", "2.0.11"];
const item = (title: string): NewsItem => ({ pl: { title, text: "x" }, en: { title, text: "x" } });
const notes = (...titles: string[]): VersionNotes => ({ top: titles.map(item) });

describe("the descriptions that come with Desk", () => {
  it.each(DESCRIBED)("%s is complete in both languages and leads to places that exist", async (version) => {
    const all = await loadNotes(version);
    expect(whatsNewProblems(all)).toEqual([]);
    const icons = new Set<string>(["shield", ...SCREENS, ...OPTION_GROUPS.flatMap((g) => g.items.map(([id]) => id))]);
    for (const x of [...all.top, ...(all.faster ?? []), ...(all.phone ?? [])]) {
      if (x.show) expect(newsTarget(x.show), x.show).not.toBeNull();
      if (x.icon) expect(icons, x.icon).toContain(x.icon);
    }
    // Written ahead of a release it may be, but never about a version that was skipped.
    const released = parseChangelog(changelog).map((r) => r.version);
    expect(released.includes(version) || compareSemver(version, released[0]) > 0, version).toBe(true);
  });
  it("are listed from the newest", () => expect(DESCRIBED.slice(-4)).toEqual(LIST));
});

describe("which versions are new for the person", () => {
  it("takes what came after the last read version and is in this Desk", () => {
    expect(unseenVersions("2.0.14", "2.0.12", LIST)).toEqual(["2.0.14", "2.0.13"]);
    expect(unseenVersions("2.0.13", "2.0.12", LIST)).toEqual(["2.0.13"]);
    expect(unseenVersions("2.0.14", "2.0.14", LIST)).toEqual([]);
    expect(unseenVersions("2.0.14", "2.1.0", LIST)).toEqual([]);
  });
  it("gives only the newest to who never read any, and nothing for a version without a description", () => {
    expect(unseenVersions("2.0.14", "", LIST)).toEqual(["2.0.14"]);
    expect(unseenVersions("2.0.15", "2.0.14", LIST)).toEqual([]);
  });
  it("shows the newest description in the browser preview", () => {
    expect(shownVersion("2.0.0-alpha.1", true, LIST)).toBe("2.0.14");
    expect(shownVersion("2.0.13", false, LIST)).toBe("2.0.13");
  });
});

it("mixes the versions so that each has its best news near the top", () => {
  const mixed = mixTops([{ version: "2", item: notes("a", "b", "c") }, { version: "1", item: notes("d") }]);
  expect(mixed.map((x) => x.version + x.item.pl.title)).toEqual(["2a", "1d", "2b", "2c"]);
  expect(mixTops([])).toEqual([]);
});

it("leads only to screens and sections that exist", () => {
  expect(newsTarget("start")).toEqual({ screen: "start" });
  expect(newsTarget("opcje/smooth")).toEqual({ screen: "opcje", tab: "smooth" });
  for (const bad of [undefined, "", "nowhere", "toString", "opcje/nowhere", "start/smooth"]) expect(newsTarget(bad), bad).toBeNull();
});

it("writes a day with its year only when the year is another one", () => {
  const now = new Date(2026, 11, 26);
  expect(newsDate("2026-12-24", "pl", false, now)).toBe("24 grudnia");
  expect(newsDate("2026-12-24", "pl", true, now)).toBe("24 grudnia 2026");
  expect(newsDate("2025-12-24", "pl", false, now)).toBe("24 gru 2025");
  expect(newsDate("2026-12-24", "en", false, now)).toBe("December 24");
  expect(newsDate(null, "pl")).toBe("");
  expect(newsDate("soon", "pl")).toBe("soon");
});

describe("the check before a release", () => {
  const good = { top: [{ pl: { title: "a", text: "b" }, en: { title: "a", text: "b" } }], fixes: [{ pl: "a", en: "b" }] };
  it("names what is missing", () => {
    expect(whatsNewProblems(good)).toEqual([]);
    expect(whatsNewProblems(null)).toHaveLength(1);
    expect(whatsNewProblems({ ...good, top: [] })).toEqual(["top has 0 entries, it needs 1 to 5"]);
    expect(whatsNewProblems({ ...good, top: Array(6).fill(good.top[0]) })).toHaveLength(1);
    expect(whatsNewProblems({ ...good, phone: [{ pl: { title: "a", text: "b" } }] })).toEqual(["phone[0].en.title is empty", "phone[0].en.text is empty"]);
    expect(whatsNewProblems({ ...good, top: [{ ...good.top[0], pl: { title: "a", text: "b", limit: "c" } }] })).toHaveLength(1);
    expect(whatsNewProblems({ ...good, fixes: [{ pl: "a", en: " " }], fixed: [] })).toEqual(['unknown group "fixed"', "fixes[0].en is empty"]);
  });
  it("stops a stable version without a description and lets a prerelease through", () => {
    const base = mkdtempSync(join(tmpdir(), "whats-new-"));
    try {
      expect(() => requireWhatsNew("3.0.0-alpha.1", base)).not.toThrow();
      expect(() => requireWhatsNew("3.0.0", base)).toThrow("is missing");
      const file = join(base, WHATS_NEW_DIR, "3.0.0.json");
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(good));
      expect(() => requireWhatsNew("3.0.0", base)).not.toThrow();
      writeFileSync(file, "{}");
      expect(() => requireWhatsNew("3.0.0", base)).toThrow("1 to 5");
    } finally { rmSync(base, { recursive: true }); }
  });
});
