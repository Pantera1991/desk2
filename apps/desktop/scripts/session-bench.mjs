// How heavy the screen "Sesje" is, measured in a headless WebKit (the engine of the app on macOS), without any window.
//
//   node scripts/session-bench.mjs [folder of a built page]
//
// Without a folder it builds the page of `pnpm screens` from the working copy first. Two long chats of 200 turns:
//  - switch: from the click on a session to the frame that shows it
//  - stream: what words written in the open and in another session cost
//  - idle: what a screen with a working session costs while nothing happens
//  - leak: listeners, timers, observers, nodes and memory after 200 switches
import { execFileSync } from "node:child_process";
import { createReadStream, existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const app = path.resolve(import.meta.dirname, "..");
const { webkit } = createRequire(path.resolve(app, "../../packages/front-shots/package.json"))("playwright-core");
const TURNS = 200;
const SWITCHES = 200;

const given = process.argv[2];
const dir = given ? path.resolve(given) : mkdtempSync(path.join(tmpdir(), "session-bench-"));
if (!given) {
  execFileSync("node", ["node_modules/vite/bin/vite.js", "build", "--config", "screens/vite.config.mjs"], {
    cwd: app, env: { ...process.env, SCREENS_OUT: dir }, stdio: ["ignore", "ignore", "inherit"],
  });
}

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const server = createServer((req, res) => {
  const file = path.join(dir, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (!file.startsWith(dir) || !existsSync(file) || file === dir + path.sep) { res.writeHead(404).end(); return; }
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(res);
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));

const webContents = () => execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8", maxBuffer: 1 << 26 }).split("\n")
  .filter((l) => l.includes("ms-playwright") && l.includes("WebContent")).map((l) => Number(l.trim().split(" ")[0]));
const others = new Set(process.platform === "darwin" ? webContents() : []);

/** Counts what is alive, before any script of the page. */
function count() {
  const seen = (window.__seen = { listeners: 0, timers: new Set(), observers: 0, scans: 0, observed: 0 });
  const kept = new WeakMap();
  const add = EventTarget.prototype.addEventListener;
  const remove = EventTarget.prototype.removeEventListener;
  const global = (t) => t === window || t === document || t === undefined;
  const key = (type, o) => `${type}:${!!(typeof o === "object" ? o?.capture : o)}`;
  EventTarget.prototype.addEventListener = function (type, fn, o) {
    if (fn && global(this) && !o?.once) {
      const own = kept.get(fn) ?? kept.set(fn, new Set()).get(fn);
      const id = key(type, o) + (this === document);
      if (!own.has(id)) {
        own.add(id);
        seen.listeners++;
        o?.signal && add.call(o.signal, "abort", () => { if (own.delete(id)) seen.listeners--; });
      }
    }
    return add.call(this, type, fn, o);
  };
  EventTarget.prototype.removeEventListener = function (type, fn, o) {
    if (fn && global(this) && kept.get(fn)?.delete(key(type, o) + (this === document))) seen.listeners--;
    return remove.call(this, type, fn, o);
  };
  const every = window.setInterval;
  const stop = window.clearInterval;
  window.setInterval = (...a) => { const id = every(...a); seen.timers.add(id); return id; };
  window.clearInterval = (id) => { seen.timers.delete(id); stop(id); };
  for (const name of ["MutationObserver", "ResizeObserver", "IntersectionObserver"]) {
    const Real = window[name];
    window[name] = class extends Real {
      observe(...a) { if (!this.__on) { this.__on = true; seen.observers++; } if (name === "MutationObserver") seen.observed++; return super.observe(...a); }
      disconnect() { if (this.__on) { this.__on = false; seen.observers--; } return super.disconnect(); }
    };
  }
  const all = Element.prototype.querySelectorAll;
  Element.prototype.querySelectorAll = function (q) {
    if (/data-xterm|data-chat|data-front-proj/.test(q)) seen.scans++;
    return all.call(this, q);
  };
}

/** Ten sessions; the first two have long chats, the third works all the time, the last one waits for the owner. */
async function seed(turns) {
  const { api } = window.__desk;
  const boot = await api.bootstrap();
  const project = (await api.listProjects([]))[0].path;
  const sessions = Array.from({ length: 10 }, (_, i) => ({ slug: `bench-${i}`, path: project, agent: "claude", instance: i, view: "chat" }));
  boot.layout = { ...boot.layout, promptCacheTimer: true, slept: [], hiddenSessionSlugs: [], titles: {}, autostart: [] };
  boot.sessions = sessions;
  boot.states = sessions.map((s, i) => ({ slug: s.slug, state: i === 9 ? "waiting" : "idle", ts: Math.floor(Date.now() / 1000), cacheExpiresMs: Date.now() + 8 * 60_000 }));
  window.__desk.answer({ bootstrap: boot, listSessions: sessions });
  const ready = window.__desk.start({ chats: false });
  await ready;
  while (!window.__desk.chats) await new Promise((r) => setTimeout(r, 20));
  const store = window.__desk.chats;
  const code = "```ts\nexport const keep = (value: string) => localStorage.setItem('filter', value);\n```";
  sessions.forEach((s, n) => {
    const id = `seschat:${s.slug}`;
    store.create({ id, title: `Rozmowa ${n}`, cwd: project, projectPath: project, projectName: "bench", tile: s.slug, tileAgent: undefined, mirror: false });
    const made = store.get(id);
    store.seed({ ...made.meta, started: true }, made.chat);
    const many = n < 2 ? turns / 2 : 2;
    for (let i = 0; i < many; i++) {
      store.handleEvent({ chatId: id, type: "user_message", text: `Pytanie ${i} w rozmowie ${n}: popraw filtr zamówień.` });
      store.handleEvent({ chatId: id, type: "turn_start" });
      for (let k = 0; k < 4; k++) {
        store.handleEvent({ chatId: id, type: "tool_call", id: `${n}-${i}-${k}`, name: "Read", input: JSON.stringify({ file_path: `src/orders/filter${k}.ts` }) });
        store.handleEvent({ chatId: id, type: "tool_result", id: `${n}-${i}-${k}`, ok: true, output: "export function readFilter() {}\n".repeat(30) });
      }
      store.handleEvent({ chatId: id, type: "text_delta", text: `## Zmiana ${i}\n\nFiltr zamówień **pamięta** wybór, a adres ma pierwszeństwo.\n\n1. Odczyt\n2. Zapis\n\n${code}\n\n| Pole | Po |\n| --- | --- |\n| status | zapamiętany |\n` });
      store.handleEvent({ chatId: id, type: "turn_end", sessionId: `s-${n}`, interrupted: false });
    }
  });
  store.flush();
  store.handleEvent({ chatId: "seschat:bench-2", type: "user_message", text: "Pracuj" });
  store.handleEvent({ chatId: "seschat:bench-2", type: "turn_start" });
  store.flush();
  window.location.hash = "#/sessions";
}

const rowOf = (slug) => `.se-item-row[data-ctx-id="${slug}"] .se-item, .se-item[data-ctx-id="${slug}"]`;
const at = (all, q) => [...all].sort((a, b) => a - b)[Math.floor((all.length - 1) * q)];

const browser = await webkit.launch({ headless: true });
const out = {};
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => console.error("page:", e.message));
  await page.addInitScript(count);
  await page.addInitScript(() => localStorage.setItem("desk2.prefs", JSON.stringify({ lang: "pl", windowTheme: "obsidian" })));
  await page.goto(`http://127.0.0.1:${server.address().port}/screens/page/index.html`);
  await page.evaluate(seed, TURNS);
  await page.waitForSelector(rowOf("bench-0"), { timeout: 8_000 }).catch(async (e) => {
    if (process.env.BENCH_SHOT) await page.screenshot({ path: process.env.BENCH_SHOT });
    throw new Error(`no sessions on the screen: ${await page.evaluate(() => `${location.hash} ${document.body.innerText.slice(0, 300)}`)}`, { cause: e });
  });
  await page.waitForTimeout(1500);

  const pid = process.platform === "darwin" ? webContents().find((p) => !others.has(p)) : undefined;
  const cpu = () => {
    if (!pid) return 0;
    const [m, s] = execFileSync("ps", ["-o", "time=", "-p", String(pid)], { encoding: "utf8" }).trim().split(":").slice(-2);
    return Number(m) * 60_000 + Number(s) * 1000;
  };
  const alive = async () => {
    // The memory of the web view is given back in steps; one look right after the work would call it a leak.
    for (let i = 0; i < 4; i++) { await page.requestGC(); await page.waitForTimeout(700); }
    const seen = await page.evaluate(() => ({ listeners: window.__seen.listeners, timers: window.__seen.timers.size, observers: window.__seen.observers, nodes: document.getElementsByTagName("*").length }));
    const mem = pid ? execFileSync("footprint", ["-p", String(pid)], { encoding: "utf8" }).match(/Footprint:\s*([\d.]+ \w+)/)?.[1] : undefined;
    return { ...seen, mem };
  };
  const during = async (work) => {
    const before = await page.evaluate(() => ({ scans: window.__seen.scans, observed: window.__seen.observed }));
    const from = cpu();
    await work();
    const cpuMs = Math.round(cpu() - from);
    const after = await page.evaluate(() => ({ scans: window.__seen.scans, observed: window.__seen.observed }));
    return { cpuMs, scans: after.scans - before.scans, observed: after.observed - before.observed };
  };
  /** Milliseconds from the click to the end of the frame that shows the chosen session. */
  const switchTo = (slug) => page.evaluate(async ({ row, slug }) => {
    const task = () => new Promise((done) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); done(); }; c.port2.postMessage(0); });
    await new Promise(requestAnimationFrame);
    await task();
    const from = performance.now();
    document.querySelector(row).click();
    do {
      await new Promise(requestAnimationFrame);
      await task();
    } while (!document.querySelector(`.se-chat-host[data-chat="${slug}"] .turns > *`));
    return performance.now() - from;
  }, { row: rowOf(slug), slug });

  // Warm: both chats were drawn once.
  for (let i = 0; i < 6; i++) { await switchTo(`bench-${i % 2}`); await page.waitForTimeout(150); }
  const shown = await page.evaluate(() => document.querySelector(".se-chat-host")?.textContent?.includes("rozmowie 1"));
  if (!shown && process.env.BENCH_SHOT) await page.screenshot({ path: process.env.BENCH_SHOT });
  if (!shown) throw new Error("the chat of the chosen session is not on the screen");

  const times = [];
  // As far apart as a person clicks: what comes after the first frame is over by then.
  for (let i = 0; i < 40; i++) { times.push(await switchTo(`bench-${i % 2}`)); await page.waitForTimeout(250); }
  out.switchMs = { median: Math.round(at(times, 0.5)), p95: Math.round(at(times, 0.95)) };

  const say = (slug) => () => page.evaluate(async (chatId) => {
    for (let i = 0; i < 200; i++) {
      window.__desk.chats.handleEvent({ chatId, type: "text_delta", text: "słowo " });
      await new Promise((r) => requestAnimationFrame(r));
    }
  }, `seschat:${slug}`);
  out.streamInOther = await during(say("bench-2"));
  await switchTo("bench-2");
  await page.waitForTimeout(300);
  out.streamInOpen = await during(say("bench-2"));
  await switchTo("bench-0");
  await page.waitForTimeout(500);
  out.idle6s = await during(() => page.waitForTimeout(6_000));

  const before = await alive();
  for (let i = 0; i < SWITCHES; i++) await switchTo(`bench-${(i + 1) % 2}`);
  await switchTo("bench-0");
  await page.waitForTimeout(500);
  out.leak = { before, after: await alive() };
  console.log(JSON.stringify(out, null, 2));
} finally {
  await browser.close();
  server.close();
  if (!given) rmSync(dir, { recursive: true, force: true });
}
