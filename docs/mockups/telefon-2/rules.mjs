// node rules.mjs <folder with po.js> : two things that a picture does not show.
// 1. A long request: "Allow" comes only after its end was in sight, and a moment later.
// 2. A list at rest: nothing runs in a loop and nothing is drawn again, also with sessions that work.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { CHECKS, PHONES, SCENES, pageOf, sceneOf } from "./html.mjs";
const pw = createRequire(path.resolve(import.meta.dirname, "../../../packages/front-shots/package.json"))("playwright-core");
const app = fs.readFileSync(path.join(process.argv[2], "po.js"), "utf8"), pages = new Map(), wrong = [];
const server = http.createServer((q, r) => { r.writeHead(200, { "content-type": "text/html; charset=utf-8" }); r.end(pages.get(q.url) ?? ""); }).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const browser = await pw.chromium.launch({ channel: "chrome", headless: true });
const open = async (id, phone) => {
  const page = await browser.newPage({ viewport: { width: PHONES[phone].w, height: PHONES[phone].h } });
  await page.addInitScript(() => { window.__told = []; addEventListener("message", (e) => { if (e.data?.phone) window.__told.push(e.data); }); });
  pages.set(`/${id}-${phone}`, pageOf(sceneOf([...SCENES, ...CHECKS].find((s) => s.id === id), phone, "obsidian", 1, { version: "po" }), app));
  await page.goto(`http://127.0.0.1:${server.address().port}/${id}-${phone}`);
  await page.waitForFunction(() => window.__told?.find((t) => t.ready), null, { timeout: 12000 });
  return page;
};
const say = (ok, text) => { console.log(ok ? "ok " : "ŹLE", text); if (!ok) wrong.push(text); };

await Promise.all([
  ...["android", "iphone-maly"].map(async (phone) => {
    const page = await open("zgoda-dluga", phone), button = (name) => page.getByRole("button", { name, exact: true });
    say(await button("Zezwól").count() === 0, `${phone}: na początku nie ma „Zezwól”`);
    let taps = 0;
    while (await button("Pokaż dalej").count() && taps < 20) { await button("Pokaż dalej").click(); taps += 1; await page.waitForTimeout(500); }
    const last = await page.evaluate(() => { const el = [...document.querySelectorAll("div")].filter((d) => d.innerText?.endsWith("rm -rf podglad/stare") && d.scrollHeight > d.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(d).overflowY)).pop(); return !!el && el.scrollTop + el.clientHeight >= el.scrollHeight - 5; });
    say(taps > 0 && last, `${phone}: po ${taps} dotknięciach widać ostatni wiersz`);
    await button("Zezwól").waitFor({ timeout: 3000 }).then(() => say(true, `${phone}: teraz jest „Zezwól”`), () => say(false, `${phone}: nie ma „Zezwól” na końcu`));
    await page.close();
  }),
  ...["start", "sesje", "skrzynka", "rozmowy"].map(async (id) => {
    const page = await open(id, "android");
    await page.waitForTimeout(1500);
    const { loops, changed } = await page.evaluate(async () => {
      let changed = 0; const watch = new MutationObserver((all) => { changed += all.length; });
      watch.observe(document.getElementById("root"), { subtree: true, childList: true, attributes: true, characterData: true });
      await new Promise((r) => setTimeout(r, 6000));
      return { changed, loops: document.getAnimations().filter((a) => a.playState === "running").length };
    });
    say(!loops && changed <= 6, `${id}: w 6 s w spoczynku animacji ${loops}, zmian na ekranie ${changed}`);
    await page.close();
  }),
]);
await browser.close(); server.close();
process.exitCode = wrong.length ? 1 : 0;
