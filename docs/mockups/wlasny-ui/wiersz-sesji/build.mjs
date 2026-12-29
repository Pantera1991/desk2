// Składa makietę „Własny UI 6: wiersz sesji i karty” w jeden samowystarczalny plik HTML.
// Użycie: node build.mjs [folder-z-Inter]   (domyślnie site/assets z repo)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { GRADS, shapes } from "../awatary/avatars.mjs";
import { STATES, fullEnv, stageFor, todayCompact } from "./rows.mjs";

const here = import.meta.dirname;
const root = path.resolve(here, "../../../..");
const fontsDir = process.argv[2] || path.join(root, "site/assets");
const read = (f) => readFileSync(path.join(here, f), "utf8");
const uri = (f, t) => `data:${t};base64,${readFileSync(f).toString("base64")}`;

// 12 motywów Deska prosto z desk-proto.css
const proto = readFileSync(path.join(root, "apps/desktop/src/styles/desk-proto.css"), "utf8");
const themes = [...proto.matchAll(/^\[data-theme="(\w+)"\] \{ --stage:.*$/gm)];
const themeNames = {
  obsidian: "Obsydian", zorza: "Noc", zachod: "Bursztyn", glebia: "Głębia",
  neon: "Łupek", tokyo: "Indygo", las: "Las", grafit: "Grafit",
  light: "Papier", mgla: "Mgła", sakura: "Piasek", kontrast: "Wysoki kontrast",
};
const role = (css, n) => css.match(new RegExp(`--${n}: ([^;]+)`))[1];

// Czcionka Inter z repo (bez sieci)
const weights = ["400", "500", "600"].filter((w) => existsSync(path.join(fontsDir, `inter-latin-${w}-normal.woff2`)));
const faceCss = weights.flatMap((w) => [
  ["latin", "U+0000-00FF,U+2000-206F,U+20AC,U+2212"],
  ["latin-ext", "U+0100-02BA,U+1E00-1E9F"],
].map(([s, r]) => `@font-face{font-family:Inter;font-weight:${w};src:url(${uri(path.join(fontsDir, `inter-${s}-${w}-normal.woff2`), "font/woff2")}) format("woff2");unicode-range:${r}}`)).join("\n");

// Style Stworków (tylko część awatarów, bez layoutu starej strony makiety #4)
const rawAvCss = read("../awatary/avatars.css");
const avCss = rawAvCss.split("/* ===== strona ===== */")[0];
const grain = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/></filter><rect width="120" height="120" filter="url(#n)"/></svg>')}")`;

// Wbudowany kod do dynamicznego przełączania stanów bez zewnętrznych importów (bez kolizji nazw z field/steps/consent)
const stripExports = (s) => s.replace(/^import\s+.*?;?\s*$/gm, "").replace(/^export\s+/gm, "");
const clientJs = [
  stripExports(read("../awatary/avatars.mjs")),
  stripExports(read("rows.mjs")),
  read("run.js"),
].join("\n");

const refsHtml = `<div class="ref-cards">
  <div class="ref-item"><a href="https://developer.apple.com/design/human-interface-guidelines/sidebars">Apple HIG — Sidebars</a><p>Spokojny pasek boczny bez ramek wokół każdego wiersza, wyraźne podświetlenie wybranej pozycji i hierarchia wcięć: <b>Szyna</b>.</p></div>
  <div class="ref-item"><a href="https://linear.app/">Linear — Listy i nawigacja</a><p>Ciche metadane z <code>tabular-nums</code>, skróty klawiszowe po prawej i szybkie skanowanie długich list: <b>Szyna</b> i <b>Gęsty</b>.</p></div>
  <div class="ref-item"><a href="https://zed.dev/">Zed — Karty i drzewo projektu</a><p>Karty u góry dopasowane do nazwy z cichym zamykaniem i wyraźnym paskiem aktywnej karty: <b>Szyna</b> i <b>Gęsty</b>.</p></div>
  <div class="ref-item"><a href="https://m3.material.io/foundations/layout/canonical-examples/overview">Material 3 — Canonical layouts</a><p>Wyraźny podział na listę i szczegóły oraz osobne powierzchnie płytek dla każdego elementu: <b>Karty</b>.</p></div>
</div>`;

const html = `<!doctype html>
<html lang="pl" data-theme="obsidian">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Własny UI 6: wiersz sesji i karty</title>
<style>
${faceCss}
${themes.map((m) => m[0]).join("\n")}
:root { ${shapes()} --grain: ${grain}; }
${read("../pole-pisania/page.css")}
${read("../pole-pisania/field.css")}
${read("../kroki/steps.css")}
${read("../zgoda/consent.css")}
${avCss}
${read("rows.css")}
</style>
</head>
<body>
${GRADS}
<main>
<header>
  <h1>Własny UI 6: wiersz sesji i karty</h1>
  <p class="muted">Drzewo Sesji, blok „Czeka na Ciebie”, karty u góry oraz wiersze Rozmów i Botów — z przyjętymi Stworkami, Zorzą, Nicią i Latarnią.</p>
</header>

<div class="bar">
  <div class="seg" role="group" aria-label="Wariant">
    <button type="button" class="pbtn" data-variant="a" aria-pressed="true">1. Szyna<span class="rec">polecam</span></button>
    <button type="button" class="pbtn" data-variant="b">2. Karty</button>
    <button type="button" class="pbtn" data-variant="c">3. Gęsty</button>
  </div>
  <div class="themes">
    <div class="seg" role="group" aria-label="Jasność">
      <button type="button" class="pbtn" data-mode="dark" aria-pressed="true">Ciemny</button>
      <button type="button" class="pbtn" data-mode="light">Jasny</button>
    </div>
    <div class="sw" role="group" aria-label="Motyw">
      ${themes.map((m) => `<button type="button" data-id="${m[1]}" aria-label="${themeNames[m[1]]}" title="${themeNames[m[1]]}" style="background:linear-gradient(135deg,${role(m[0], "canvas")} 50%,${role(m[0], "accent")} 50%)"></button>`).join("")}
    </div>
  </div>
</div>

<section class="stage">
  <div class="hold">${stageFor("selected", "a")}</div>
  <div class="states" role="group" aria-label="Stan wiersza i kart">
    ${STATES.map(([s, n]) => `<button type="button" class="pbtn" data-s="${s}" aria-pressed="${s === "selected"}">${n}</button>`).join("")}
  </div>
  <p class="say say0">${STATES[0][2]}</p>
</section>

<div class="two" style="margin-top:20px">
  <section class="box">
    <p class="cap0"><b>Dziś w Desku</b><br><span class="muted">Obecny wygląd wierszy, kart i list w tym samym stanie</span></p>
    <div class="today-s6">${todayCompact("selected")}</div>
  </section>
  <section class="box">
    <p class="cap0"><b>Wzory, z których wzięty jest charakter</b><br><span class="muted">Zasady układu i hierarchii (bez kopiowania kodu i grafik)</span></p>
    ${refsHtml}
  </section>
</div>

<h2>W prawdziwym otoczeniu: drzewo Sesji, karty, Nić, karta zgody Latarnia i pole Zorza</h2>
${fullEnv("a")}

<h2>Co wybierasz</h2>
<div class="notes">
  <section class="box"><b>1. Szyna (polecam)</b><p class="muted">Wiersze są spokojne i bez zbędnych ramek, a cienka pionowa szyna światła prowadzi oko od razu do wybranej i czekającej sesji. Karty u góry mają górny pasek światła, a „Czeka na Ciebie” dostaje ciepłą poświatę z rodziny Latarni i Zorzy.</p></section>
  <section class="box"><b>2. Karty</b><p class="muted">Każdy wiersz i każda karta stoją jako osobna, wyraźna płytka z ramką i cieniem przy wybraniu. Bardzo przejrzyste przy kilku sesjach i podsesjach, ale przy 40 wierszach naraz jest ciężej i mniej mieści się na ekranie.</p></section>
  <section class="box"><b>3. Gęsty</b><p class="muted">Zwarte wiersze 38 px, płaskie karty z dolną linią jak w IDE i jednoliniowy pasek „Czeka na Ciebie”. Mieści najwięcej sesji i kart w wąskim oknie, ale jest surowszy i mniej spójny z miękkim światłem Zorzy.</p></section>
</div>

<p class="muted" style="padding-top:16px">We wszystkich trzech wariantach zostają wszystkie obecne informacje i przyciski: pełna nazwa w pierwszym wierszu, skrót ustępujący nazwie, „główna”, model, czas, chmura/inny komputer, podsesje, zamykanie kart i akcje rozmów oraz botów.</p>
</main>
<script type="module">
${clientJs}
</script>
</body>
</html>`;

mkdirSync(path.join(here, "dist"), { recursive: true });
const outFile = path.join(here, "dist/wiersz-sesji.html");
writeFileSync(outFile, html);
console.log(`Built ${outFile}: ${themes.length} motywów, ${weights.length} grubości Inter, ${Math.round(html.length / 1024)} KB`);
