// node try.mjs <result.html> <result of PLAIN=1>
// Clicks through the mockup, and checks that Sessions with one computer are the same page as in Desk of today.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const pw = createRequire(path.resolve(import.meta.dirname, "../../../packages/front-shots/package.json"))("playwright-core");
const browser = await pw.chromium.launch({ channel: "chrome", headless: true });
let bad = 0;
const say = (ok, what) => { if (!ok) bad++; console.log(ok ? "ok " : "ŹLE", what); };
const open = async (file, scene) => {
  const page = await browser.newPage({ viewport: { width: 1480, height: 1300 } });
  await page.setContent(fs.readFileSync(file, "utf8"));
  await page.waitForFunction(() => built);
  await page.evaluate((id) => { LOG.length = 0; state.scene = id; show(); }, scene);
  await ready(page, scene);
  return page;
};
const ready = async (page, scene) => { await page.waitForFunction((id) => state.scene === id && LOG.some((l) => l.ready && l.look === id), scene, { timeout: 15000 }).catch(() => say(false, `nie otworzył się stan ${scene}`)); await page.waitForTimeout(300); return page.frames().at(-1); };
const walk = async (from, steps) => {
  const page = await open(process.argv[2], from);
  let frame = page.frames().at(-1), place = from;
  for (const [name, to] of steps) {
    try {
      if (to) await page.evaluate(() => { LOG.length = 0; });
      await frame.locator(name.startsWith("css:") ? name.slice(4) : `button:visible:text-is("${name}"), [role=menuitemradio]:has(span:text-is("${name}"))`).last().click({ timeout: 4000 });
      if (to) { frame = await ready(page, to); place = to; }
      say(true, `${place}: ${name}`);
    } catch (e) { say(false, `${place}: ${name} ${String(e).slice(0, 120)}`); break; }
  }
  await page.close();
};
const dom = async (file) => {
  const page = await open(file, "jeden");
  const html = await page.frames().at(-1).evaluate(() => document.querySelector(".app2").innerHTML);
  await page.close();
  // Numbers of React, and the seconds of the running clock.
  return html.replace(/(_r_\w+_|«\w+»|:r\w+:)/g, "#").replace(/\d+ (s|min)\b/g, "N $1").replace(/style="[^"]*"/g, "");
};
await Promise.all([
  walk("mac", [["css:.pk-head .se-host"], ["PC w domu", "praca"], ["Wróć na tego Maca", "mac"], ["css:.pk-head .icon-btn"]]),
  walk("jeden-zdalnie", [["Pokaż kod"], ["Połącz komputer"], ["Makieta: wklej kod"], ["Połącz"], ["Makieta: pokaż ekran PC", "parowanie-pc"], ["Zezwól", "pc"], ["Dostęp", "cofniecie"], ["Odłącz"], ["Tak, odłącz", "pc-sam"]]),
  walk("rozlaczenie", [["Połącz teraz", "powrot"]]),
  walk("brak-ekranu", [["Wróć do Sesji", "praca"], ["css:.pk-head .se-host"], ["css:.pk-head [role=menuitem]", "komputery"]]),
  Promise.all([dom(process.argv[2]), dom(process.argv[3])]).then(([a, b]) => {
    let i = 0; while (i < a.length && a[i] === b[i]) i++;
    say(a === b, a === b ? `Sesje z jednym komputerem: ta sama strona (${a.length} znaków)` : `różnica: „${a.slice(i - 60, i + 120)}” / „${b.slice(i - 60, i + 120)}”`);
  }),
]);
await browser.close();
process.exit(bad ? 1 : 0);
