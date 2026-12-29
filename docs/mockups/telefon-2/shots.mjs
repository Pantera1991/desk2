// node shots.mjs <folder with dzis.js and po.js> <folder for pictures> [regex of scenes] [dzis,po] [android,iphone] [obsidian,light] [letters]
// A last word makes one picture of all of them, `<word>.png`. LOCALE=en: the main screens in English.
// Draws the scenes one next to another, for looking at them before they go to the page. Says what did not work.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { CHECKS, PHONES, SCENES as MAIN, pageOf, sceneOf } from "./html.mjs";
const SCENES = [...MAIN, ...CHECKS];
const pw = createRequire(path.resolve(import.meta.dirname, "../../../packages/front-shots/package.json"))("playwright-core");
const [dir, out, rx = ".", versions = "dzis,po", phones = "android", looks = "obsidian", letters = "1", sheet = ""] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const app = Object.fromEntries(versions.split(",").map((v) => [v, fs.readFileSync(path.join(dir, `${v}.js`), "utf8")]));
const jobs = SCENES.filter((s) => new RegExp(rx).test(s.id)).flatMap((scene) => phones.split(",").flatMap((phone) => looks.split(",").flatMap((look) => versions.split(",").map((v) => ({ scene, phone, look, v })))));
const pages = new Map();
const server = http.createServer((q, r) => { r.writeHead(200, { "content-type": "text/html; charset=utf-8" }); r.end(pages.get(q.url) ?? ""); }).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const browser = await pw.chromium.launch({ channel: "chrome", headless: true });
const drawn = [];
const work = async () => {
  for (let job; (job = jobs.shift());) {
    const { w, h } = PHONES[job.phone];
    const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1.5 });
    await page.route((url) => url.hostname !== "127.0.0.1" && /^https?:|^wss?:/.test(url.protocol), (r) => r.abort());
    const said = [];
    page.on("console", (m) => { if (m.type() === "error") said.push(m.text().slice(0, 160)); });
    page.on("pageerror", (e) => said.push("! " + String(e.stack ?? e).slice(0, 200)));
    await page.addInitScript(() => { window.__told = []; addEventListener("message", (e) => { if (e.data?.phone) window.__told.push(e.data); }); });
    const at = `/${job.scene.id}-${job.v}-${job.phone}-${job.look}`;
    pages.set(at, pageOf(sceneOf(job.scene, job.phone, job.look, +letters, { still: true, version: job.v }), app[job.v]));
    await page.goto(`http://127.0.0.1:${server.address().port}${at}`);
    const ok = await page.waitForFunction(() => window.__told?.find((t) => t.ready || (t.error && !document.querySelector('[data-press]'))), null, { timeout: 12000 }).then((t) => t.jsonValue(), () => null);
    const name = `${job.scene.id}.${job.v}.${job.phone}.${job.look}${letters === "1" ? "" : "." + letters}.png`;
    await page.screenshot({ path: path.join(out, name) });
    const bad = [...(ok ? (ok.missed ?? ["start"]).map((m) => "brak: " + m) : ["nie doszło"]), ...said];
    if (bad.length) console.log("ŹLE", name, bad.slice(0, 3).join(" | ")); else console.log("ok ", name);
    drawn.push(name);
    await page.close();
  }
};
await Promise.all([work(), work(), work(), work(), work(), work()]);
if (sheet) {
  const order = SCENES.map((s) => s.id), wide = +(process.env.WIDE ?? 300);
  drawn.sort((a, b) => order.indexOf(a.split(".")[0]) - order.indexOf(b.split(".")[0]) || a.localeCompare(b));
  const page = await browser.newPage({ viewport: { width: Math.min(drawn.length, 6) * (wide + 10), height: 800 } });
  await page.setContent(`<body style="margin:0;background:#666;display:flex;flex-wrap:wrap;gap:10px;font:12px system-ui;color:#fff">${drawn.map((n) => `<figure style="margin:0;width:${wide}px">${n.split(".").slice(0, 4).join(" ")}<img style="width:100%;display:block" src="data:image/png;base64,${fs.readFileSync(path.join(out, n)).toString("base64")}"></figure>`).join("")}`);
  await page.screenshot({ path: path.join(out, sheet + ".png"), fullPage: true });
}
await browser.close(); server.close();
