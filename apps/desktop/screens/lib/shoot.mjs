// Goes through the scenes in a browser without a window and takes a picture of every state.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import playwright from "playwright-core";
import { serve } from "./server.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STILL = path.join(HERE, "../page/still.js");

export const SIZES = { narrow: [900, 700], normal: [1440, 900], wide: [1920, 1080] };
export const THEMES = { dark: "obsidian", light: "light" };
export const LANGS = ["pl", "en"];
/** What the steps of a scene run in. */
const HOME = { size: "normal", lang: "pl", theme: "dark" };
/** The tallest picture of a long page. */
const TALLEST = 5000;
/** How long one scene may take, in ms. */
const PATIENCE = 240_000;

const ARGS = [
  // Nothing leaves this computer, whatever a screen asks for.
  "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
  "--force-color-profile=srgb", "--disable-lcd-text", "--mute-audio",
  // The graphics card draws the edges of letters a little differently each time, the processor always the same.
  "--disable-gpu", "--disable-partial-raster",
  // A picture inside the page is drawn together with the page, not a moment later.
  "--disable-checker-imaging",
];

export async function openBrowser(kind = "chrome") {
  if (kind === "webkit") return playwright.webkit.launch({ headless: true });
  return playwright.chromium.launch({ channel: "chrome", headless: true, args: ARGS });
}

/**
 * What a state is photographed in: six of the twelve combinations. Every width still meets both languages and both
 * themes, and every language both themes, so only a fault that needs three of them at once waits for `--full`.
 * The combination that the steps run in comes last. The first picture of a page that has just opened can keep the edges
 * of an earlier frame; a change of the colours draws everything anew.
 */
export const usualVariants = () => [
  { size: "normal", lang: "en", theme: "light" }, { size: "wide", lang: "en", theme: "light" },
  { size: "wide", lang: "pl", theme: "dark" }, { size: "narrow", lang: "pl", theme: "light" },
  { size: "narrow", lang: "en", theme: "dark" }, HOME,
];
/** Every combination that a state can be photographed in. */
export const allVariants = () => ["wide", "narrow", "normal"].flatMap((size) => ["en", "pl"].flatMap((lang) => ["light", "dark"].map((theme) => ({ size, lang, theme }))));
export const variantName = (v) => `${v.size}-${v.lang}-${v.theme}`;

/** What a scene can do. */
class Stage {
  constructor(page, cdp, url, out) { Object.assign(this, { page, cdp, url, out, now: { ...HOME }, number: 0, hovered: null }); }

  async open(scene) {
    this.scene = scene;
    this.doing = "opening the page";
    this.hovered = null;
    this.now = { ...HOME };
    await this.size(...SIZES[HOME.size]);
    const storage = { "desk2.prefs": JSON.stringify({ lang: HOME.lang, windowTheme: THEMES[HOME.theme], railPins: undefined }), ...scene.storage };
    await this.page.goto(`${this.url}/screens/page/index.html?n=${++this.number}&s=${encodeURIComponent(JSON.stringify(storage))}#${scene.at ?? "/"}`, { waitUntil: "load" });
    await this.page.evaluate(([answers, chats]) => window.__desk.start(answers, chats), [scene.answers ?? {}, scene.chats ?? true]);
    await this.settle(1000);
  }

  settle(ms) { return this.page.evaluate((n) => window.__still.settle(n), ms); }
  /** Back to the usual combination: a step always starts from there. */
  home() { return this.become(HOME); }
  async size(width, height) {
    if (this.width === width && this.height === height) return;
    [this.width, this.height] = [width, height];
    if (this.cdp) await this.cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    else await this.page.setViewportSize({ width, height });
  }

