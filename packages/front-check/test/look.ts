// Runs the check over real pages and draws sheets with a picture of every problem, so that a person can judge each one.
//   node test/look.ts <list.json> <out folder>
// The list holds the targets described in browser.ts.
import fs from "node:fs";
import path from "node:path";
import type { Page } from "playwright-core";
import type { Problem } from "../src/types";
import { openBrowser, runSteady, withTarget, type Target } from "./browser.ts";

interface Row {
  id: number;
  key: string;
  sure: boolean;
  problem: Problem;
  views: string[];
  shot: string;
  box: { x: number; y: number; width: number; height: number } | null;
}

const [listFile, out] = process.argv.slice(2);
const targets = JSON.parse(fs.readFileSync(listFile, "utf8")) as Target[];
fs.rmSync(path.join(out, "shots"), { recursive: true, force: true });
fs.mkdirSync(path.join(out, "shots"), { recursive: true });
for (const file of fs.readdirSync(out)) if (/^sheet-\d+\.png$/.test(file)) fs.rmSync(path.join(out, file));

const browser = await openBrowser();
const rows = new Map<string, Row>();
const times: { view: string; ms: number; nodes: number }[] = [];
const failed: string[] = [];

/** Runs in the page: brings the element into view and says where it is now. */
const bring = (selector: string) => {
  let root: Document | ShadowRoot = document;
  let el: Element | null = null;
  let dx = 0;
  let dy = 0;
  const parts = selector.split(" >>> ");
  for (const [i, part] of parts.entries()) {
    el = root.querySelector(part);
    if (!el) return null;
    if (i === 0) {
      // Not scrollIntoView: it also moves what a person cannot scroll, and the defect is gone from the picture.
      for (let up = el.parentElement; up; up = up.parentElement) {
        if (up === document.body || up === document.documentElement || !/auto|scroll/.test(getComputedStyle(up).overflowY + getComputedStyle(up).overflowX)) continue;
        const a = el.getBoundingClientRect();
        const b = up.getBoundingClientRect();
        up.scrollBy({ top: a.top + a.height / 2 - b.top - b.height / 2, left: a.left < b.left || a.right > b.right ? a.left - b.left - 20 : 0, behavior: "instant" });
      }
      const a = el.getBoundingClientRect();
      scrollBy({ top: a.top + a.height / 2 - innerHeight / 2, behavior: "instant" });
    }
    if (i < parts.length - 1) {
      if (el.shadowRoot) root = el.shadowRoot;
      else {
        const frame = el.getBoundingClientRect();
        dx += frame.left;
        dy += frame.top;
        root = (el as HTMLIFrameElement).contentDocument!;
      }
    }
  }
  const r = el!.getBoundingClientRect();
  // A phone shows a page made for a computer smaller than it is.
  const { scale, offsetLeft, offsetTop } = visualViewport!;
  return { x: (r.x + dx - offsetLeft) * scale, y: (r.y + dy - offsetTop) * scale, width: r.width * scale, height: r.height * scale };
};

async function visit(page: Page, target: Target): Promise<void> {
  for (const width of target.widths ?? [1280]) {
    const view = `${target.name} ${width}`;
    await page.setViewportSize({ width, height: target.height ?? 800 });
    await page.waitForTimeout(500);
    const report = await runSteady(page, { waitedMs: 12_000, ...target.options });
    times.push({ view, ms: report.ms, nodes: await page.evaluate(() => document.querySelectorAll("*").length) });
    const site = target.name.split("/")[0];
    for (const [sure, list] of [[true, report.problems], [false, report.review]] as const) {
      for (const problem of list) {
        const key = `${site}|${sure}|${problem.key}`;
        const known = rows.get(key);
        if (known) {
          known.views.push(view);
          continue;
        }
        const row: Row = { id: rows.size + 1, key, sure, problem, views: [view], shot: "", box: null };
        rows.set(key, row);
        // Twice: what lies above may get its real height only when it comes into view.
        let at = problem.element ? await page.evaluate(bring, problem.element.selector) : null;
        if (at) {
          await page.waitForTimeout(120);
          at = await page.evaluate(bring, problem.element!.selector);
        }
        row.box = at ?? (problem.rects[0] ? { ...problem.rects[0] } : null);
        row.shot = `${row.id}.jpg`;
        await page.screenshot({ path: path.join(out, "shots", row.shot), type: "jpeg", quality: 82, animations: "allow", caret: "initial" });
      }
    }
    await page.screenshot({ path: path.join(out, "shots", `view-${view.replace(/[^\w-]+/g, "_")}.jpg`), type: "jpeg", quality: 75 });
    await page.evaluate(() => scrollTo(0, 0));
  }
}

