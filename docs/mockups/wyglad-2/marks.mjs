// node marks.mjs <result.html> <folder> <scenes> [theme] : pictures with "Pokaż, skąd element" on; says which parts of the list no scene shows.
import fs from "node:fs"; import http from "node:http"; import path from "node:path"; import { createRequire } from "node:module";
const pw = createRequire(path.resolve(import.meta.dirname, "../../../packages/front-shots/package.json"))("playwright-core");
const [file, out, rx = ".", theme = "obsidian"] = process.argv.slice(2);
const html = fs.readFileSync(file);
const server = http.createServer((_, r) => { r.writeHead(200, { "content-type": "text/html; charset=utf-8" }); r.end(html); }).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const browser = await pw.webkit.launch();
const seen = new Set(); let all = [];
const probe = await browser.newPage(); await probe.goto(`http://127.0.0.1:${server.address().port}/`);
const ids = await probe.evaluate(() => SCENES.map((s) => s.id)); all = await probe.evaluate(() => ORIGIN.map((o) => [o[0], o[1], o[2]])); await probe.close();
const jobs = [...ids];
await Promise.all([1, 2, 3].map(async () => {
  const page = await browser.newPage({ viewport: { width: 1500, height: 1160 } });
  await page.goto(`http://127.0.0.1:${server.address().port}/`); await page.waitForFunction(() => versions);
  for (let id; (id = jobs.shift());) {
    await page.evaluate(([id, theme]) => { LOG.length = 0; Object.assign(state, { scene: id, mode: "po", origin: true, theme }); show(true); clearTimeout(show.later); }, [id, theme]);
    await page.waitForFunction(() => LOG.some((l) => l.ready), null, { timeout: 20000 }); await page.waitForTimeout(650);
    const f = await (await page.$('.view[data-v="po"] iframe')).contentFrame();
    for (const i of await f.evaluate((all) => all.flatMap(([, , sel], i) => ([...document.querySelectorAll(sel)].some((el) => el.getBoundingClientRect().width > 0) ? [i] : [])), all)) seen.add(i);
    if (new RegExp(rx).test(id)) await page.locator("#stage").screenshot({ path: path.join(out, `marks-${id}-${theme}.png`) });
  }
}));
await browser.close(); server.close();
const missing = all.filter((_, i) => !seen.has(i)).map(([s, n]) => `${s}: ${n}`);
console.log(`widać na ekranach: ${seen.size} z ${all.length}`, missing.length ? "| nie widać: " + missing.join(", ") : "");
