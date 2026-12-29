// The page of one frame: the letters of Desk, the scene, the hand and the app.
import fs from "node:fs";
import path from "node:path";
const here = import.meta.dirname, pnpm = path.resolve(here, "../../../node_modules/.pnpm");
const font = (pack, family, weights) => { const dir = path.join(pnpm, fs.readdirSync(pnpm).find((d) => d.startsWith(`@fontsource+${pack}@`)), `node_modules/@fontsource/${pack}/files`); return weights.flatMap((w) => [["latin", "U+0000-00FF,U+2000-206F,U+20AC,U+2122,U+2190-21FF,U+2212"], ["latin-ext", "U+0100-02BA,U+1E00-1EFF"]].map(([part, range]) => `@font-face{font-family:"${family}";font-weight:${w};src:url(data:font/woff2;base64,${fs.readFileSync(path.join(dir, `${pack}-${part}-${w}-normal.woff2`)).toString("base64")}) format("woff2");unicode-range:${range}}`)).join(""); };
export const FONTS = font("inter", "Inter", [400, 500, 600]) + font("jetbrains-mono", "JetBrains Mono", [400, 500]);
export const BASE = "html,body,#root{height:100%;margin:0}body{overflow:hidden;background:#000}#root{display:flex;flex-direction:column}*{-webkit-tap-highlight-color:transparent}::-webkit-scrollbar{display:none}*{scrollbar-width:none}textarea{field-sizing:content}:focus{outline:none}:focus-visible[tabindex]{outline:none}#keys{display:none;position:fixed;left:0;right:0;bottom:0;z-index:99999;box-sizing:border-box;flex-direction:column;justify-content:flex-start;gap:8px;padding:10px 4px 0;background:#1c1c1f;font:400 18px system-ui;color:#eee}#keys[data-look=light]{background:#d4d6db;color:#111}#keys div{display:flex;gap:5px;height:42px}#keys i{flex:1;display:grid;place-items:center;font-style:normal;border-radius:6px;background:#3a3a3e}#keys[data-look=light] i{background:#fff}#keys .w{flex:1.5;font-size:14px}#keys .s{flex:6;font-size:14px}";
export const HAND = fs.readFileSync(path.join(here, "frame.js"), "utf8");
export const { PHONES, SCENES, CHECKS } = (() => { const w = {}; new Function("window", fs.readFileSync(path.join(here, "scenes.js"), "utf8"))(w); return w; })();
/** `LOCALE=en`: the app in English. The way to the main screens is known in it; the made-up data stays Polish. */
const locale = process.env.LOCALE ?? "pl";
const ENGLISH = { Sesje: "Sessions", Rozmowy: "Conversations", "Więcej": "More", "Makiety*": "Mockups*", "~Powiadomienia": "~Notifications", "~Boty": "~Bots", "~Roje": "~Swarms", "~Konta i limity": "~Accounts", "~Opcje": "~Options", Wiadomość: "Message" };
const said = (step) => (locale !== "en" ? step : typeof step === "string" ? ENGLISH[step] ?? step : step.into ? { ...step, into: ENGLISH[step.into] ?? step.into } : step);
/** What `window.__scene` holds. */
export function sceneOf(scene, phone, look, letters = 1, more = {}) {
  const p = PHONES[phone];
  const kept = { "desk2.locale": locale, "desk2.theme": look, "desk2.notices": "on", ...(!scene.alone && { "desk2.iroh.secretKey": "0".repeat(64), "desk2.iroh.pairedHost": JSON.stringify({ node: "demo", relay: null, addrs: [] }) }) };
  return { id: scene.id, steps: scene.steps.map(said), state: scene.state, os: p.os, insets: p.insets, keyboard: p.keyboard, letters, kept, ...more };
}
export const pageOf = (scene, app) => `<!doctype html><html lang="pl"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>${FONTS}${BASE}</style><script>window.__scene=${JSON.stringify(scene).replaceAll("</", "<\\/")}</script><script>${HAND}</script><div id="root"></div><script>${app.replaceAll("</script", "<\\/script")}</script></html>`;
