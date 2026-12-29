// node look.mjs <result.html> <folder for pictures> [regex of scenes] [obsidian,light] [1440x900,900x700] [pl|en]
// Opens the mockup under the rules that Desk gives an artifact, in Chrome without a window, and takes a picture of every state.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
const pw = createRequire(path.resolve(import.meta.dirname, "../../../packages/front-shots/package.json"))("playwright-core");
const [file, out, rx = ".", themes = "obsidian", sizes = "1440x900", lang = "pl"] = process.argv.slice(2);
const csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; manifest-src 'none'; form-action 'none'; base-uri 'none'; sandbox allow-scripts";
const html = fs.readFileSync(file);
const server = http.createServer((_, r) => { r.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": csp }); r.end(html); }).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const at = `http://127.0.0.1:${server.address().port}/`;
const browser = await pw.chromium.launch({ channel: "chrome", headless: true });
fs.mkdirSync(out, { recursive: true });
try {
  const list = await browser.newPage();
  await list.goto(at);
  const jobs = (await list.evaluate(() => SCENES.map((s) => s.id))).filter((id) => new RegExp(rx).test(id)).flatMap((id) => themes.split(",").flatMap((theme) => sizes.split(",").map((size) => ({ id, theme, size }))));
  await list.close();
  const worker = async () => {
    const page = await browser.newPage({ viewport: { width: 1480, height: 1300 } });
    const said = [];
    page.on("console", (m) => { if (m.type() === "error" && !/focus-without-user/.test(m.text())) said.push(m.text().slice(0, 160)); });
    page.on("pageerror", (e) => said.push("! " + String(e).slice(0, 160)));
    await page.goto(at);
    await page.waitForFunction(() => built, null, { timeout: 20000 });
    for (let job; (job = jobs.shift());) {
      const { id, theme, size } = job;
      said.length = 0;
      await page.evaluate((j) => { LOG.length = 0; Object.assign(state, j); show(); }, { scene: id, theme, size, lang });
      const ok = await page.waitForFunction(() => LOG.some((l) => l.ready), null, { timeout: 20000 }).then(() => true, () => false);
      await page.waitForTimeout(500);
      const log = await page.evaluate(() => LOG);
      const bad = [...log.flatMap((l) => [...(l.missed ?? []), ...(l.error ? [l.error] : [])]), ...new Set(said)];
      await page.locator("#stage").screenshot({ path: path.join(out, `${id}-${lang}-${theme}-${size}.png`) });
      // What sticks out of the window or is cut in the new parts.
      const cut = await page.frames().at(-1).evaluate(() => [...document.querySelectorAll("[class*=ws-] , [class*=ws-] *")].filter((el) => { const r = el.getBoundingClientRect(); return r.width && !el.matches(".switch, input") && (r.right > innerWidth + 1 || r.left < -1 || (el.children.length === 0 && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== "inline")); }).map((el) => (el.className || el.tagName) + ": " + el.textContent.slice(0, 50)).slice(0, 4)).catch(() => []);
      console.log(ok && !bad.length ? "ok " : "ŹLE", id, theme, size, bad.slice(0, 3).join(" | "), cut.length ? "ucięte: " + cut.join(" / ") : "");
    }
  };
  await Promise.all([worker(), worker(), worker()]);
} finally { await browser.close(); server.close(); }
