// node pack.mjs <folder with dzis.js, po.js, p1.json, p2.json> <result.html>
// Puts both versions of the app into one page. The second one is written as pieces of the first and what is new in it.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { BASE, FONTS, HAND } from "./html.mjs";
const [dir, out] = process.argv.slice(2);
const here = import.meta.dirname, read = (f) => fs.readFileSync(path.join(here, f), "utf8");
const N = 48;
function pieces(from, to) {
  const at = new Map();
  for (let i = 0; i + N <= from.length; i += 16) { const k = from.slice(i, i + N); if (!at.has(k)) at.set(k, i); }
  const ops = []; let fresh = 0;
  for (let i = 0; i < to.length;) {
    const hit = i + N <= to.length ? at.get(to.slice(i, i + N)) : undefined;
    if (hit === undefined) { i++; continue; }
    let a = hit, b = i, n = N;
    while (a > 0 && b > fresh && from[a - 1] === to[b - 1]) { a--; b--; n++; }
    while (a + n < from.length && b + n < to.length && from[a + n] === to[b + n]) n++;
    if (b > fresh) ops.push(to.slice(fresh, b));
    ops.push([a, n]); fresh = i = b + n;
  }
  if (fresh < to.length) ops.push(to.slice(fresh));
  return ops;
}
const [dzis, po] = ["dzis", "po"].map((v) => fs.readFileSync(path.join(dir, `${v}.js`), "utf8")), delta = pieces(dzis, po);
if (delta.map((o) => (typeof o === "string" ? o : dzis.slice(o[0], o[0] + o[1]))).join("") !== po) throw new Error("the second version does not come back whole");
const box = zlib.gzipSync(JSON.stringify({ dzis, delta, fonts: FONTS }), { level: 9 }).toString("base64");

const halves = ["p1.json", "p2.json"].map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
const sum = (pick) => halves.reduce((n, h) => n + pick(h), 0), got = Object.assign({}, ...halves.map((h) => h.got));
if (sum((h) => h.gone.length + h.missed.length)) throw new Error("a button is gone: see p1.json and p2.json");
const w = {}; new Function("window", read("scenes.js") + read("notes.js"))(w);
const safe = (t) => t.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
const rows = [...w.SCENES, ...w.CHECKS].map(({ id }) => {
  const one = got[id], [a, b] = [one.android.dzis.press.length, one.android.po.press.length];
  const names = [...new Set(one.android.dzis.press.map((x) => x.name.length > 42 ? x.name.slice(0, x.name.lastIndexOf(" ", 42)) + "…" : x.name))];
  return `<tr><td>${safe(one.name)}</td><td class="n">${a}</td><td class="n">${b}</td><td>${b > a ? `<span class="better">doszło: ${b - a}</span>` : '<span class="same">bez zmian</span>'}</td><td class="same">${safe(names.slice(0, 14).join(", "))}${names.length > 14 ? ` i ${names.length - 14} więcej` : ""}</td></tr>`;
}).join("");
const buttons = `<div class="big"><div><b>${sum((h) => h.count)}</b><span>przycisków, pól i przełączników dziś</span></div><div><b class="better">0</b><span>zniknęło</span></div><div><b>${Object.keys(got).length}</b><span>ekranów i arkuszy, na dwóch telefonach</span></div></div>
<h2>Co ma inną nazwę albo miejsce</h2><div class="wrap"><table><tr><th>Dziś</th><th>Po zmianie</th></tr><tr><td>„Zawsze zezwalaj” pod przyciskami</td><td>„Zawsze” w rzędzie z „Zezwól” i „Odrzuć”</td></tr><tr><td>„Odrzuć” po lewej, „Zezwól” po prawej</td><td>„Zezwól” pierwsze, jak na komputerze</td></tr><tr><td>„Zezwól” i „Odpowiedz” przy otwartej klawiaturze, gdy nie widać całej prośby</td><td>„Pokaż całość”: zamyka klawiaturę, potem są te same przyciski</td></tr><tr><td>Strzałka w kółku pod raportem bota</td><td>ta sama strzałka ze słowem „Uruchom ponownie”</td></tr><tr><td>„Kończę na dziś” pod powitaniem</td><td>w dzień na końcu Startu, od 17:00 pod powitaniem</td></tr><tr><td>„Makiety” na Starcie nad projektami</td><td>pod projektami</td></tr></table></div>
<h2>Ekran po ekranie (Android)</h2><div class="wrap"><table><tr><th>Gdzie</th><th>Dziś</th><th>Po</th><th>Wynik</th><th>Co tam jest dziś</th></tr>${rows}</table></div>`;
let docs = read("docs.html").replace("<!--BUTTONS-->", () => buttons);
for (const [k, pick] of [["SMALL-DZIS", (h) => h.small.dzis.length], ["SMALL-PO", (h) => h.small.po.length], ["WEAK-DZIS", (h) => h.weak.dzis.length], ["WEAK-PO", (h) => h.weak.po.length]]) docs = docs.replace(`<!--${k}-->`, sum(pick));
const js = (v) => JSON.stringify(v).replaceAll("</", "<\\/");
const html = read("page.html").replace("<!--DOCS-->", () => docs).replace("/*SCENES*/", () => read("scenes.js") + read("notes.js")).replace("/*HAND*/", () => js(HAND)).replace("/*BASE*/", () => js(BASE)).replace("<!--BOX-->", () => `<script type="application/octet-stream" id="box">${box}</script>`);
fs.writeFileSync(out, html);
console.log(`strona ${(html.length / 1e6).toFixed(2)} MB, przycisków ${sum((h) => h.count)}`);
