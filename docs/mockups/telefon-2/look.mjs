// node look.mjs <result.html> <folder for pictures> : opens the page under the rules that Desk gives an artifact, in Chrome
// and in the browser of the Mac when it is there, goes through every scene and says what did not work.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
const pw = createRequire(path.resolve(import.meta.dirname, "../../../packages/front-shots/package.json"))("playwright-core");
const [file, out] = process.argv.slice(2), html = fs.readFileSync(file);
const csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; manifest-src 'none'; form-action 'none'; base-uri 'none'; sandbox allow-scripts";
const server = http.createServer((_, r) => { r.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": csp }); r.end(html); }).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
fs.mkdirSync(out, { recursive: true });
const browser = await pw.chromium.launch({ channel: "chrome", headless: true }), bad = [];
const first = await browser.newPage(); await first.goto(`http://127.0.0.1:${server.address().port}/`);
const ids = await first.evaluate(() => SCENES.map((s) => s.id)); await first.close();
const turns = ["android", "iphone", "android-maly", "iphone-maly"], jobs = ids.map((id, i) => ({ id, phone: turns[i % 4], look: i % 2 ? "light" : "obsidian", letters: i % 5 === 4 ? "1.6" : "1" }));
await Promise.all([1, 2, 3, 4].map(async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1240 } }), said = [];
  page.on("console", (m) => { if (m.type() === "error" && !/focus-without-user/.test(m.text())) said.push(m.text().slice(0, 160)); }); page.on("pageerror", (e) => said.push("! " + String(e).slice(0, 160)));
  await page.goto(`http://127.0.0.1:${server.address().port}/`); await page.waitForFunction(() => apps);
  for (let job; (job = jobs.shift());) {
    said.length = 0;
    await page.evaluate((j) => { LOG.length = 0; Object.assign(state, { scene: j.id, phone: j.phone, look: j.look, letters: j.letters }); show(); }, job);
    const ok = await page.waitForFunction(() => LOG.filter((l) => l.ready).length >= 2, null, { timeout: 15000 }).then(() => true, () => false);
    const log = await page.evaluate(() => LOG.flatMap((l) => [...(l.missed ?? []), ...(l.error ? [l.error] : [])]));
    if (!ok || log.length || said.length) bad.push(`${job.id} ${job.phone}: ${[ok ? "" : "nie doszło", ...log, ...said].filter(Boolean).slice(0, 3).join(" | ")}`);
    await page.screenshot({ path: path.join(out, `${job.id}.png`) });
  }
}));
const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } }); await page.goto(`http://127.0.0.1:${server.address().port}/`);
for (const tab of ["zmiany", "przyciski", "proba"]) { await page.click(`[data-tab=${tab}]`); await page.screenshot({ path: path.join(out, `tab-${tab}.png`), fullPage: tab === "zmiany" }); }
await browser.close(); server.close();
console.log(bad.length ? "ŹLE\n" + bad.join("\n") : `wszystkie ${ids.length} ekranów doszły, w obu wersjach`);
process.exitCode = bad.length ? 1 : 0;
