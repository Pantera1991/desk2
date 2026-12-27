// All views of a pass on one page that needs nothing else: no network, no other files, nothing kept in the browser.
import fs from "node:fs";
import path from "node:path";
import { inBrowser } from "./browser.mjs";
import { nameOf } from "./project.mjs";

const esc = (text) => String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const read = (name) => fs.readFileSync(path.join(import.meta.dirname, "wall", name), "utf8");

/**
 * Runs in the browser: the picture `hash` once for each `{ width, quality }`, as WebP. A long page is cut below `most`
 * times its width. Gives back the bytes as text, how high it is for its width, and whether something was cut.
 */
async function smaller([hash, sizes, most]) {
  const whole = await createImageBitmap(await (await fetch(`/${hash}.png`)).blob());
  const cut = Math.min(whole.height, Math.round(whole.width * most));
  const out = [];
  for (const { width, quality } of sizes) {
    const h = Math.round((cut * width) / whole.width);
    const canvas = new OffscreenCanvas(width, h);
    const c = canvas.getContext("2d");
    c.imageSmoothingQuality = "high";
    c.drawImage(whole, 0, 0, whole.width, cut, 0, 0, width, h);
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/webp", quality })).arrayBuffer());
    let text = "";
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    out.push({ data: btoa(text), high: cut / whole.width, cut: cut < whole.height });
  }
  return out;
}

/**
 * From the sizes a person sees best to the ones that surely fit. Letters can be read only on a big picture, and there is no
 * room for that many, so the variant that the steps run in gets one and the others show the arrangement.
 */
const SIZES = Array.from({ length: 9 }, (_, i) => 380 - i * 20).map((width) => ({ usual: { width, quality: 0.15 }, home: { width: Math.round(width * 2.2), quality: 0.22 } }));
/** Any window is higher for its width than this only when the page is longer than the window. */
const WINDOW = 0.8;
const LONGEST = 4;
/** A tile is this high for its width. */
const TILE = 0.625;

/**
 * `seen`: what `shoot` gave. The words come from `project.wall` and `project.screens`, and the variant that the steps run in
 * gets the bigger pictures. `made` says which version it is, `root` is where the font files are looked for.
 * Gives back the page, at most `limit` bytes long.
 */
