// Compares contrast, names and touch targets with axe-core, place by place: node test/axe.ts <list.json> [part of a name].
// axe-core is a yardstick for the tests only and never goes into the built file.
import fs from "node:fs";
import { createRequire } from "node:module";
import type { Page } from "playwright-core";
import type { Report } from "../src/types";
import { openBrowser, runCheck, withTarget, type Target } from "./browser.ts";

const RULES = {
  contrast: ["color-contrast"],
  "no-name": ["button-name", "link-name", "label", "select-name", "input-button-name", "aria-input-field-name", "aria-command-name", "aria-toggle-field-name", "summary-name"],
  "touch-target": ["target-size"],
} as const;
type Judged = keyof typeof RULES;

interface Place {
  rule: string;
  state: "wrong" | "unknown" | "fine";
  selector: string;
  text: string;
  x: number;
  y: number;
  right: number;
  bottom: number;
}

const axeCode = fs.readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

/** Runs in the page. */
const runAxe = async (rules: string[]) => {
  type Node = { target: unknown[]; element?: Element };
  type Found = { id: string; nodes: Node[] };
  const axe = (globalThis as unknown as { axe: { run(where: Document, options: object): Promise<{ violations: Found[]; incomplete: Found[]; passes: Found[] }> } }).axe;
  const start = performance.now();
  const result = await axe.run(document, { runOnly: { type: "rule", values: rules }, rules: { "target-size": { enabled: rules.includes("target-size") } }, elementRef: true, resultTypes: ["violations", "incomplete", "passes"] });
  const ms = performance.now() - start;
  const places = ([["wrong", result.violations], ["unknown", result.incomplete], ["fine", result.passes]] as const).flatMap(([state, list]) =>
    list.flatMap((rule) => rule.nodes.map((node) => {
      const r = node.element?.getBoundingClientRect() ?? new DOMRect();
      return { rule: rule.id, state, selector: String(node.target.at(-1)), text: (node.element?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40), x: r.left + scrollX, y: r.top + scrollY, right: r.right + scrollX, bottom: r.bottom + scrollY };
    })));
  return { ms, places };
};

const [listFile, part = ""] = process.argv.slice(2);
const targets = (JSON.parse(fs.readFileSync(listFile, "utf8")) as Target[]).filter((t) => t.name.includes(part));
const browser = await openBrowser();
const total: Record<string, { both: number; onlyOurs: number; oursAxeUnsure: number; onlyAxe: number }> = {};
const times: { ours: number; axe: number }[] = [];
const lines: string[] = [];

async function compare(page: Page, name: string, touch: boolean): Promise<void> {
  await page.evaluate(axeCode);
  const ours: Report = await runCheck(page, { waitedMs: 0, touch });
  const kinds = (Object.keys(RULES) as Judged[]).filter((kind) => touch || kind !== "touch-target");
  const axe = (await page.evaluate(runAxe, kinds.flatMap((kind) => [...RULES[kind]]))) as { ms: number; places: Place[] };
  times.push({ ours: ours.ms, axe: axe.ms });
  for (const kind of kinds) {
    const sum = (total[kind] ??= { both: 0, onlyOurs: 0, oursAxeUnsure: 0, onlyAxe: 0 });
    const rules = RULES[kind] as readonly string[];
    const theirs = axe.places.filter((p) => rules.includes(p.rule));
    const rects = ours.problems.filter((p) => p.kind === kind).flatMap((p) => p.rects.map((r) => ({ r, p })));
    const inside = (r: { x: number; y: number; width: number; height: number }, p: Place) => {
      const x = r.x + r.width / 2;
      const y = r.y + r.height / 2;
      return x >= p.x - 3 && x <= p.right + 3 && y >= p.y - 3 && y <= p.bottom + 3;
    };
    for (const { r, p } of rects) {
      const hits = theirs.filter((t) => inside(r, t));
      if (hits.some((t) => t.state === "wrong")) sum.both++;
      else if (hits.some((t) => t.state === "unknown")) sum.oursAxeUnsure++;
      else {
        sum.onlyOurs++;
        lines.push(`only ours  ${kind} | ${name} | ${p.element?.text} | ${JSON.stringify(p.numbers)} | ${p.element?.selector.slice(-80)} | ${r.x},${r.y}`);
      }
    }
    // A group shows at most fifty places.
    if (rects.length >= 50) continue;
    for (const t of theirs.filter((one) => one.state === "wrong")) {
      if (rects.some(({ r }) => inside(r, t) || (r.x <= (t.x + t.right) / 2 && r.x + r.width >= (t.x + t.right) / 2 && r.y <= (t.y + t.bottom) / 2 && r.y + r.height >= (t.y + t.bottom) / 2))) continue;
      sum.onlyAxe++;
      lines.push(`only axe   ${kind} | ${name} | ${t.text} | ${t.rule} | ${t.selector.slice(-80)} | ${Math.round(t.x)},${Math.round(t.y)} ${Math.round(t.right - t.x)}x${Math.round(t.bottom - t.y)}`);
    }
  }
}

const queue = [...targets];
const work = async () => {
  for (let target = queue.shift(); target; target = queue.shift()) {
    const { name, touch = false } = target;
    await withTarget(browser, target, (page) => compare(page, name, touch)).catch((e: Error) => lines.push(`not opened ${name}: ${e.message.split("\n")[0]}`));
  }
};
await Promise.all([work(), work()]);
await browser.close();
console.log(lines.join("\n"));
console.table(total);
const middle = (list: number[]) => list.sort((a, b) => a - b)[list.length >> 1];
console.log(`median: ours ${middle(times.map((t) => t.ours)).toFixed(0)} ms for everything, axe ${middle(times.map((t) => t.axe)).toFixed(0)} ms for these rules`);
