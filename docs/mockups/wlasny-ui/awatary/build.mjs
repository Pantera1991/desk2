// Składa makietę „Własny UI 4: awatary i stany agenta” w jeden samowystarczalny plik HTML.
// Użycie: node build.mjs [folder-z-Inter]   (domyślnie bierze site/assets z repo)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { SHAPES, STATES, WHO, av, botEnv, chatEnv, sessionList, stress30, todayAv } from "./avatars.mjs";

const here = import.meta.dirname;
const root = path.resolve(here, "../../../..");
const fontsDir = process.argv[2] || path.join(root, "site/assets");
const read = (f) => readFileSync(path.join(here, f), "utf8");
const uri = (f, t) => `data:${t};base64,${readFileSync(f).toString("base64")}`;

// Proceduralna, powtarzalna tekstura drobnego ziarna 64x64 PNG (własny kod, zero zależności, ~2 KB)
function makeGrainPng(size = 64) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const t = Buffer.from(type, "ascii");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([t, data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
  };
  // RGBA raw scanlines z filtrem 0 i deterministycznym generatorem PRNG
  let seed = 0x51a7c3d9;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const raw = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y++) {
    const row = y * (1 + size * 4);
    raw[row] = 0;
    for (let x = 0; x < size; x++) {
      const p = row + 1 + x * 4;
      const v = rnd();
      const bright = v > 0.5 ? 255 : 20;
      const alpha = Math.round(Math.abs(v - 0.5) * 52);
      raw[p] = bright;
      raw[p + 1] = bright;
      raw[p + 2] = bright;
      raw[p + 3] = alpha;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return `url("data:image/png;base64,${png.toString("base64")}")`;
}

// Maski kształtów + znaczki stanów jako lekkie data-URI SVG w :root
const svgUri = (inner, vb = "0 0 100 100") =>
  `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}">${inner}</svg>`)}")`;

const BADGE_ICONS = {
  work: `<path d="M20 12a8 8 0 1 1-5.5-7.6" fill="none" stroke="#000" stroke-width="3.6" stroke-linecap="round"/>`,
  bg: `<path d="M4.5 9.2a8 8 0 0 1 15 0M19.5 14.8a8 8 0 0 1-15 0" fill="none" stroke="#000" stroke-width="3.6" stroke-linecap="round"/>`,
  think: `<circle cx="5.5" cy="12" r="2.6" fill="#000"/><circle cx="12" cy="12" r="2.6" fill="#000"/><circle cx="18.5" cy="12" r="2.6" fill="#000"/>`,
  speak: `<rect x="4" y="8" width="3.4" height="8" rx="1.7" fill="#000"/><rect x="10.3" y="4" width="3.4" height="16" rx="1.7" fill="#000"/><rect x="16.6" y="7" width="3.4" height="10" rx="1.7" fill="#000"/>`,
  listen: `<circle cx="9.5" cy="12" r="3.2" fill="#000"/><path d="M15.2 8.2a5.8 5.8 0 0 1 0 7.6M18.6 5.4a9.6 9.6 0 0 1 0 13.2" fill="none" stroke="#000" stroke-width="2.6" stroke-linecap="round"/>`,
  ask: `<rect x="10.2" y="4.2" width="3.6" height="9.4" rx="1.8" fill="#000"/><circle cx="12" cy="17.8" r="2.1" fill="#000"/>`,
  done: `<path d="M5 12.6 9.8 17.4 19.2 7" fill="none" stroke="#000" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/>`,
  error: `<path d="M6.2 6.2 17.8 17.8M17.8 6.2 6.2 17.8" fill="none" stroke="#000" stroke-width="3.6" stroke-linecap="round"/>`,
  sleep: `<path d="M17.8 14.6A6.8 6.8 0 0 1 9.4 6.2a7.2 7.2 0 1 0 8.4 8.4Z" fill="#000"/>`,
};

// Skaluje współrzędne ścieżki 0..100 do 0..1 dla SVG clipPathUnits="objectBoundingBox"
function normPath(d) {
  return d.replace(/-?\d+(\.\d+)?/g, (m) => {
    const n = Number(m) / 100;
    return Number(n.toFixed(4)).toString();
  });
}

const clipDefs = `<svg width="0" height="0" style="position:absolute;pointer-events:none" aria-hidden="true"><defs>${Object.entries(SHAPES)
  .map(([k, d]) => `<clipPath id="av-cp-${k}" clipPathUnits="objectBoundingBox"><path d="${normPath(d)}"/></clipPath>`)
  .join("")}</defs></svg>`;

const assetVars = `:root {\n  --av-grain: ${makeGrainPng(64)};\n${Object.entries(BADGE_ICONS)
  .map(([k, s]) => `  --ic-${k}: ${svgUri(s, "0 0 24 24")};`)
  .join("\n")}\n}`;

