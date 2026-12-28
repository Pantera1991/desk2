import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { build } from "vite";
import { expect, it } from "vitest";
import deskConfig from "../../vite.config";

it("answers the tmux 3.8a mode query and renders its first redraw in a production bundle", async () => {
  // Consecutive bytes from the Desk Mac attach trace, ending at the synthetic pane's first line.
  const chunks = [
    "\x1b[c\x1b[>c\x1b[>q\x1b[?2026$p\x1b]10;?\x1b\\\x1b]11;?\x1b\\\x1b[2;1H" +
      "\x1b[?1006l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006h\x1b[?1000h\x1b[?1002h",
    "\x1b[?25l\x1b[HN11-TRACE-MARKER\x1b[K",
  ];
  const entry = "\0terminal-replay";
  const result = await build({
    configFile: false,
    root: resolve(import.meta.dirname, "../.."),
    resolve: deskConfig.resolve,
    logLevel: "silent",
    plugins: [{
      name: "terminal-replay",
      resolveId(id) {
        if (id === "terminal-replay") return entry;
      },
      load(id) {
        if (id !== entry) return;
        return `
          import { Terminal } from "@xterm/xterm";
          process.on("uncaughtException", error => {
            console.error(error.name + ": " + error.message);
            process.exitCode = 1;
          });
          void (async () => {
            const term = new Terminal({ allowProposedApi: true });
            const replies = [];
            term.onData(data => replies.push(data));
            for (const chunk of ${JSON.stringify(chunks)}) {
              await new Promise(done => term.write(chunk, done));
            }
            console.log(JSON.stringify({ replies, line: term.buffer.active.getLine(0).translateToString(true) }));
            term.dispose();
          })();
        `;
      },
    }],
    build: {
      ...deskConfig.build,
      write: false,
      rollupOptions: { input: "terminal-replay" },
    },
  });
  if (Array.isArray(result) || !("output" in result)) throw new Error("Missing terminal replay bundle");
  const script = result.output.find((file) => file.type === "chunk");
  if (!script) throw new Error("Missing terminal replay script");

  const replay = spawnSync(process.execPath, ["--input-type=module"], { input: script.code, encoding: "utf8", timeout: 5000 });
  expect(replay.status, replay.stderr.match(/ReferenceError:[^\n]*/)?.[0] ?? replay.stderr.slice(-500)).toBe(0);
  expect(JSON.parse(replay.stdout)).toMatchObject({
    replies: expect.arrayContaining(["\x1b[?2026;2$y"]),
    line: "N11-TRACE-MARKER",
  });
});