  async become(v) {
    const patch = {};
    if (v.lang !== this.now.lang) patch.lang = v.lang;
    if (v.theme !== this.now.theme) patch.windowTheme = THEMES[v.theme];
    const [w, h] = SIZES[v.size];
    const resized = w !== this.width || h !== this.height;
    await this.size(w, h);
    // Colours alone move nothing, so there is nothing to wait for.
    const onlyColours = !resized && !patch.lang;
    if (Object.keys(patch).length || resized) {
      await this.page.evaluate(async ([p, quick]) => {
        if (Object.keys(p).length) window.__desk.setPrefs(p);
        if (quick) await window.__still.turns(3); else await window.__still.settle(100);
      }, [patch, onlyColours]);
    }
    this.now = { ...v };
  }

  async picture() {
    if (!this.cdp) return this.page.screenshot({ type: "png" });
    const { data } = await this.cdp.send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true });
    return Buffer.from(data, "base64");
  }

  /** What is drawn in parts, a long page or a page inside the page, can be caught half done: until two pictures agree. */
  async finished() {
    let last = await this.picture();
    for (let i = 0; i < 8; i++) {
      const next = await this.picture();
      if (next.equals(last)) break;
      last = next;
    }
    return last;
  }

  /** Takes the state as it is now, in every combination, and comes back to the usual one. */
  async shot(name, { variants = this.scene.variants ?? this.out.variants, tall = this.scene.tall } = {}) {
    const state = `${this.scene.id} / ${name}`;
    if (this.out.has(state)) throw new Error(`two pictures are called "${state}"`);
    this.out.state(state, this.scene);
    for (const v of variants) {
      this.doing = `${name} (${variantName(v)})`;
      await this.become(v);
      if (this.hovered) await this.page.mouse.move(...this.hovered);
      let long = false;
      if (tall) {
        const more = await this.page.evaluate(() => window.__pointer.hiddenBelow());
        if (more) {
          await this.size(this.width, Math.min(TALLEST, this.height + more));
          await this.settle(50);
          long = true;
        }
      }
      this.out.picture(state, variantName(v), await (long || this.page.frames().length > 1 ? this.finished() : this.picture()));
      this.taken++;
      if (tall) await this.size(this.width, SIZES[v.size][1]);
    }
    const errors = await this.page.evaluate(() => window.__still.errors.splice(0));
    if (errors.length) this.out.errors(state, errors);
  }

  /** One state of a scene: what cannot be reached is written down, and the scene goes on with the next one. */
  async part(name, act) {
    this.doing = `the way to ${name}`;
    try { await act(); } catch (e) {
      this.out.failed(`${this.scene.id} / ${name}`, this.scene, String(e?.message ?? e).split("\n")[0]);
      return false;
    }
    await this.shot(name);
    return true;
  }

  async click(target, { nth = 0, wait = 600, button = "left", count = 1 } = {}) {
    await this.home();
    const spot = await this.page.evaluate(([t, n]) => window.__pointer.find(t, n), [target, nth]);
    if (spot.error) throw new Error(spot.error);
    await this.page.mouse.click(spot.x, spot.y, { button, clickCount: count });
    // Away from everything, or what is under the pointer would look different.
    await this.page.mouse.move(0, 0);
    this.hovered = null;
    await this.settle(wait);
  }
  async hover(target, { nth = 0, wait = 600 } = {}) {
    await this.home();
    const spot = await this.page.evaluate(([t, n]) => window.__pointer.find(t, n), [target, nth]);
    if (spot.error) throw new Error(spot.error);
    this.hovered = [spot.x, spot.y];
    await this.page.mouse.move(spot.x, spot.y);
    await this.settle(wait);
  }
  async type(target, text, { wait = 300 } = {}) {
    await this.home();
    const bad = await this.page.evaluate((t) => window.__pointer.focus(t), target);
    if (bad) throw new Error(bad.error);
    await this.page.keyboard.insertText(text);
    await this.settle(wait);
  }
  /** Writes where the text cursor is already. */
  async typeHere(text, { wait = 300 } = {}) { await this.home(); await this.page.keyboard.insertText(text); await this.settle(wait); }
  async clear(target, { wait = 300 } = {}) {
    await this.home();
    const bad = await this.page.evaluate((t) => window.__pointer.focus(t), target);
    if (bad) throw new Error(bad.error);
    await this.page.keyboard.press("Meta+a");
    await this.page.keyboard.press("Backspace");
    await this.settle(wait);
  }
  /** A shortcut of Desk by its name in src/lib/keys.ts. */
  shortcut(id) { return this.key({ account: "Meta+Shift+a", run: "Meta+u" }[id]); }
  async key(keys, { wait = 600 } = {}) { await this.home(); await this.page.keyboard.press(keys); await this.settle(wait); }
  async go(at, { wait = 1000 } = {}) { await this.home(); await this.page.evaluate((h) => { window.location.hash = h; }, at); await this.settle(wait); }
  async say(chat, events, { wait = 300 } = {}) { await this.home(); await this.page.evaluate(([c, e]) => window.__desk.say(c, e), [chat, events]); await this.settle(wait); }
  /** An agent calls: what `call://incoming` brings. */
  async ring(call) { await this.home(); await this.page.evaluate((c) => window.__desk.api.voiceCallStart(c), call); await this.settle(600); }
  /** Lets the clock of the page run, e.g. until a scripted answer is over. */
  async pass(ms) { await this.home(); await this.settle(ms); }
}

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
  const work = (async () => { await stage.open(scene); await scene.run(stage); })();
  work.catch(() => {});
  try { await Promise.race([work, late]); } finally { clearTimeout(timer); }
}

