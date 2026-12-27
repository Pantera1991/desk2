// Goes through the scenes in a browser without a window and takes a picture of every state.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { openBrowser } from "./browser.mjs";
import { serve } from "./server.mjs";
import { Stage, scripts } from "./stage.mjs";

/** How long one scene may take, in ms. */
const PATIENCE = 240_000;

/** A scene that hangs is given up, so one bad page never holds the whole run. */
async function inTime(scene, stage, patience) {
  let timer;
  const late = new Promise((_, no) => {
    timer = setTimeout(async () => {
      const silent = new Promise((done) => { setTimeout(done, 2000, "an answer of the page"); });
      const what = await Promise.race([stage.page.evaluate(() => window.__still.doing()).catch(() => "the page"), silent]);
      no(new Error(`gave up after ${patience / 1000} s in ${stage.doing}, waiting for ${what}`));
    }, patience);
  });
  const work = stage.play(scene);
  work.catch(() => {});
  try { await Promise.race([work, late]); } finally { clearTimeout(timer); }
}

/**
 * Runs `scenes` on `pages` pages at once and gives back what was seen. `dir` is the folder of a built page; `url` instead
 * of it is a page that somebody else serves. `inspect` is called after every picture, see `look` in stage.mjs.
 */
export async function shoot({ project, dir, url, scenes, pages = 4, variants = project.usual, browser: kind = "chrome", images, patience = PATIENCE, inspect }) {
  const began = performance.now();
  const states = {};
  const problems = [];
  const errors = [];
  let count = 0;
  let looking = 0;
  let writing = Promise.resolve();
  fs.mkdirSync(images, { recursive: true });
  const add = (state, scene, more) => {
    if (state in states) throw new Error(`two states are called "${state}"`);
    states[state] = { scene: scene.id, kind: scene.kind, group: scene.group, screen: scene.screen, pictures: {}, ...more };
  };
  const out = {
    state: add,
    failed: (state, scene, why) => add(state, scene, { failed: why }),
    picture(state, variant, png) {
      count++;
      const hash = crypto.createHash("sha1").update(png).digest("hex");
      states[state].pictures[variant] = hash;
      const file = path.join(images, `${hash}.png`);
      writing = writing.then(() => fs.promises.writeFile(file, png, { flag: "wx" }).catch((e) => { if (e.code !== "EEXIST") throw e; }));
    },
    found(state, variant, result) { (states[state].found ??= {})[variant] = result; },
    looked(ms) { looking += ms; },
    errors: (state, list) => errors.push(...list.map((text) => ({ state, text: text.split("\n")[0] }))),
  };
  const server = url ? { url, close() {} } : await serve(dir);
  const browser = await openBrowser(kind);
  let closed = false;
  const gone = () => new Error("przeglądarka zamknęła się w trakcie (ktoś ją zatrzymał albo zabrakło pamięci); uruchom jeszcze raz");
  browser.on("disconnected", () => { closed = true; });
  const times = [];
  try {
    // The long ones first, so no page ends up alone with one of them.
    const queue = [...scenes].sort((a, b) => (b.weight ?? 1) - (a.weight ?? 1));
    await Promise.all(Array.from({ length: Math.min(pages, queue.length) }, async () => {
      const { locale, zone: timezoneId } = project.clock;
      const context = await browser.newContext({ locale, timezoneId, deviceScaleFactor: 1, reducedMotion: "no-preference" });
      context.setDefaultTimeout(PATIENCE);
      await context.addInitScript({ content: scripts(project) });
      const enter = async () => {
        const page = await context.newPage();
        return new Stage({ page, cdp: kind === "webkit" ? null : await context.newCDPSession(page), url: server.url, project, variants, out, inspect });
      };
      let stage = await enter();
      for (let scene = queue.shift(); scene; scene = queue.shift()) {
        const t = performance.now();
        stage.taken = 0;
        try {
          await inTime(scene, stage, patience);
        } catch (e) {
          // Without a browser every other scene would fail as well, and the list of them would say nothing.
          if (closed) throw gone();
          problems.push({ scene: scene.id, text: String(e?.message ?? e).split("\n")[0] });
          // What the scene left half done must not reach the next one.
          // The new page comes first: a window without pages closes.
          const old = stage.page;
          const { taken } = stage;
          stage = await enter();
          stage.taken = taken;
          await old.close().catch(() => {});
        }
        times.push({ scene: scene.id, ms: Math.round(performance.now() - t), pictures: stage.taken });
      }
      if (closed) throw gone();
      await context.close();
    }));
  } finally {
    await browser.close();
    server.close();
  }
  await writing;
  const sorted = Object.fromEntries(Object.entries(states).sort(([a], [b]) => (a < b ? -1 : 1)));
  return {
    states: sorted, problems, errors, pictures: count, seconds: (performance.now() - began) / 1000, times: times.sort((a, b) => b.ms - a.ms), browser: browser.version(),
    ...(inspect && { inspected: Math.round(looking) }),
  };
}
