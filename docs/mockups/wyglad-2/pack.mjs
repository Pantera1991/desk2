// node pack.mjs <folder with dzis/ and po/> <result.html>
// Puts both built versions of Desk into one page. What they share is stored once: the second one is written as pieces
// of the first ("copy from … so many characters") and what is new in it.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const [dir, out] = process.argv.slice(2);
const read = (v, f) => fs.readFileSync(path.join(dir, v, f), "utf8");

/** The letters of Polish and English are enough, in one format; formulas are not shown. */
const lean = (css) => css.replace(/@font-face\s*\{[^{}]*\}/g, (face) => {
  if (/KaTeX/.test(face)) return "";
  const range = /unicode-range:([^;}]*)/.exec(face)?.[1] ?? "";
  // The build writes U+0000-00FF as U+?? and U+0100 as U+100.
  if (range && !/U\+(\?\?|0{0,4}-0{0,2}FF|0?100-)/i.test(range)) return "";
  return face.replace(/,\s*url\(["']?data:font\/woff;[^)]*\)\s*format\(["']?woff["']?\)/g, "");
});

const N = 48;
function pieces(from, to) {
  const at = new Map();
  for (let i = 0; i + N <= from.length; i += 16) { const k = from.slice(i, i + N); if (!at.has(k)) at.set(k, i); }
  const ops = [];
  let fresh = 0;
  for (let i = 0; i < to.length;) {
    const hit = i + N <= to.length ? at.get(to.slice(i, i + N)) : undefined;
    if (hit === undefined) { i++; continue; }
    let a = hit, b = i, n = N;
    while (a > 0 && b > fresh && from[a - 1] === to[b - 1]) { a--; b--; n++; }
    while (a + n < from.length && b + n < to.length && from[a + n] === to[b + n]) n++;
    if (b > fresh) ops.push(to.slice(fresh, b));
    ops.push([a, n]);
    fresh = i = b + n;
  }
  if (fresh < to.length) ops.push(to.slice(fresh));
  return ops;
}
const join = (from, ops) => ops.map((o) => (typeof o === "string" ? o : from.slice(o[0], o[0] + o[1]))).join("");