export async function wall(seen, images, project, { made = "", root = ".", limit = 5_000_000, pages = 4 } = {}) {
  const about = project.wall;
  const order = Object.keys(project.screens);
  const rank = (id) => (order.includes(id) ? order.indexOf(id) : order.length);
  const groups = about.groups ?? [];
  const states = Object.entries(seen.states).filter(([, s]) => !s.failed)
    .map(([name, s]) => ({ name, ...s }))
    .sort((a, b) => rank(a.screen) - rank(b.screen) || groups.indexOf(a.group) - groups.indexOf(b.group));
  if (!states.length) throw new Error("there is no state to show");
  const variants = Object.keys(states[0].pictures).sort((a, b) => (b === project.home) - (a === project.home));
  const hashes = [...new Set(states.flatMap((s) => variants.map((v) => s.pictures[v]).filter(Boolean)))];
  const home = new Set(states.map((s) => s.pictures[project.home]).filter(Boolean));
  const sizeOf = (hash, size) => size[home.has(hash) ? "home" : "usual"];
  const highest = (hash) => (home.has(hash) ? LONGEST : WINDOW);
  const number = new Map(hashes.map((hash, i) => [hash, i]));
  const screens = [...new Set(states.map((s) => s.screen))].map((id) => ({ id, name: project.screens[id] ?? id, states: states.filter((s) => s.screen === id) }));
  const views = states.reduce((n, s) => n + Object.keys(s.pictures).length, 0);
  const small = new Map();
  const shape = (p) => `${Math.abs(p.high - TILE) > 0.01 ? ` data-high="${p.high.toFixed(3)}"` : ""}${p.cut ? " data-cut" : ""}`;
  const tiles = (s) => variants.filter((v) => s.pictures[v]).map((v) => `<button class="t i${number.get(s.pictures[v])}" data-v="${v}"${v === project.home ? " data-sharp" : ""}${shape(small.get(s.pictures[v]))} aria-label="${esc(`${s.name}, ${nameOf(v, project)}`)}"></button>`).join("");
  const seconds = seen.seconds < 100 ? seen.seconds.toFixed(1).replace(".", ",") : String(Math.round(seen.seconds));
  const facts = [
    [views, "widoków"], [`${seconds} s`, "trwał cały przebieg"], [(views / seen.seconds).toFixed(views / seen.seconds < 10 ? 1 : 0).replace(".", ","), "widoków na sekundę"],
    [states.length, "stanów"], [new Set(states.filter((s) => s.kind === "path").map((s) => s.scene)).size, "ścieżek"], [screens.length, "ekranów"],
  ];
  const choice = (axis, i) => `<fieldset class="seg" data-axis="${i}"><legend>${esc(axis.name)}</legend><div>${[["", "Wszystkie"], ...Object.entries(axis.values)].map(([value, label]) => `<button type="button" data-value="${value}" aria-pressed="${value === ""}">${esc(label.name ?? label)}</button>`).join("")}</div></fieldset>`;
  const face = (f) => `@font-face{font-family:"${f.family}";font-weight:${f.weight};src:url(data:font/woff2;base64,${fs.readFileSync(path.join(root, f.file), "base64")}) format("woff2");unicode-range:${f.range}}`;

  const build = () => `<!doctype html>
<html lang="pl" style="--n:${variants.length}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(about.title)}</title>
<style>${(about.fonts ?? []).map(face).join("")}${read("wall.css")}
${[...small].map(([hash, p]) => `.i${number.get(hash)}{background-image:url(data:image/webp;base64,${p.data})}`).join("\n")}</style></head>
<body>
<header><h1>${esc(about.title)}</h1><p>${esc(about.note)}</p>
<dl>${facts.map(([value, label]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join("")}</dl></header>
<div class="bar" role="group" aria-label="Filtry">
<label class="field"><span>Ekran</span><select id="screen"><option value="">Wszystkie (${screens.length})</option>${screens.map((s) => `<option value="${esc(s.id)}">${esc(s.name)} (${s.states.length})</option>`).join("")}</select></label>
${project.axes.map(choice).join("")}
<label class="field find"><span>Szukaj</span><input id="find" type="search" placeholder="${esc(about.example)}" autocomplete="off"></label>
<output id="count" aria-live="polite">${views} widoków</output></div>
<main>${screens.map((s) => `<section data-screen="${esc(s.id)}"><h2>${esc(s.name)} <span>${s.states.reduce((n, x) => n + Object.keys(x.pictures).length, 0)}</span></h2><div class="wall">${s.states.map((x) => `<div class="s" data-name="${esc(x.name)}"><p title="${esc(x.name)}">${esc(x.name)}</p>${tiles(x)}</div>`).join("")}</div></section>`).join("\n")}
<p class="none" hidden>Nic nie pasuje do tych filtrów. <button type="button" id="reset">Pokaż wszystkie widoki</button></p></main>
<footer>${esc(made)}</footer>
<dialog id="look" aria-labelledby="name"><div class="top"><div><h3 id="name"></h3><p id="which"></p></div><button type="button" class="b" id="prev">Poprzedni</button><button type="button" class="b" id="next">Następny</button><button type="button" class="b" id="close">Zamknij</button></div>
<div class="stage"><div id="picture"></div></div><div class="same" id="same"></div><p id="hint"></p></dialog>
<script>const AXES=${JSON.stringify(project.axes.map((a) => Object.fromEntries(Object.entries(a.values).map(([value, { name }]) => [value, name])))).replace(/</g, "\\u003c")};${read("wall.js")}</script>
</body></html>`;
  // How big the pictures can be is guessed from a few of them, so that all are made only once.
  const sample = hashes.filter((_, i) => i % Math.ceil(hashes.length / 100) === 0);
  const guess = SIZES.map(() => 0);
  await inBrowser(images, sample, async (page, hash) => {
    const made = await page.evaluate(smaller, [hash, SIZES.map((size) => sizeOf(hash, size)), highest(hash)]);
    made.forEach((p, i) => { guess[i] += p.data.length; });
  }, pages);
  for (const hash of hashes) small.set(hash, { data: "", high: WINDOW, cut: true });
  const room = limit - Buffer.byteLength(build());
  const first = guess.findIndex((bytes) => (bytes / sample.length) * hashes.length < room * 0.98);
  for (let i = first < 0 ? SIZES.length - 1 : first; i < SIZES.length; i++) {
    await inBrowser(images, hashes, async (page, hash) => { small.set(hash, (await page.evaluate(smaller, [hash, [sizeOf(hash, SIZES[i])], highest(hash)]))[0]); }, pages);
    const page = build();
    if (Buffer.byteLength(page) <= limit) return { page, views, states: states.length, width: SIZES[i].usual.width };
  }
  throw new Error(`the wall does not fit in ${limit} bytes`);
}
