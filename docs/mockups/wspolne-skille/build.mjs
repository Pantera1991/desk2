// node docs/mockups/wspolne-skille/build.mjs <folder for the build> <result.html> [picture.jpg for the card]
// The whole window of Desk on demo data (the way of docs/mockups/wyglad-2), with the new parts, as one HTML file.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const here = import.meta.dirname, app = path.resolve(here, "../../../apps/desktop");
const [out, result, picture] = process.argv.slice(2).map((p) => path.resolve(p));
Object.assign(process.env, { LOOK_APP: app, LOOK_OUT: out, NODE_ENV: "production" });
process.chdir(app);
const { build } = await import(pathToFileURL(createRequire(path.join(app, "package.json")).resolve("vite")).href.replace("index.cjs", "dist/node/index.js"));
const base = (await import("../wyglad-2/vite.config.mjs")).default;
// The whole screen is the drawing in parts.tsx.
const screen = { name: "screen", enforce: "pre", load: (id) => (id.endsWith("/src/routes/skills.tsx") ? `export { SkillsHubView } from ${JSON.stringify(path.join(here, "parts.tsx"))};` : null) };
const from = (name) => path.join(app, "node_modules", name);
await build({ ...base, plugins: [screen, ...base.plugins], resolve: { ...base.resolve, alias: [...base.resolve.alias, ...["react", "react-dom", "lucide-react", "@tanstack/react-router"].map((n) => ({ find: new RegExp(`^${n}(?=$|/)`), replacement: from(n) }))] } });
const read = (f) => fs.readFileSync(f, "utf8");
const css = read(path.join(out, "desktop.css")).replace(/@font-face\s*\{[^{}]*\}/g, (face) => {
  if (/KaTeX/.test(face)) return "";
  const range = /unicode-range:([^;}]*)/.exec(face)?.[1] ?? "";
  if (range && !/U\+(\?\?|0{0,4}-0{0,2}FF|0?100-)/i.test(range)) return "";
  return face.replace(/,\s*url\(["']?data:font\/woff;[^)]*\)\s*format\(["']?woff["']?\)/g, "");
});
const box = zlib.gzipSync(JSON.stringify({ js: read(path.join(out, "page.js")), css }), { level: 9 }).toString("base64");
const cover = picture && fs.existsSync(picture) ? `data:image/jpeg;base64,${fs.readFileSync(picture).toString("base64")}` : "";
const html = read(path.join(here, "page.html"))
  .replace("/*SCENES*/", () => read(path.join(here, "scenes.js")).replaceAll("</", "<\\/"))
  .replace("/*FRAME*/", () => JSON.stringify(read(path.join(here, "../wyglad-2/frame.js")).replace('lang: "pl"', "lang: S.lang")).replaceAll("</", "<\\/"))
  .replace("<!--COVER-->", () => (cover ? `<img src="${cover}" alt="Skille i połączenia: kto czego nie ma i przycisk „Daj innym to samo co Claude”">` : "Otwieram Deska…"))
  .replace("<!--BOX-->", () => `<script type="application/octet-stream" id="box">${box}</script>`);
fs.writeFileSync(result, html);
console.log(`${(html.length / 1e6).toFixed(2)} MB`);
