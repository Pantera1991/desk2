// node look.mjs <result.html> <folder for pictures> [webkit|chrome] [regex of scenes] [dzis,po,oba] [obsidian,light] [1440x900,900x700]
// Opens the mockup under the rules that Desk gives an artifact and takes a picture of every scene; says what did not work.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
const need = createRequire(path.resolve(import.meta.dirname, "../../../packages/front-shots/package.json"));
const pw = need("playwright-core");
const [file, out, which = "chrome", rx = ".", modes = "po", themes = "obsidian", sizes = "1440x900"] = process.argv.slice(2);
const csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; manifest-src 'none'; form-action 'none'; base-uri 'none'; sandbox allow-scripts";
const html = fs.readFileSync(file);
const server = http.createServer((_, r) => { r.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": csp }); r.end(html); }).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const browser = which === "webkit" ? await pw.webkit.launch() : await pw.chromium.launch({ channel: "chrome", headless: true });
fs.mkdirSync(out, { recursive: true });
const jobs = [];
const t0 = Date.now();
try {
  const first = await browser.newPage({ viewport: { width: 1500, height: 1160 } });
  await first.goto(`http://127.0.0.1:${server.address().port}/`);
  const ids = (await first.evaluate(() => SCENES.map((s) => s.id))).filter((id) => new RegExp(rx).test(id));
  await first.close();
  for (const id of ids) for (const mode of modes.split(",")) for (const theme of themes.split(",")) for (const size of sizes.split(",")) jobs.push({ id, mode, theme, size });
  const worker = async () => {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1160 } });
    const said = [];
    page.on("console", (m) => { if (m.type() === "error" && !/focus-without-user/.test(m.text())) said.push(m.text().slice(0, 200)); });
    page.on("pageerror", (e) => said.push("! " + String(e).slice(0, 200)));
    for (let job; (job = jobs.shift());) {
      said.length = 0;
      await page.goto(`http://127.0.0.1:${server.address().port}/`);
      await page.waitForFunction(() => versions, null, { timeout: 20000 });
      await page.evaluate((j) => { LOG.length = 0; Object.assign(state, { scene: j.id, mode: j.mode, theme: j.theme, size: j.size }); show(true); clearTimeout(show.later); }, job);
      const n = job.mode === "oba" ? 2 : 1;
      const ok = await page.waitForFunction((k) => LOG.filter((l) => l.ready).length >= k, n, { timeout: 20000 }).then(() => true, () => false);
      await page.waitForTimeout(250);
      const log = await page.evaluate(() => LOG);
      const name = `${job.id}-${job.mode}-${job.theme}-${job.size}-${which}.png`;
      await page.locator("#stage").screenshot({ path: path.join(out, name) });
      const bad = [...log.flatMap((l) => [...(l.missed ?? []), ...(l.error ? [l.error] : [])]), ...new Set(said)];
      console.log(ok && !bad.length ? "ok  " : "ŹLE ", name, bad.slice(0, 4).join(" | "));
    }
    await page.close();
  };
  await Promise.all([worker(), worker(), worker()]);
} finally { await browser.close(); server.close(); }
console.log(((Date.now() - t0) / 1000).toFixed(1) + " s");
