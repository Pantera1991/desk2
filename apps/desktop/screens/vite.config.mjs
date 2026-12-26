// Builds the photographed page. Only `pnpm screens` uses it; the application is built by ../vite.config.ts.
import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, "..");
const src = path.join(app, "src");
const outDir = process.env.SCREENS_OUT;
if (!outDir) throw new Error("SCREENS_OUT says where the page goes; start this through `pnpm screens`");

export default defineConfig({
  root: app,
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      { find: /^@\/lib\/chatSeed$/, replacement: path.join(here, "page/seed.ts") },
      { find: /^@\//, replacement: `${src}/` },
    ],
  },
  define: { "import.meta.env.DEV": "true" },
  build: {
    outDir,
    emptyOutDir: true,
    minify: false,
    reportCompressedSize: false,
    chunkSizeWarningLimit: 1e6,
    assetsInlineLimit: 0,
    modulePreload: false,
    rollupOptions: {
      input: path.join(here, "page/index.html"),
      onwarn() {},
      output: {
        // One file with all the screens, so opening a screen never waits for a download. `main.tsx` stays apart:
        // it draws the application, and the scene has to set its data first.
        manualChunks(id) {
          if (id.includes("mermaid") || id.includes("cytoscape") || id.includes("/d3")) return undefined;
          if (id === path.join(src, "main.tsx")) return "main";
          if (id.startsWith(src) || id.includes("node_modules") || id.includes("/packages/")) return "app";
          return undefined;
        },
      },
    },
  },
  clearScreen: false,
  logLevel: "warn",
});
