// node build.mjs <folder with apps/ and packages/ of a version> <result.js> [<folder with react-native-web>]
// Builds the whole phone app, on the made-up computer, as one script that needs no network.
import path from "node:path";
import fs from "node:fs";
import { createRequire } from "node:module";
const here = import.meta.dirname;
const repo = path.resolve(here, "../../..");
const [root, out, tools = "/private/tmp/makieta-telefon/tools"] = process.argv.slice(2).map((p) => path.resolve(p));
const pnpm = path.join(repo, "node_modules/.pnpm");
const pack = (start, name) => path.join(pnpm, fs.readdirSync(pnpm).find((d) => d.startsWith(start)), "node_modules", name);
const { build } = createRequire(path.join(pack("esbuild@", "esbuild"), "package.json"))("esbuild");
const mobile = path.join(root, "apps/mobile"), deps = path.join(repo, "apps/mobile/node_modules");
const native = path.join(here, "stubs/native.tsx");
const exact = {
  react: pack("react@19.3.1", "react"), "react-dom": pack("react-dom@19.3.1_react@19.3.1", "react-dom"),
  "react-native": path.join(here, "stubs/react-native.tsx"), "react-native-web": path.join(tools, "node_modules/react-native-web"),
  "react-native-safe-area-context": path.join(here, "stubs/area.tsx"), "react-native-webview": native,
  "@desk2/protocol": path.join(root, "packages/protocol/src/index.ts"),
};
const lead = { name: "lead", setup(b) {
  b.onResolve({ filter: /assets-registry/ }, () => ({ path: native }));
  b.onResolve({ filter: /^expo($|-)/ }, () => ({ path: native }));
  b.onResolve({ filter: /^@mobile\// }, (a) => b.resolve(path.join(mobile, a.path.slice(8)), { kind: a.kind, resolveDir: here }));
  b.onResolve({ filter: /^(react|react-dom|react-native[a-z-]*|@desk2\/protocol)(\/|$)/ }, (a) => {
    const parts = a.path.split("/");
    const [name, ...rest] = parts[0] === "@desk2" ? [parts.slice(0, 2).join("/"), ...parts.slice(2)] : parts;
    if (name === "@desk2/protocol" && rest.length) return b.resolve("./" + rest.join("/"), { kind: a.kind, resolveDir: path.join(root, "packages/protocol") });
    if (!exact[name] || a.pluginData === "again") return;
    if (!rest.length && /\.tsx?$/.test(exact[name])) return { path: exact[name] };
    return b.resolve(["./" + path.basename(exact[name]), ...rest].join("/"), { kind: a.kind, resolveDir: path.dirname(exact[name]), pluginData: "again" });
  });
} };
const done = await build({
  entryPoints: [path.join(here, "start.tsx")], outfile: out, bundle: true, minify: true, format: "iife", target: "safari16", jsx: "automatic", plugins: [lead], nodePaths: [deps, path.join(tools, "node_modules")],
  mainFields: ["browser", "module", "main"], conditions: ["browser", "import"], resolveExtensions: [".web.tsx", ".web.ts", ".web.js", ".tsx", ".ts", ".jsx", ".js", ".json"],
  loader: { ".png": "dataurl", ".jpg": "dataurl", ".js": "jsx" }, define: { "process.env.NODE_ENV": '"production"', __DEV__: "false", "process.env": "{}", "process.env.EXPO_OS": '"web"', global: "globalThis" }, logLevel: "error", metafile: true, legalComments: "none",
  tsconfigRaw: "{}",
});
const inputs = Object.entries(Object.values(done.metafile.outputs)[0].inputs).sort((a, b) => b[1].bytesInOutput - a[1].bytesInOutput).slice(0, 6);
console.log(path.basename(out), (fs.statSync(out).size / 1e6).toFixed(2) + " MB", inputs.map(([f, i]) => `${path.basename(f)} ${(i.bytesInOutput / 1e3).toFixed(0)}k`).join(", "));
