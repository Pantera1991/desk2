// How long one check takes: node test/time.ts <list.json> [part of a name] [rounds].
// The first check on a freshly opened page is slower than the next ones, so both are shown.
import fs from "node:fs";
import { bundle } from "../build.mjs";
import type { Options, Report } from "../src/types";
import { openBrowser, withTarget, type Target } from "./browser.ts";

const [listFile, part = "", rounds = "15"] = process.argv.slice(2);
const targets = (JSON.parse(fs.readFileSync(listFile, "utf8")) as Target[]).filter((t) => t.name.includes(part));
const code = await bundle();
const browser = await openBrowser();
const middle = (list: number[]) => [...list].sort((a, b) => a - b)[list.length >> 1];
const rows: { view: string; nodes: number; next: number; first: number }[] = [];

for (const target of targets) {
  for (const width of target.widths ?? [1280]) {
    // Opened anew for every width: only then the first check is really the first.
    await withTarget(browser, { ...target, widths: [width] }, async (page) => {
      await page.evaluate(code);
      const ms: number[] = [];
      for (let i = 0; i < Number(rounds); i++) {
        ms.push(await page.evaluate((o) => (globalThis as unknown as { __frontCheck: { check(o: Options): Report } }).__frontCheck.check(o).ms, { ...target.options }));
        await page.waitForTimeout(20);
      }
      rows.push({ view: `${target.name} ${width}`, nodes: await page.evaluate(() => document.querySelectorAll("*").length), next: middle(ms.slice(1)), first: ms[0] });
    }).catch((e: Error) => console.log(`${target.name}: ${e.message.split("\n")[0]}`));
  }
}
await browser.close();
rows.sort((a, b) => b.nodes - a.nodes);
for (const r of rows.slice(0, 20)) console.log(`${r.view.padEnd(40)} ${String(r.nodes).padStart(6)} elements  first ${r.first.toFixed(1).padStart(6)} ms  next ${r.next.toFixed(1).padStart(6)} ms`);
console.log(`median of ${rows.length} views: first ${middle(rows.map((r) => r.first)).toFixed(1)} ms, next ${middle(rows.map((r) => r.next)).toFixed(1)} ms`);
