// node check.mjs <folder with dzis.js and po.js> <result.json> : opens every scene and every sheet of both versions and
// compares what can be pressed. Fails when a button of today is gone. In the new version it also measures the room of a
// finger, the contrast of every text (both looks) and what sticks out of the screen.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { PHONES, SCENES, CHECKS, pageOf, sceneOf } from "./html.mjs";
const pw = createRequire(path.resolve(import.meta.dirname, "../../../packages/front-shots/package.json"))("playwright-core");
const [dir, out, half = ""] = process.argv.slice(2); // half: 1 or 2, to run two halves at once
const app = Object.fromEntries(["dzis", "po"].map((v) => [v, fs.readFileSync(path.join(dir, `${v}.js`), "utf8")]));
const pages = new Map();
const server = http.createServer((q, r) => { r.writeHead(200, { "content-type": "text/html; charset=utf-8" }); r.end(pages.get(q.url) ?? ""); }).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const browser = await pw.chromium.launch({ channel: "chrome", headless: true });
/** Runs in the page. */
const look = () => {
  const tidy = (t) => t.replace(/\s+/g, " ").trim();
  const nums = (c) => { const m = c.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 0]; return [m[0], m[1], m[2], m[3] ?? 1]; };
  const over = (a, b) => [0, 1, 2].map((i) => a[i] * a[3] + b[i] * (1 - a[3])).concat(1);
  const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const lays = [...document.querySelectorAll('[aria-modal=true]')]; const top = lays[lays.length - 1] ?? document.body;
  const chain = (el) => { const all = []; for (let e = el; e; e = e.parentElement) all.push(e); return all; };
  const faded = (el) => chain(el).some((e) => +getComputedStyle(e).opacity < 0.9);
  const press = [...top.querySelectorAll('[data-press], input, textarea')].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).map((el) => {
    const r = el.getBoundingClientRect(), [t, ri, b, l] = (el.dataset.slop ?? "0 0 0 0").split(" ").map(Number);
    const passive = el.getAttribute("role") === null && !el.onclick && el.getAttribute("aria-disabled") === "true" && !el.getAttribute("role");
    return { name: tidy(el.getAttribute("aria-label") || el.innerText || el.placeholder || ""), role: el.getAttribute("role") ?? el.tagName.toLowerCase(), w: Math.round(r.width + l + ri), h: Math.round(r.height + t + b), out: r.right > innerWidth + 1 && r.left < innerWidth - 1 && !chain(el).some((e) => e !== el && e.scrollWidth > e.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(e).overflowX)), passive };
  }).filter((x) => x.name && !x.passive);
  const weak = [];
  const walk = document.createTreeWalker(top, NodeFilter.SHOW_TEXT);
  for (let n; (n = walk.nextNode());) {
    const el = n.parentElement; if (!n.data.trim() || el.closest("#keys, svg, script, style") || faded(el) || !el.getBoundingClientRect().width) continue;
    let back = [0, 0, 0, 0]; const stack = [];
    for (const e of chain(el)) { const c = nums(getComputedStyle(e).backgroundColor); if (c[3]) { stack.push(c); if (c[3] === 1) break; } }
    back = stack.reverse().reduce((b, c) => over(c, b), [0, 0, 0, 1]);
    const fore = over(nums(getComputedStyle(el).color), back), [x, y] = [lum(fore), lum(back)].sort((a, b) => b - a), ratio = (x + 0.05) / (y + 0.05);
    if (ratio < 4.5) weak.push(`${tidy(n.data).slice(0, 40)} ${ratio.toFixed(2)}`);
  }
  return { press, weak: [...new Set(weak)] };
};
const all = [...SCENES, ...CHECKS].filter((_, i) => !half || i % 2 === half - 1);
const jobs = all.flatMap((scene) => [["dzis", "android", "obsidian"], ["po", "android", "obsidian"], ["dzis", "iphone-maly", "light"], ["po", "iphone-maly", "light"]].map(([v, phone, theme]) => ({ scene, v, phone, theme })));
const got = {}, missed = [];
const work = async () => {
  const page = await browser.newPage();
  await page.route((url) => url.hostname !== "127.0.0.1" && /^https?:|^wss?:/.test(url.protocol), (r) => r.abort());
  await page.addInitScript(() => { window.__told = []; addEventListener("message", (e) => { if (e.data?.phone) window.__told.push(e.data); }); });
  for (let job; (job = jobs.shift());) {
    const { scene, v, phone, theme } = job, at = `/${scene.id}-${v}-${phone}`;
    await page.setViewportSize({ width: PHONES[phone].w, height: PHONES[phone].h });
    pages.set(at, pageOf(sceneOf(scene, phone, theme, 1, { still: true, version: v }), app[v]));
    await page.goto(`http://127.0.0.1:${server.address().port}${at}`);
    const told = await page.waitForFunction(() => window.__told?.find((t) => t.ready), null, { timeout: 12000 }).then((t) => t.jsonValue(), () => ({ missed: ["nie doszło"] }));
    if (told.missed.length) missed.push(`${scene.id} ${v} ${phone}: ${told.missed.join(", ")}`);
    ((got[scene.id] ??= { name: scene.name })[phone] ??= {})[v] = await page.evaluate(look);
    pages.delete(at);
  }
  await page.close();
};
await Promise.all(Array.from({ length: half ? 4 : 6 }, work));
await browser.close(); server.close();
// The same action under another word, or with its state in the name.
// The row of a project on the first screen is about one of its sessions: which one, may differ.
const plain = (n) => n.replace(/^(kwiaciarnia|pogoda|przepisy), .*, (czeka|pracuje|gotowe)$/, "$1").replace(/\d+ (min|s|h)\b/g, "").replace(/[\d:]+/g, "#").replace(/Zawsze zezwalaj\. /, "Zawsze. ").replace(/\s+/g, " ").trim();
const swapped = [], gone = [], fresh = [], small = [], weak = [], out2 = []; let count = 0;
for (const [id, one] of Object.entries(got)) for (const phone of ["android", "iphone-maly"]) {
  const { dzis, po } = one[phone], left = po.press.map((b) => plain(b.name));
  // What is not seen whole cannot be allowed: its button first shows the rest. Only in the scenes of a conversation, whose card has it.
  const more = left.find((n) => /^Pokaż (dalej|całość)$/.test(n));
  const other = (n) => (more && /^(czat|zgoda)/.test(id) && /^(Zezwól|Zawsze\. |Odpowiedz)/.test(n) ? more : n);
  for (const b of dzis.press) { count++; const n = other(plain(b.name)), i = left.indexOf(n); if (more && n === more) { swapped.push(`${one.name} (${phone}): ${b.name}`); if (i >= 0) left.splice(i, 1); continue; } if (i < 0) gone.push(`${one.name} (${phone}): ${b.name}`); else left.splice(i, 1); }
  for (const n of left) fresh.push(`${one.name} (${phone}): ${n}`);
  const need = phone === "android" ? 48 : 44;
  for (const v of ["dzis", "po"]) for (const b of one[phone][v].press) if ((b.w < need || b.h < need) && !/^(text|header)$/.test(b.role)) small.push(`${v} | ${one.name} (${phone}): ${b.name.slice(0, 50)} ${b.w}x${b.h}`);
  for (const v of ["dzis", "po"]) weak.push(...one[phone][v].weak.map((t) => `${v} | ${one.name} (${phone}): ${t}`));
  out2.push(...po.press.filter((b) => b.out).map((b) => `${one.name} (${phone}): ${b.name}`));
}
const of = (list, v) => [...new Set(list.filter((x) => x.startsWith(v + " |")).map((x) => x.slice(v.length + 3)))];
fs.writeFileSync(out, JSON.stringify({ count, swapped, gone, fresh, small: { dzis: of(small, "dzis"), po: of(small, "po") }, weak: { dzis: of(weak, "dzis"), po: of(weak, "po") }, out: out2, missed, got }, null, 1));
const say = (name, list, n = 14) => console.log(`${name}: ${list.length}${list.length ? "\n  " + list.slice(0, n).join("\n  ") : ""}`);
console.log(`ekranów i arkuszy: ${all.length}, przycisków dziś: ${count}`);
say("ZNIKŁO", gone, 40); say("najpierw Pokaż dalej", swapped); say("doszło", [...new Set(fresh)], 30); say("za małe pole dziś", of(small, "dzis"), 4); say("za małe pole po", of(small, "po"), 40); say("słaby kontrast dziś", of(weak, "dzis"), 4); say("słaby kontrast po", of(weak, "po"), 30); say("wystaje po", out2); say("nie doszło", missed, 30);
process.exitCode = gone.length || missed.length ? 1 : 0;
