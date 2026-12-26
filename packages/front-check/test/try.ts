// The test pages in one tab, without the test runner: node test/try.ts [part of a case id].
import type { Page } from "playwright-core";
import { openBrowser, openCase, runCheck } from "./browser.ts";
import { bad, good, type Case } from "./cases.ts";

const part = process.argv[2] ?? "";
const browser = await openBrowser();
const kinds = (list: { kind: string }[]) => [...new Set(list.map((p) => p.kind))].sort().join(" ");
let failed = 0;
const cases = [...bad, ...good].filter((c) => c.id.includes(part));
const queue = [...cases];
const work = async () => {
  const page = await browser.newPage();
  for (let c = queue.shift(); c; c = queue.shift()) await one(page, c);
};
async function one(page: Page, c: Case): Promise<void> {
  await openCase(page, c);
  const report = await runCheck(page, c.options).catch((e: Error) => ({ problems: [], review: [], error: e.message }));
  const first = report.problems[0]?.element;
  const right = kinds(report.problems) === [...c.expect].sort().join(" ") && kinds(report.review) === [...(c.review ?? [])].sort().join(" ") && (!c.at || `${first?.selector} ${first?.text}`.includes(c.at));
  if (right && !part) return;
  if (!right) failed++;
  console.log(`${right ? "ok  " : "FAIL"} ${c.id}: expected [${c.expect}]${c.review ? ` review [${c.review}]` : ""}`, "error" in report ? report.error : "");
  for (const p of report.problems) console.log(`     ${p.kind} | ${p.say.pl} | ${p.element?.selector} | ${JSON.stringify(p.numbers)}`);
  for (const p of report.review) console.log(`     (review) ${p.kind} | ${p.say.pl} | ${p.element?.selector}`);
}
await Promise.all([work(), work()]);
console.log(`${cases.length - failed} of ${cases.length} right`);
await browser.close();
