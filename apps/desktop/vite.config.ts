/// <reference types="vitest/config" />
import path from "node:path";
import { defineConfig } from "vite";
import { findSharedNodeTestFiles } from "../../scripts/vitest-shared-files.mjs";
import { vitestWorkerLimit } from "../../scripts/vitest-workers.mjs";

const isTest = Boolean(process.env.VITEST);
const lane = process.env.DESK_VITEST_LANE;
const execArgv = process.allowedNodeEnvironmentFlags.has("--experimental-webstorage")
  ? ["--no-experimental-webstorage"]
  : [];
const srcAlias = path.resolve(__dirname, "./src");
const defaultExclude = ["**/node_modules/**", "**/dist/**", "**/src-tauri/**"];

const sharedNodeFiles = isTest
  ? findSharedNodeTestFiles(__dirname, [{ find: "@", replacement: srcAlias }])
  : [];

const prodPlugins = isTest
  ? []
  : [
      (await import("@vitejs/plugin-react")).default(),
      (await import("@tailwindcss/vite")).default(),
    ];

const laneConfig =
  lane === "shared"
    ? {
        environment: "node" as const,
        isolate: false,
        include: sharedNodeFiles,
        poolOptions: { forks: { isolate: false, execArgv } },
      }
    : lane === "isolated"
      ? {
          isolate: true,
          exclude: [...defaultExclude, ...sharedNodeFiles],
          poolOptions: { forks: { isolate: true, execArgv } },
        }
      : {
          // Newer Node has a localStorage of its own, empty without a file, which hides the one of the test page.
          poolOptions: { forks: { execArgv } },
        };

export default defineConfig({
  // Tests run under esbuild JSX transform without loading React Fast Refresh or Tailwind Oxide.
  ...(isTest ? { esbuild: { jsx: "automatic" } } : { plugins: prodPlugins }),
  resolve: {
    alias: {
      "@": srcAlias,
    },
  },
  // Desk's window, the bar over the system and what it draws there: each has a page of its own.
  build: {
    // Vite's default list with es2021 in place of es2020. For es2020 esbuild rewrites `x ||= {}` in the code of xterm.js,
    // which is minified already, and drops the declaration of `x`: the terminal then dies on the first DECRQM question,
    // and tmux asks one from version 3.8 on, so every terminal stayed black (terminalBundle.test.ts).
    target: ["es2021", "edge88", "firefox79", "chrome87", "safari14"],
    rollupOptions: {
      input: Object.fromEntries(["index", "bar", "marks"].map((page) => [page, path.resolve(__dirname, `${page}.html`)])),
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (id.includes("@xterm/")) return "vendor-xterm";
          if (id.includes("@mediapipe/")) return "vendor-mediapipe";
          if (id.includes("katex") || id.includes("highlight.js") || id.includes("lowlight") || id.includes("react-markdown") || id.includes("remark-") || id.includes("rehype-") || id.includes("unified") || id.includes("mdast") || id.includes("hast")) {
            return "vendor-markdown";
          }
          if (id.includes("@tanstack/")) return "vendor-tanstack";
          if (id.includes("lucide-react")) return "vendor-icons";
        },
      },
    },
  },
  test: {
    ...vitestWorkerLimit(),
    // The window-theme test reads the mockup stylesheet as text.
    css: { include: [/desk-proto\.css/] },
    exclude: defaultExclude,
    setupFiles: ["./src/test/nodeSetup.ts"],
    ...laneConfig,
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
});