const v = Object.fromEntries(["dzis", "po"].map((k) => [k, { js: read(k, "page.js"), css: lean(read(k, "desktop.css")) }]));
const delta = { js: pieces(v.dzis.js, v.po.js), css: pieces(v.dzis.css, v.po.css) };
if (join(v.dzis.js, delta.js) !== v.po.js || join(v.dzis.css, delta.css) !== v.po.css) throw new Error("the second version does not come back whole");
const box = zlib.gzipSync(JSON.stringify({ dzis: v.dzis, delta }), { level: 9 }).toString("base64");
const here = import.meta.dirname;
const frame = fs.readFileSync(path.join(here, "frame.js"), "utf8");
const page = fs.readFileSync(path.join(here, "page.html"), "utf8");
const scenes = fs.readFileSync(path.join(here, "scenes.js"), "utf8") + "\n" + fs.readFileSync(path.join(here, "origin.js"), "utf8");
const list = {}; new Function("window", fs.readFileSync(path.join(here, "origin.js"), "utf8"))(list);
/** How many kinds of parts come from which set, then every one of them. */
function origin() {
  const of = (set) => list.ORIGIN.filter(([s]) => s === set);
  const sets = Object.entries(list.SETS);
  const dot = (colour) => `<i class="dot" style="background:${colour}"></i>`;
  const numbers = sets.map(([id, [name, licence, colour]]) => `<tr><td>${dot(colour)}${name}</td><td>${licence}</td><td class="n">${of(id).length}</td><td>${of(id).map((o) => o[1]).join(", ")}</td></tr>`).join("");
  const rows = sets.filter(([id]) => id !== "desk").flatMap(([id, [name, , colour]]) => of(id).map((o) => `<tr><td>${o[1]}</td><td>${dot(colour)}${name}</td><td>${o[3]}</td></tr>`)).join("");
  const ours = of("desk").map((o) => `<tr><td>${o[1]}</td><td>${o[3]}</td><td>${o[4]}</td></tr>`).join("");
  return `<div class="wrap"><table><tr><th>Zestaw</th><th>Licencja</th><th>Ile elementów</th><th>Które</th></tr>${numbers}<tr><td>Razem</td><td></td><td class="n">${list.ORIGIN.length}</td><td>z zestawów: ${list.ORIGIN.length - of("desk").length}, nasze: ${of("desk").length}</td></tr></table></div>
  <h2>Gdzie który element</h2><div class="wrap"><table><tr><th>Element</th><th>Zestaw</th><th>Gdzie w Desku</th></tr>${rows}</table></div>
  <h2>Co zostaje nasze i dlaczego</h2><div class="wrap"><table><tr><th>Element</th><th>Gdzie</th><th>Co zabrałaby zamiana</th></tr>${ours}</table></div>`;
}
const docs = fs.existsSync(path.join(here, "docs.html")) ? fs.readFileSync(path.join(here, "docs.html"), "utf8") : "";
/** The table of buttons, from what buttons.mjs saw in both versions. */
function buttons(file) {
  if (!file || !fs.existsSync(file)) return "";
  const got = JSON.parse(fs.readFileSync(file, "utf8"));
  const same = { "Zatwierdź": "Zezwól", "Odmów": "Odrzuć", "Ukryj pełne żądanie": "Pokaż pełne żądanie" };
  const safe = (t) => t.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
  const seen = (b) => (!b.shown ? "widać dopiero po najechaniu" : b.word ? `„${safe(b.word)}”` : b.name === "Treść wiadomości" ? "pole" : "sama ikona");
  const row = ([place, ...rest]) => { const cells = [place === last ? "" : place, ...rest]; last = place; return line(cells); };
  const line = (cells) => `<tr>${cells.map((c, i) => `<td${i === 3 && !/^bez zmian/.test(c) ? ' class="better"' : i === 3 ? ' class="same"' : ""}>${c}</td>`).join("")}</tr>`;
  const short = (b) => { const t = b.first || b.name; return t.length <= 24 ? t : t.slice(0, t.lastIndexOf(" ", 24)); };
  let rows = "", last = "";
  for (const [place, was] of Object.entries(got.dzis)) {
    const now = got.po[place];
    if (!was.length) continue;
    if (/^(menu|okno)/.test(place)) { rows += row([place, `${safe(was.map(short).join(", "))} <span class="same">(razem: ${was.length})</span>`, "w menu", was.length === now.length ? "bez zmian, to samo menu" : "sprawdź"]); continue; }
    if (place === "gdy agent pisze") { const b = was.find((x) => x.name.startsWith("Zatrzymaj")); rows += row([place, safe(b.name), seen(b), "bez zmian, w miejscu „Wyślij”"]); continue; }
    if (place === "lista sesji") { rows += row([place, `${was.length} przycisków: projekty, gałęzie, sesje, nowy projekt, nowa sesja, zwijanie`, "w drzewie", "bez zmian; nad drzewem doszła grupa „Czeka na Ciebie”"]); continue; }
    for (const b of was) { const x = now.find((n) => n.name === (same[b.name] ?? b.name)); const a = seen(b), c = x ? seen(x) : "BRAK"; rows += row([place, safe(b.name), a, a === c ? "bez zmian" : c]); }
    for (const x of now) if (!was.some((b) => (same[b.name] ?? b.name) === x.name)) rows += row([place, safe(x.name), "w menu plusa", "nowy przycisk na wierzchu"]);
  }
  return `<div class="wrap"><table class="buttons"><tr><th>Miejsce</th><th>Przycisk</th><th>Dziś</th><th>Po zmianie</th></tr>${rows}</table></div>`;
}
const html = page.replace("<!--DOCS-->", () => docs.replace("<!--BUTTONS-->", () => buttons(process.argv[4])).replace("<!--ORIGIN-->", origin)).replace("/*SCENES*/", () => scenes.replaceAll("</", "<\\/")).replace("/*FRAME*/", () => JSON.stringify(frame).replaceAll("</", "<\\/")).replace("<!--BOX-->", () => `<script type="application/octet-stream" id="box">${box}</script>`);
fs.writeFileSync(out, html);
console.log(`css ${(v.po.css.length / 1e6).toFixed(2)} MB, js ${(v.po.js.length / 1e6).toFixed(2)} MB, box ${(box.length / 1e6).toFixed(2)} MB, page ${(html.length / 1e6).toFixed(2)} MB`);