const queue = [...targets];
async function work(): Promise<void> {
  for (let target = queue.shift(); target; target = queue.shift()) {
    try {
      await withTarget(browser, target, (page) => visit(page, target!));
    } catch (e) {
      failed.push(`${target.name}: ${(e as Error).message.split("\n")[0]}`);
    }
  }
}
await Promise.all([work(), work()]);

// Sheets: twelve problems on a picture, each with the place marked.
const all = [...rows.values()].sort((a, b) => Number(b.sure) - Number(a.sure) || a.problem.kind.localeCompare(b.problem.kind) || a.id - b.id);
const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const W = 520;
const H = 230;
const sheet = await browser.newPage({ viewport: { width: 3 * (W + 14) + 14, height: 1200 } });
const sheets = Math.ceil(all.length / 12);
for (let s = 0; s < sheets; s++) {
  const cells = all.slice(s * 12, s * 12 + 12).map((row) => {
    const b = row.box ?? { x: 0, y: 0, width: 0, height: 0 };
    const scale = Math.min(1.4, Math.max(0.36, Math.min(W / (b.width + 160), H / (b.height + 90))));
    const left = Math.max(0, b.x + b.width / 2 - W / scale / 2);
    const top = Math.max(0, b.y + b.height / 2 - H / scale / 2);
    const image = `data:image/jpeg;base64,${fs.readFileSync(path.join(out, "shots", row.shot)).toString("base64")}`;
    return `<div class="c"><div class="p"><div style="position:absolute;transform-origin:0 0;transform:scale(${scale}) translate(${-left}px,${-top}px)"><img src="${image}"><i style="left:${b.x - 3}px;top:${b.y - 3}px;width:${b.width + 6}px;height:${b.height + 6}px;outline-width:${2 / scale}px"></i></div></div>
      <b>${row.id}</b> <u>${row.problem.kind}${row.sure ? "" : " ?"}</u> ${escape(row.problem.say.pl)}<br><small>${escape(row.views[0])}${row.views.length > 1 ? ` +${row.views.length - 1}` : ""} · ${escape(row.problem.element?.selector.slice(-90) ?? "")}${row.problem.numbers.color ? ` · ${row.problem.numbers.color} / ${row.problem.numbers.background ?? "?"}` : ""}</small></div>`;
  });
  await sheet.setContent(`<style>body{margin:14px;display:grid;grid-template-columns:repeat(3,${W}px);gap:14px;font:14px/1.3 Arial;background:#fff}.c{overflow:hidden}.p{position:relative;width:${W}px;height:${H}px;overflow:hidden;background:#888;margin-bottom:4px}i{position:absolute;outline:2px solid #f0f;outline-offset:1px}img{display:block}small{color:#555}</style>${cells.join("")}`, { waitUntil: "load" });
  await sheet.screenshot({ path: path.join(out, `sheet-${String(s + 1).padStart(2, "0")}.png`), fullPage: true });
}
await browser.close();

fs.writeFileSync(path.join(out, "rows.json"), JSON.stringify({ rows: all, times, failed }, null, 1));
const count = new Map<string, number>();
for (const row of all) count.set(`${row.problem.kind}${row.sure ? "" : " ?"}`, (count.get(`${row.problem.kind}${row.sure ? "" : " ?"}`) ?? 0) + 1);
const sorted = times.map((t) => t.ms).sort((a, b) => a - b);
console.log([...count].map(([k, n]) => `${k}: ${n}`).join("\n"));
console.log(`${times.length} views, ${all.length} problems, ${sheets} sheets; check median ${sorted[sorted.length >> 1]} ms, worst ${sorted.at(-1)} ms`);
if (failed.length) console.log(`Not opened:\n${failed.join("\n")}`);
