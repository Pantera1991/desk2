// Builds the whole window of Desk, on the demo data of `pnpm screens`, as one classic script that needs no network,
// no storage and no address of its own. Two such builds make the mockup (build.mjs).
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = process.env.LOOK_APP; // …/apps/desktop of the version to build
const out = process.env.LOOK_OUT;
const need = createRequire(path.join(app, "package.json"));
const load = async (name) => (await import(pathToFileURL(need.resolve(name)).href)).default;
const [tailwindcss, react] = [await load("@tailwindcss/vite"), await load("@vitejs/plugin-react")];
const src = path.join(app, "src");

/** Only what the mockup shows: the letters of Polish and English, no diagrams, no camera. */
const lean = {
  name: "lean",
  enforce: "pre",
  resolveId: (id) => (/^(mermaid|@mediapipe\/tasks-vision)$/.test(id) ? `\0none:${id}` : null),
  load: (id) => (id.startsWith("\0none:") ? "export default { initialize() {}, async render() { throw new Error('not in the mockup'); }, async parse() { return false; } }; export const FilesetResolver = {}; export const HandLandmarker = {}; export const GestureRecognizer = {}; export const FaceLandmarker = {};" : null),
  transform(code, id) {
    if (id.includes("node_modules") || !/\.(ts|tsx)$/.test(id.split("?")[0])) return null;
    let next = code.replace(/(?:globalThis\.)?(?:window\??\.)?\blocation\??\.hash\b/g, "window.__place.hash");
    if (id.endsWith("/src/router.tsx")) next = next.replace("createHashHistory,", "createMemoryHistory,").replace(/createHashHistory\(\)/, "window.__place.use(createMemoryHistory({ initialEntries: [window.__place.hash.slice(1) || '/'] }))");
    return next === code ? null : { code: next, map: null };
  },
};
const fonts = {
  postcssPlugin: "few-fonts",
  AtRule: { "font-face": (rule) => {
    const text = rule.toString();
    if (/KaTeX/.test(text) || /cyrillic|greek|vietnamese/.test(text)) return void rule.remove();
    rule.walkDecls("src", (d) => { d.value = d.value.replace(/,\s*url\([^)]*\.woff\)\s*format\([^)]*\)/g, ""); });
  } },
};

export default {
  root: app,
  plugins: [lean, react(), tailwindcss()],
  resolve: { alias: [{ find: /^@\/lib\/chatSeed$/, replacement: path.join(app, "screens/page/seed.ts") }, { find: /^@\//, replacement: `${src}/` }] },
  define: { "import.meta.env.DEV": "true", "process.env.NODE_ENV": JSON.stringify("production"), "process.env": "{}" },
  css: { postcss: { plugins: [fonts] } },
  build: {
    outDir: out, emptyOutDir: true, minify: "esbuild", target: "safari16", cssCodeSplit: false, assetsInlineLimit: 1e8, reportCompressedSize: false, chunkSizeWarningLimit: 1e6, modulePreload: false,
    lib: { entry: path.join(app, "screens/page/start.ts"), formats: ["iife"], name: "DeskPage", fileName: () => "page.js" },
    rollupOptions: { onwarn() {}, output: { inlineDynamicImports: true } },
  },
  configFile: false, clearScreen: false, logLevel: "warn",
};
