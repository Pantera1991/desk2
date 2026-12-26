// Writes what changed: one page for a person, and a short list for an agent. Both are in Polish, like the names of the states.
import fs from "node:fs";
import path from "node:path";

const esc = (text) => String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const SAID = { narrow: "wąskie", normal: "zwykłe", wide: "szerokie", pl: "polski", en: "angielski", dark: "ciemny", light: "jasny" };
const said = (variant) => variant.split("-").map((word) => SAID[word] ?? word).join(", ");
const share = (pair) => `${((pair.pixels / (pair.w * pair.h)) * 100).toFixed(pair.pixels * 50 > pair.w * pair.h ? 0 : 2)}%`;
const by = (states, change) => states.filter((s) => s.change === change);

/** `{ changed, repeated, fresh, gone, never }` */
const sort = ({ states }) => ({
  changed: by(states, "changed").filter((s) => !s.like), repeated: by(states, "changed").filter((s) => s.like),
  fresh: by(states, "new"), gone: by(states, "gone"), never: by(states, "never"),
});

export function text(found, one, two, dir) {
  const { changed, repeated, fresh, gone, never } = sort(found);
  const out = [
    `${one.name} (${one.code}) → ${two.name} (${two.code})`,
    `Stany: ${found.all}. Zmienione: ${changed.length + repeated.length} (różnych zmian: ${changed.length}). Nowe: ${fresh.length}. Zniknęły: ${gone.length}. Nieosiągalne po obu stronach: ${never.length}. Nowe błędy w konsoli: ${found.errors.length}.`,
  ];
  if (changed.length) out.push("", "ZMIENIONE (obrazek: przed, po, różnica)");
  for (const s of changed) {
    const same = repeated.filter((r) => r.like === s.name).length;
    out.push(`${String(s.number).padStart(3)}. ${s.name} · ${s.seen.length} z ${s.of} wariantów, ${share(s.best.pair)} obrazu${same ? ` · to samo w ${same} innych stanach` : ""}\n     ${path.join(dir, "zmiany", s.strip)}`);
  }
  if (gone.length) out.push("", "ZNIKNĘŁY ALBO KROKU NIE DA SIĘ WYKONAĆ", ...gone.map((s) => `  - ${s.name}${s.why ? `: ${s.why}` : ""}`));
  if (fresh.length) out.push("", "NOWE", ...fresh.map((s) => `  - ${s.name}`));
  if (never.length) out.push("", "NIEOSIĄGALNE PO OBU STRONACH", ...never.map((s) => `  - ${s.name}: ${s.why}`));
  if (found.errors.length) out.push("", "NOWE BŁĘDY W KONSOLI", ...found.errors.slice(0, 20).map((e) => `  - ${e.state}: ${e.text}`));
  if (found.problems.length) out.push("", "SCENY PRZERWANE", ...found.problems.map((p) => `  - ${p.scene} (${p.side}): ${p.text}`));
  return out.join("\n");
}

const STYLE = `
:root{color-scheme:dark;--bg:#101113;--card:#191a1d;--line:#2c2e33;--text:#e8e9ec;--soft:#a3a6ae;--hot:#f43f5e}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 -apple-system,system-ui,sans-serif}
main{max-width:1800px;margin:0 auto;padding:32px 24px 96px}h1{font-size:24px;margin:0 0 4px}h2{font-size:18px;margin:48px 0 12px}h3{font-size:16px;margin:0}
p{margin:4px 0;color:var(--soft)}a{color:inherit}article{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;margin:0 0 24px}
.tabs{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0}.tabs button{background:none;color:var(--soft);border:1px solid var(--line);border-radius:8px;padding:4px 10px;font:inherit;font-size:13px;cursor:pointer}
.tabs button[aria-pressed=true]{color:var(--text);border-color:var(--text)}.view{display:none;gap:12px;grid-template-columns:repeat(3,minmax(0,1fr))}.view.on{display:grid}.view.big{grid-template-columns:1fr}
figure{margin:0;min-width:0}figcaption{color:var(--soft);font-size:13px;margin-bottom:4px}.shot{position:relative;isolation:isolate;cursor:zoom-in;background:#000}.shot img{display:block;width:100%}
.diff img+img{position:absolute;inset:0;mix-blend-mode:difference}.box{position:absolute;border:2px solid var(--hot)}
.many{display:grid;grid-template-columns:repeat(auto-fill,minmax(360px,1fr));gap:16px}ul{margin:0;padding-left:20px}code{font-size:13px}`;

