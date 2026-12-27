// The filters and the bigger picture of the wall. AXES comes from wall.mjs.
const $ = (id) => document.getElementById(id);
const tiles = [...document.querySelectorAll(".t")];
const wanted = AXES.map(() => "");
const plain = (text) => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l");
const said = (v) => v.split("-").map((value, i) => AXES[i][value] ?? value).join(", ");
const views = (n) => `${n} ${n === 1 ? "widok" : n % 10 > 1 && n % 10 < 5 && (n % 100 < 12 || n % 100 > 14) ? "widoki" : "widoków"}`;
let shown = tiles;
let now = null;

function filter() {
  const screen = $("screen").value;
  const words = plain($("find").value).split(/\s+/).filter(Boolean);
  shown = [];
  for (const section of document.querySelectorAll("section")) {
    let here = 0;
    for (const state of section.querySelectorAll(".s")) {
      const name = plain(state.dataset.name);
      const fits = (!screen || section.dataset.screen === screen) && words.every((w) => name.includes(w));
      let some = false;
      for (const tile of state.querySelectorAll(".t")) {
        const on = fits && tile.dataset.v.split("-").every((value, i) => !wanted[i] || wanted[i] === value);
        tile.hidden = !on;
        if (on) { shown.push(tile); here++; some = true; }
      }
      state.hidden = !some;
    }
    section.hidden = !here;
    section.querySelector("h2 span").textContent = here;
  }
  // As many columns as there are variants left, so no state has holes.
  const left = new Set(tiles.map((t) => t.dataset.v).filter((v) => v.split("-").every((value, i) => !wanted[i] || wanted[i] === value)));
  document.documentElement.style.setProperty("--n", Math.max(1, left.size));
  $("count").textContent = shown.length === tiles.length ? views(shown.length) : `${shown.length} z ${views(tiles.length)}`;
  document.querySelector(".none").hidden = shown.length > 0;
}

function open(tile) {
  now = tile;
  const state = tile.parentElement;
  const n = [...tile.classList].find((c) => /^i\d+$/.test(c));
  const screen = state.closest("section").querySelector("h2").firstChild.textContent.trim();
  $("name").textContent = state.dataset.name;
  $("which").textContent = `${screen}: ${said(tile.dataset.v)}`;
  const picture = $("picture");
  picture.className = n;
  const high = Number(tile.dataset.high ?? 0.625);
  const room = picture.parentElement;
  room.scrollTop = 0;
  // A long page is scrolled; anything else is whole on the screen.
  const sharp = "sharp" in tile.dataset;
  const width = Math.min(room.clientWidth, sharp ? 1120 : 800, high > 1 ? Infinity : room.clientHeight / high);
  picture.style.width = `${width}px`;
  picture.style.height = `${width * high}px`;
  const best = state.querySelector("[data-sharp]");
  $("hint").textContent = [
    "cut" in tile.dataset && "Ta strona jest dłuższa, tu widać jej początek.",
    !sharp && best && `To mały obraz w powiększeniu. Wyraźny jest wariant: ${said(best.dataset.v)}.`,
  ].filter(Boolean).join(" ");
  $("same").replaceChildren(...[...state.querySelectorAll(".t")].map((t) => {
    const b = document.createElement("button");
    b.type = "button";
    const i = document.createElement("i");
    i.className = [...t.classList].find((c) => /^i\d+$/.test(c));
    b.append(i, said(t.dataset.v));
    b.setAttribute("aria-current", t === tile);
    b.onclick = () => open(t);
    return b;
  }));
  const at = shown.indexOf(tile);
  $("prev").disabled = at === 0;
  $("next").disabled = at === shown.length - 1;
}

const step = (by) => {
  let at = shown.indexOf(now);
  // A variant that the filters hide stands where its state does.
  if (at < 0) at = shown.findIndex((t) => t.parentElement === now.parentElement);
  const next = shown[at + by];
  if (next) open(next);
};

$("screen").onchange = filter;
$("find").oninput = filter;
for (const group of document.querySelectorAll(".seg")) group.onclick = (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  wanted[group.dataset.axis] = b.dataset.value;
  for (const x of group.querySelectorAll("button")) x.setAttribute("aria-pressed", x === b);
  filter();
};
$("reset").onclick = () => {
  $("screen").value = $("find").value = "";
  wanted.fill("");
  for (const x of document.querySelectorAll(".seg button")) x.setAttribute("aria-pressed", !x.dataset.value);
  filter();
};
document.querySelector("main").addEventListener("click", (e) => {
  const tile = e.target.closest(".t");
  if (tile) { $("look").showModal(); open(tile); }
});
$("prev").onclick = () => step(-1);
$("next").onclick = () => step(1);
$("close").onclick = () => $("look").close();
$("look").addEventListener("click", (e) => { if (e.target === $("look")) $("look").close(); });
$("look").addEventListener("keydown", (e) => {
  if (e.key === "ArrowLeft") step(-1);
  if (e.key === "ArrowRight") step(1);
});
$("look").addEventListener("close", () => { const t = now; if (t && !t.hidden) { t.scrollIntoView({ block: "nearest" }); t.focus(); } });
