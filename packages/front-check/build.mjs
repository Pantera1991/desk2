// Builds the check into one file without dependencies: dist/front-check.js.
// Inject it into a page, then call globalThis.__frontCheck.check().
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));

export async function bundle() {
  const { outputFiles } = await build({
    entryPoints: [path.join(here, "src/index.ts")],
    bundle: true,
    minify: true,
    format: "iife",
    globalName: "__frontCheck",
    // `var` alone is not global when the driver evaluates the file inside a function.
    footer: { js: "globalThis.__frontCheck=__frontCheck;" },
    target: "chrome110",
    charset: "utf8",
    write: false,
  });
  return outputFiles[0].text;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { mkdir, writeFile } = await import("node:fs/promises");
  const code = await bundle();
  await mkdir(path.join(here, "dist"), { recursive: true });
  await writeFile(path.join(here, "dist/front-check.js"), code);
  console.log(`dist/front-check.js, ${(code.length / 1024).toFixed(1)} KB`);
}
