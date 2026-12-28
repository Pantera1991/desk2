// node build-page.mjs <apps/desktop of a version> <folder for the result>
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const [app, out] = process.argv.slice(2).map((p) => path.resolve(p));
Object.assign(process.env, { LOOK_APP: app, LOOK_OUT: out, NODE_ENV: "production" });
process.chdir(app);
const { build } = await import(pathToFileURL(createRequire(path.join(app, "package.json")).resolve("vite")).href.replace("index.cjs", "dist/node/index.js"));
await build((await import("./vite.config.mjs")).default);