const picture = (hash) => `<img loading="lazy" src="img/${hash}.png" alt="">`;
const place = (n, of) => `${((n / of) * 100).toFixed(3)}%`;
function view({ variant, pair, news }, on) {
  const boxes = (news.length ? news : pair.boxes).map((b) => `<i class="box" style="left:${place(b.x, pair.w)};top:${place(b.y, pair.h)};width:${place(b.w, pair.w)};height:${place(b.h, pair.h)}"></i>`).join("");
  return `<div class="view${on ? " on" : ""}" data-v="${esc(variant)}"><figure><figcaption>Przed</figcaption><div class="shot">${picture(pair.before)}</div></figure>`
    + `<figure><figcaption>Po</figcaption><div class="shot">${picture(pair.after)}${boxes}</div></figure>`
    + `<figure><figcaption>Różnica</figcaption><div class="shot diff">${picture(pair.before)}${picture(pair.after)}</div></figure></div>`;
}

export function html(found, one, two) {
  const { changed, repeated, fresh, gone, never } = sort(found);
  const card = (s) => {
    const same = repeated.filter((r) => r.like === s.name);
    return `<article id="z${s.number}"><h3>${s.number}. ${esc(s.name)}</h3><p>Ekran: ${esc(s.screen)}. Warianty ze zmianą: ${s.seen.length} z ${s.of}.</p><div class="tabs">`
      + s.seen.map((v) => `<button aria-pressed="${v === s.best}" data-v="${esc(v.variant)}">${esc(said(v.variant))} (${share(v.pair)})</button>`).join("") + "</div>"
      + s.seen.map((v) => view(v, v === s.best)).join("")
      + (same.length ? `<details><summary>To samo widać w ${same.length} innych stanach</summary><ul>${same.map((r) => `<li>${esc(r.name)}</li>`).join("")}</ul></details>` : "") + "</article>";
  };
  const wall = (title, list) => (list.length ? `<h2>${title}: ${list.length}</h2><div class="many">${list.map((s) => `<figure><figcaption>${esc(s.name)}${s.why ? `<br>${esc(s.why)}` : ""}</figcaption><div class="shot">${picture(Object.values(s.pictures)[0])}</div></figure>`).join("")}</div>` : "");
  const lines = (title, list) => (list.length ? `<h2>${title}: ${list.length}</h2><ul>${list.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>` : "");
  return `<!doctype html><html lang="pl"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Co się zmieniło w wyglądzie</title><style>${STYLE}</style><main>
<h1>Co się zmieniło w wyglądzie</h1><p>Przed: <b>${esc(one.name)}</b> <code>${esc(one.code)}</code> ${esc(one.title)}</p><p>Po: <b>${esc(two.name)}</b> <code>${esc(two.code)}</code> ${esc(two.title)}</p>
<p>Sprawdzone stany: ${found.all}. Zmienione: ${changed.length + repeated.length}, różnych zmian: ${changed.length}. Nowe: ${fresh.length}. Zniknęły: ${gone.length}.</p>
${changed.length ? `<h2>Zmienione</h2><ul>${changed.map((s) => `<li><a href="#z${s.number}">${esc(s.name)}</a></li>`).join("")}</ul><br>${changed.map(card).join("")}` : ""}
${wall("Zniknęły albo kroku nie da się wykonać", gone)}${wall("Nowe", fresh)}
${lines("Nieosiągalne po obu stronach", never.map((s) => `${s.name}: ${s.why}`))}${lines("Nowe błędy w konsoli", found.errors.map((e) => `${e.state}: ${e.text}`))}${lines("Sceny przerwane", found.problems.map((p) => `${p.scene} (${p.side}): ${p.text}`))}
</main><script>
document.addEventListener("click",(e)=>{const b=e.target.closest(".tabs button");if(b){const a=b.closest("article");for(const x of a.querySelectorAll(".tabs button"))x.setAttribute("aria-pressed",x===b);for(const x of a.querySelectorAll(".view"))x.classList.toggle("on",x.dataset.v===b.dataset.v);return}
e.target.closest(".shot")?.closest(".view")?.classList.toggle("big")});
</script></html>`;
}

/** The page, the pictures that it shows and the list, in `dir`. */
export function write(found, one, two, images, dir) {
  const shown = new Set(found.states.flatMap((s) => (s.like ? [] : s.seen ? s.seen.flatMap(({ pair }) => [pair.before, pair.after]) : s.pictures ? [Object.values(s.pictures)[0]] : [])));
  fs.mkdirSync(path.join(dir, "img"), { recursive: true });
  for (const hash of shown) fs.copyFileSync(path.join(images, `${hash}.png`), path.join(dir, "img", `${hash}.png`));
  fs.writeFileSync(path.join(dir, "index.html"), html(found, one, two));
  const list = text(found, one, two, dir);
  fs.writeFileSync(path.join(dir, "lista.txt"), `${list}\n`);
  return list;
}
