// node buttons.mjs <result.html> <buttons.json> : lists every button of the field to write in, of the messages and of the
// consent in both versions, with what one sees on it and how it is reached. Fails when one of today is gone.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
const pw = createRequire(path.resolve(import.meta.dirname, "../../../packages/front-shots/package.json"))("playwright-core");
const [file, out] = process.argv.slice(2);
const html = fs.readFileSync(file);
const server = http.createServer((_, r) => { r.writeHead(200, { "content-type": "text/html; charset=utf-8" }); r.end(html); }).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const browser = await pw.chromium.launch({ channel: "chrome", headless: true });
const list = (area) => {
  const name = (el) => (el.getAttribute("aria-label") || el.getAttribute("title") || el.innerText || "").replace(/\s+/g, " ").trim();
  return [...document.querySelectorAll(area + " :is(button, .meta-btn, [role=switch], textarea)")].filter((el) => el.getBoundingClientRect().width > 0).map((el) => {
    const r = el.getBoundingClientRect();
    return { name: name(el), word: (el.innerText || "").replace(/\s+/g, " ").trim(), first: (el.innerText || "").trim().split("\n")[0].trim(), shown: +getComputedStyle(el).opacity > 0.05, size: [Math.round(r.width), Math.round(r.height)] };
  });
};
const OPEN = { "menu plusa": "Dodaj plik, skill albo narzędzie", "menu uprawnień": "Uprawnienia:", "menu modelu": "Model ", "okno kontekstu": "Kontekst:", "menu miejsca": "Ten Mac", "menu gałęzi": "Zmień gałąź", "menu widoku": "Widok:" };
const got = {};
await Promise.all(["dzis", "po"].map(async (v) => {
  const page = await browser.newPage({ viewport: { width: 1500, height: 1200 } });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => versions);
  const at = async (id) => {
    await page.evaluate(([scene, mode]) => { LOG.length = 0; Object.assign(state, { scene, mode }); show(true); clearTimeout(show.later); }, [id, v]);
    await page.waitForFunction(() => LOG.some((l) => l.ready), null, { timeout: 20000 });
    return (await page.$(`.view[data-v="${v}"] iframe`)).contentFrame();
  };
  const all = (got[v] = {});
  let f = await at("czat");
  all["pole pisania"] = await f.evaluate(list, ".composer");
  all["pod polem"] = await f.evaluate(list, ".comp-meta");
  all["pod Twoją wiadomością"] = await f.evaluate(list, ".user-turn .msg-actions");
  all["pod odpowiedzią"] = await f.evaluate(list, ".agent-turn .msg-actions");
  for (const [menu, start] of Object.entries(OPEN)) {
    const opened = await f.evaluate((s) => { const el = [...document.querySelectorAll(".composer-wrap button")].find((b) => [b.getAttribute("aria-label"), b.innerText.trim(), b.getAttribute("title")].some((t) => t?.trim().startsWith(s))); el?.click(); return !!el; }, start);
    await f.waitForTimeout(250);
    all[menu] = opened ? await f.evaluate(list, ".composer-wrap :is(.menu, .cx-ctx, [role=dialog], .ctx-panel, .ctx-pop)") : [];
    await f.evaluate((s) => { const el = [...document.querySelectorAll(".composer-wrap button")].find((b) => [b.getAttribute("aria-label"), b.innerText.trim(), b.getAttribute("title")].some((t) => t?.trim().startsWith(s))); el?.click(); }, start);
    await f.waitForTimeout(80);
  }
  f = await at("czat-pisze"); all["gdy agent pisze"] = await f.evaluate(list, ".composer");
  f = await at("czat-zgoda"); all["zgoda w rozmowie"] = await f.evaluate(list, ".approve-bar");
  f = await at("sesje"); all["zgoda w Sesjach"] = await f.evaluate(list, ".frame .approve-bar");
  all["pasek nad sesją"] = await f.evaluate(list, ".se-bar");
  all["lista sesji"] = await f.evaluate(list, ".se-side");
}));
await browser.close(); server.close();
const SAME = { "Zatwierdź": "Zezwól", "Odmów": "Odrzuć", "Ukryj pełne żądanie": "Pokaż pełne żądanie" };
const gone = [];
for (const [place, was] of Object.entries(got.dzis)) for (const b of was) { const n = SAME[b.name] ?? b.name; if (!got.po[place].some((x) => x.name === n)) gone.push(`${place}: ${b.name}`); }
fs.writeFileSync(out, JSON.stringify(got, null, 1));
for (const place of Object.keys(got.dzis)) console.log(place, got.dzis[place].length, "→", got.po[place].length);
console.log(gone.length ? "ZNIKŁO: " + gone.join(" | ") : "nic nie znikło");
process.exitCode = gone.length ? 1 : 0;
