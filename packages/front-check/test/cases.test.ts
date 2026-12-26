import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { chromePath, openBrowser, openCase, runCheck } from "./browser";
import { bad, good } from "./cases";

const kinds = (list: { kind: string }[]) => [...new Set(list.map((p) => p.kind))].sort();

describe.skipIf(!chromePath)("test pages in a real Chrome", () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await openBrowser();
    page = await browser.newPage();
  }, 60_000);
  afterAll(() => browser?.close(), 60_000);

  for (const c of [...bad, ...good]) {
    test(c.id, async () => {
      await openCase(page, c);
      const report = await runCheck(page, c.options);
      const seen = [...report.problems, ...report.review].map((p) => `${p.kind}: ${p.say.en} @ ${p.element?.selector}`).join("\n");
      expect(kinds(report.problems), seen).toEqual([...c.expect].sort());
      expect(kinds(report.review), seen).toEqual([...(c.review ?? [])].sort());
      if (c.at) expect(`${report.problems[0].element?.selector} ${report.problems[0].element?.text}`).toContain(c.at);
      for (const p of report.problems) {
        expect(p.key).not.toBe("");
        // The sentence itself has no holes; what it quotes from the page may have them.
        expect(p.say.pl.replace(/„[^”]*”/g, "")).not.toMatch(/undefined|NaN|\{/);
        expect(p.say.en.replace(/“[^”]*”/g, "")).not.toMatch(/undefined|NaN|\{/);
      }
    });
  }
});