// 12 motywów Deska prosto z desk-proto.css
const proto = readFileSync(path.join(root, "apps/desktop/src/styles/desk-proto.css"), "utf8");
const themes = [...proto.matchAll(/^\[data-theme="(\w+)"\] \{ --stage:.*$/gm)];
const themeNames = {
  obsidian: "Obsydian", zorza: "Noc", zachod: "Bursztyn", glebia: "Głębia",
  neon: "Łupek", tokyo: "Indygo", las: "Las", grafit: "Grafit",
  light: "Papier", mgla: "Mgła", sakura: "Piasek", kontrast: "Wysoki kontrast",
};
const role = (css, n) => css.match(new RegExp(`--${n}: ([^;]+)`))[1];

// Czcionka Inter z lokalnego repo (bez sieci)
const weights = ["400", "500", "600"].filter((w) => existsSync(path.join(fontsDir, `inter-latin-${w}-normal.woff2`)));
const face = weights.flatMap((w) => [
  ["latin", "U+0000-00FF,U+2000-206F,U+20AC,U+2212"],
  ["latin-ext", "U+0100-02BA,U+1E00-1E9F"],
].map(([s, r]) => `@font-face{font-family:Inter;font-weight:${w};src:url(${uri(path.join(fontsDir, `inter-${s}-${w}-normal.woff2`), "font/woff2")}) format("woff2");unicode-range:${r}}`)).join("\n");

// Sekcje strony
const rosterHtml = WHO.map((w, i) => `<button type="button" class="roster-btn" data-pick="${w.id}" aria-pressed="${i === 0}">${av(w.id, { size: 48, state: "work" })}<span class="roster-name">${w.name}</span><span class="roster-sub">${w.shapeName}</span></button>`).join("");

const sizesHtml = [
  [16, "16 px · pomocnik"],
  [20, "20 px · sesja"],
  [28, "28 px · karta"],
  [40, "40 px · nagłówek"],
  [88, "88 px · duży"],
].map(([sz, cap]) => `<div class="sz-col">${av("claude", { size: sz, state: "work" })}<small>${cap}</small></div>`).join("");

const todayItems = [
  ["claude", "Claude"], ["codex", "Codex"], ["antigravity", "Antigravity"], ["vibe", "Vibe"],
  ["opencode", "OpenCode"], ["bot-morning", "Bot Poranny"], ["bot-crm", "Bot CRM"], ["session", "Sesja"],
];
const todayHtml = `<div class="today-grid">${todayItems.map(([id, n]) => `<div class="today-cell">${todayAv(id, "work")}<span class="lbl">${n}</span></div>`).join("")}</div>
<p class="today-note">Dziś agenci mają sztywne loga marek w neutralnych kafelkach, a boty są zupełnie innym stylem z ciemnymi oczami. Jest tylko 5 stanów — brakuje osobnego znaku dla pracy w tle, myślenia, słuchania, gotowości i uśpienia.</p>`;

const allStatesHtml = STATES.map(([k, n]) => `<button type="button" class="st-chip" data-s="${k}" aria-pressed="${k === "work"}">${av("claude", { size: 28, state: k })}<span>${n}</span></button>`).join("");

const html = `<!doctype html>
<html lang="pl" data-theme="obsidian">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Własny UI 4: awatary i stany agenta</title>
<style>
${face}
${themes.map((m) => m[0]).join("\n")}
${assetVars}
${read("../pole-pisania/page.css")}
${read("../pole-pisania/field.css")}
${read("../kroki/steps.css")}
${read("avatars.css")}
</style>
</head>
<body>
${clipDefs}
<main>
<header>
  <h1>Własny UI 4: awatary i stany agenta</h1>
  <p class="muted">Różne miękkie kształty, mieniąca się powierzchnia jak na fish.ai i 10 czytelnych stanów — też bez koloru i bez ruchu.</p>
</header>

<div class="bar">
  <div class="seg" role="group" aria-label="Wariant">
    <button type="button" class="pbtn" data-variant="a" aria-pressed="true">1. Perła<span class="rec">polecam</span></button>
    <button type="button" class="pbtn" data-variant="b">2. Szkło</button>
    <button type="button" class="pbtn" data-variant="c">3. Kafelek</button>
  </div>
  <div class="themes">
    <button type="button" class="pbtn" data-a11y aria-pressed="false" title="Sprawdź, czy stany są czytelne w skali szarości i bez ruchu">Bez koloru i ruchu</button>
    <div class="seg" role="group" aria-label="Jasność">
      <button type="button" class="pbtn" data-mode="dark" aria-pressed="true">Ciemny</button>
      <button type="button" class="pbtn" data-mode="light">Jasny</button>
    </div>
    <div class="sw" role="group" aria-label="Motyw">
      ${themes.map((m) => `<button type="button" data-id="${m[1]}" aria-label="${themeNames[m[1]]}" title="${themeNames[m[1]]}" style="background:linear-gradient(135deg,${role(m[0], "canvas")} 50%,${role(m[0], "accent")} 50%)"></button>`).join("")}
    </div>
  </div>
</div>

<section class="stage av-stage">
  <div class="hold">
    <div class="roster" role="group" aria-label="Wybierz postać do podglądu rozmiarów">${rosterHtml}</div>
    <div class="ladder">
      <div class="ladder-meta">
        <b class="ladder-name">Claude</b>
        <span class="ladder-desc">Agent · kształt: koniczyna · koral / brzoskwinia</span>
      </div>
      <div class="ladder-sizes">${sizesHtml}</div>
    </div>
  </div>
  <div class="states" role="group" aria-label="Stan agenta">
    ${STATES.map(([s, n]) => `<button type="button" class="pbtn" data-s="${s}" aria-pressed="${s === "work"}">${n}</button>`).join("")}
  </div>
  <p class="say say0">${STATES[1][2]}</p>
</section>

<div class="two" style="margin-top:20px">
  <section class="box">
    <p class="cap0"><b>Dziś w Desku</b><br><span class="muted">Obecne ikony marek w kafelkach i matowe boty w tym samym stanie</span></p>
    ${todayHtml}
  </section>
  <section class="box">
    <p class="cap0"><b>Charakter z fish.ai — i wszystkie 10 stanów razem</b><br><span class="muted">Własny kod, bez grafik i kodu z <a href="https://fish.ai/">fish.ai</a>. Kliknij stan lub włącz „Bez koloru i ruchu” u góry.</span></p>
    <ul class="fish-list">
      <li><b>Co się mieni:</b> 3 miękkie chmury pokrewnych barw i ukośna satynowa smuga płyną pod delikatnym ziarnem papieru — tylko przez <code>transform</code> i <code>opacity</code>.</li>
      <li><b>Kształt i oczy:</b> miękkie, poduszkowe sylwetki bez ostrych rogów i dwoje jasnych białych oczu-kapsułek, które zmieniają wyraz w zależności od stanu.</li>
    </ul>
    <div class="all-states-grid" role="group" aria-label="Szybki podgląd wszystkich 10 stanów">${allStatesHtml}</div>
  </section>
</div>

<section class="perf-card" aria-label="Próba 30 awatarów naraz">
  <div class="perf-hd">
    <div>
      <b>Lekkość: 30 aktywnych awatarów naraz</b>
      <span class="muted">Różne kształty, rozmiary (16–40 px) i aktywne stany równocześnie. W spoczynku nic się nie rusza.</span>
    </div>
    <div class="perf-acts">
      <button type="button" class="perf-btn" data-bench-30>Zmierz 120 klatek</button>
      <button type="button" class="perf-btn" data-toggle-30 aria-pressed="false">Uspokój wszystkie (0 animacji)</button>
    </div>
  </div>
  <div class="perf-metrics perf-out">Kliknij „Zmierz 120 klatek”, żeby zobaczyć realny czas klatki przy 30 działających awatarach. Brak filtrów SVG, brak animacji cieni i gradientów.</div>
  <div class="st30-grid">${stress30("a")}</div>
</section>

<h2>W prawdziwym otoczeniu: 12 wierszy sesji, czat z Nicią i Zorzą oraz bot</h2>
<div class="env-grid">
  ${sessionList("a")}
  <div class="env-right">
    ${chatEnv("a")}
    ${botEnv("a")}
  </div>
</div>

<h2>Co wybierasz</h2>
<div class="notes">
  <section class="box"><b>1. Perła (polecam)</b><p class="muted">Samodzielne, miękkie kształty z delikatnym ziarnem, płynącym światłem w środku i białymi oczami-kapsułkami — najbliżej tego, co spodobało Ci się na fish.ai. Dobrze gra ze światłem Zorzy i Nici i trzyma czytelność od 16 px do 88 px.</p></section>
  <section class="box"><b>2. Szkło</b><p class="muted">Zamiast matowego ziarna — gładka, lśniąca soczewka z wyraźnym górnym refleksem i cienką obwódką światła w stanach aktywnych. Bardzo ostra na ciemnych motywach, mniej pluszowa i organiczna niż Perła.</p></section>
  <section class="box"><b>3. Kafelek</b><p class="muted">Te same miękkie stworki osadzone w neutralnym kafelku Deska, gdzie kolor stanu przejmuje ramka. Najbardziej równa kolumna na długich listach, ale przy 16–20 px sama postać robi się mniejsza.</p></section>
</div>

<p class="muted" style="padding-top:16px">W każdym wariancie: ruch wyłącznie przez <code>transform</code> i <code>opacity</code>, w spoczynku i na ukrytej karcie zero animacji, pełna obsługa <code>prefers-reduced-motion</code> oraz osobny znak i wyraz oczu dla każdego z 10 stanów.</p>
</main>
<script type="module">
${read("run.js")}
</script>
</body>
</html>`;

mkdirSync(path.join(here, "dist"), { recursive: true });
const outFile = path.join(here, "dist/awatary.html");
writeFileSync(outFile, html);
console.log(`Built ${outFile}: ${themes.length} motywów, ${weights.length} grubości Inter, ${Math.round(html.length / 1024)} KB`);