/** Runs `scenes` on `pages` pages at once and gives back what was seen. */
export async function shoot({ dir, scenes, pages = 4, variants = usualVariants(), browser: kind = "chrome", images, patience = PATIENCE }) {
  const began = performance.now();
  const states = {};
  const problems = [];
  const errors = [];
  let count = 0;
  let writing = Promise.resolve();
  fs.mkdirSync(images, { recursive: true });
  const out = {
    variants,
    has: (state) => state in states,
    state: (state, scene) => { states[state] = { scene: scene.id, kind: scene.kind, group: scene.group, screen: scene.screen, pictures: {} }; },
    failed(state, scene, why) {
      if (state in states) throw new Error(`two states are called "${state}"`);
      states[state] = { scene: scene.id, kind: scene.kind, group: scene.group, screen: scene.screen, pictures: {}, failed: why };
    },
    picture(state, variant, png) {
      count++;
      const hash = crypto.createHash("sha1").update(png).digest("hex");
      states[state].pictures[variant] = hash;
      const file = path.join(images, `${hash}.png`);
      writing = writing.then(() => fs.promises.writeFile(file, png, { flag: "wx" }).catch((e) => { if (e.code !== "EEXIST") throw e; }));
    },
    errors: (state, list) => errors.push(...list.map((text) => ({ state, text: text.split("\n")[0] }))),
  };
  const server = await serve(dir);
  const browser = await openBrowser(kind);
  let closed = false;
  const gone = () => new Error("przeglądarka zamknęła się w trakcie (ktoś ją zatrzymał albo zabrakło pamięci); uruchom jeszcze raz");
  browser.on("disconnected", () => { closed = true; });
  const times = [];
  try {
    // The long ones first, so no page ends up alone with one of them.
    const queue = [...scenes].sort((a, b) => (b.weight ?? 1) - (a.weight ?? 1));
    await Promise.all(Array.from({ length: Math.min(pages, queue.length) }, async () => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "pl-PL", timezoneId: "Europe/Warsaw", deviceScaleFactor: 1, reducedMotion: "no-preference" });
      context.setDefaultTimeout(PATIENCE);
      await context.addInitScript({ path: STILL });
      const enter = async () => {
        const page = await context.newPage();
        return new Stage(page, kind === "webkit" ? null : await context.newCDPSession(page), server.url, out);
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
          stage = await enter();
          await old.close().catch(() => {});
        }
        const spent = performance.now() - t;
        times.push({ scene: scene.id, ms: Math.round(spent), pictures: stage.taken });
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
  return { states: sorted, problems, errors, pictures: count, seconds: (performance.now() - began) / 1000, times: times.sort((a, b) => b.ms - a.ms), browser: browser.version() };
}
