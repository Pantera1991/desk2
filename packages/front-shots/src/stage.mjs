// One page: it opens a scene, goes through its steps, and takes a picture of a state in every variant.
import fs from "node:fs";
import { nameOf, partsOf } from "./project.mjs";

const file = (name) => fs.readFileSync(new URL(name, import.meta.url), "utf8");
/** The tallest picture of a long page. */
const TALLEST = 5000;
/** How long the clock of the page runs after a step, in ms, when the step does not say. */
const WAIT = { open: 1000, click: 600, hover: 600, type: 300, clear: 300, key: 600, call: 300 };

/** What every page gets before its own scripts: the clock that stands, no animations, and the hand of the scenes. */
export const scripts = ({ clock }) => [
  `window.__shots = ${JSON.stringify({ now: clock.now, css: file("still.css") })};`,
  file("still.js"),
  file("pointer.js"),
].join("\n");

export class Stage {
  /** `out` takes what is seen; `inspect` is `{ script, call }`, see `look`. */
  constructor({ page, cdp, url, project, variants, out, inspect }) {
    Object.assign(this, { page, cdp, url, project, variants, out, inspect, now: project.home, number: 0, hovered: null, taken: 0 });
  }

  async open(scene) {
    const { project } = this;
    this.scene = scene;
    this.doing = "opening the page";
    this.hovered = null;
    this.ready = false;
    this.now = project.home;
    for (const [, , value] of partsOf(project.home, project)) {
      if (value.window) await this.size(...value.window);
      if (value.scheme) await this.page.emulateMedia({ colorScheme: value.scheme });
    }
    await this.keep({ ...project.storage, ...scene.storage });
    await this.page.goto(this.address(scene.at ?? "/"), { waitUntil: "load" });
    if (project.handle) await this.page.evaluate(([handle, setup]) => window[handle].start?.(setup), [project.handle, scene.setup ?? {}]);
    await this.settle(WAIT.open);
  }

  /** The number makes each address new: a page whose address only has another `#` would not load again. */
  address(at) {
    const n = `n=${++this.number}`;
    if (this.project.routes === "path") return `${this.url}${at}${at.includes("?") ? "&" : "?"}${n}`;
    return `${this.url}${this.project.entry}?${n}#${at}`;
  }

  /** What the next page finds in localStorage, before any script of its own. */
  async keep(storage) {
    const source = `try { localStorage.clear(); sessionStorage.clear(); for (const [k, v] of Object.entries(${JSON.stringify(storage)})) localStorage.setItem(k, v); } catch {}`;
    if (!this.cdp) { await this.page.addInitScript({ content: source }); return; }
    // Without this Chrome takes the script and never runs it.
    if (!this.kept) await this.cdp.send("Page.enable");
    else await this.cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: this.kept });
    this.kept = (await this.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source })).identifier;
  }

  settle(ms) { return this.page.evaluate((n) => window.__still.settle(n), ms); }

  async size(width, height) {
    if (this.width === width && this.height === height) return;
    [this.width, this.height] = [width, height];
    if (this.cdp) await this.cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    else await this.page.setViewportSize({ width, height });
  }

  /** Shows the state in another variant. */
  async become(variant) {
    const [is, was] = [partsOf(variant, this.project), partsOf(this.now, this.project)];
    const other = is.filter(([, value], i) => value !== was[i][1]);
    let moves = other.some(([axis]) => !axis.still);
    const calls = [];
    const attributes = {};
    for (const [, , value] of is) if (value.window) {
      const [w, h] = value.window;
      if (w !== this.width || h !== this.height) moves = true;
      await this.size(w, h);
    }
    for (const [, , value] of other) {
      if (value.scheme) await this.page.emulateMedia({ colorScheme: value.scheme });
      if (value.html) Object.assign(attributes, value.html);
      if (value.call) calls.push(value.call);
    }
    this.now = variant;
    if (!other.length && !moves) return;
    await this.page.evaluate(async ([handle, list, html, quick]) => {
      for (const [name, value] of Object.entries(html)) document.documentElement.setAttribute(name, value);
      for (const [name, ...args] of list) await window[handle][name](...args);
      // Colours alone move nothing, so there is nothing to wait for.
      if (quick) await window.__still.turns(3); else await window.__still.settle(100);
    }, [this.project.handle, calls, attributes, !moves]);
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

  /**
   * Another module may look at the page right after its picture, e.g. for cut text. `script` is put into the page once,
   * `call` is an expression that gives the result, also as a promise. The result stands in the list next to the picture.
   */
  async look() {
    const began = performance.now();
    if (!this.ready) await this.page.evaluate(this.inspect.script);
    this.ready = true;
    const found = await this.page.evaluate(this.inspect.call);
    this.out.looked(performance.now() - began);
    return found;
  }

  /** Takes the state as it is now in every variant. The last one is the variant that the steps run in. */
  async shot(name) {
    const { scene } = this;
    const state = `${scene.id} / ${name}`;
    this.out.state(state, scene);
    for (const variant of this.variants) {
      this.doing = `${name} (${nameOf(variant, this.project)})`;
      await this.become(variant);
      if (this.hovered) await this.page.mouse.move(...this.hovered);
      const { height } = this;
      if (scene.tall) {
        const more = await this.page.evaluate(() => window.__pointer.hiddenBelow());
        if (more) {
          await this.size(this.width, Math.min(TALLEST, height + more));
          await this.settle(50);
        }
      }
      const long = this.height !== height;
      this.out.picture(state, variant, await (long || this.page.frames().length > 1 ? this.finished() : this.picture()));
      if (this.inspect) this.out.found(state, variant, await this.look());
      this.taken++;
      await this.size(this.width, height);
    }
    const errors = await this.page.evaluate(() => window.__still.errors.splice(0));
    if (errors.length) this.out.errors(state, errors);
  }

  /** A state that cannot be reached is written down with the reason. */
  async state({ name, steps = [] }) {
    this.doing = `the way to ${name}`;
    try { for (const step of steps) await this.step(step); } catch (e) {
      this.out.failed(`${this.scene.id} / ${name}`, this.scene, String(e?.message ?? e).split("\n")[0]);
      return false;
    }
    await this.shot(name);
    return true;
  }

  async play(scene) {
    await this.open(scene);
    for (const step of scene.before ?? []) await this.step(step);
    // After a step that cannot be done the rest of a path would show something else.
    for (const state of scene.states) if (!(await this.state(state)) && scene.chain) return;
  }

  async step({ act, target, value, nth = 0, button = "left", wait = WAIT[act] }) {
    const { page } = this;
    await this.become(this.project.home);
    const spot = async () => {
      const found = await page.evaluate(([t, n]) => window.__pointer.find(t, n), [target, nth]);
      if (found.error) throw new Error(found.error);
      return found;
    };
    const focus = async () => {
      const bad = await page.evaluate(([t, n]) => window.__pointer.focus(t, n), [target, nth]);
      if (bad) throw new Error(bad.error);
    };
    if (act === "open") {
      if (this.project.routes === "path") await page.goto(this.address(target), { waitUntil: "load" });
      else await page.evaluate((h) => { window.location.hash = h; }, target);
      this.ready &&= this.project.routes !== "path";
    } else if (act === "click") {
      const { x, y } = await spot();
      await page.mouse.click(x, y, { button });
      // Away from everything, or what is under the pointer would look different.
      await page.mouse.move(0, 0);
      this.hovered = null;
    } else if (act === "hover") {
      const { x, y } = await spot();
      this.hovered = [x, y];
      await page.mouse.move(x, y);
    } else if (act === "type") {
      // Without a target it writes where the text cursor is already.
      if (target) await focus();
      await page.keyboard.insertText(value);
    } else if (act === "clear") {
      await focus();
      await page.keyboard.press("Meta+a");
      await page.keyboard.press("Backspace");
    } else if (act === "key") await page.keyboard.press(value);
    else if (act === "call") await page.evaluate(([handle, name, args]) => window[handle][name](...args), [this.project.handle, target, value ?? []]);
    else if (act !== "wait") throw new Error(`there is no step "${act}"`);
    await this.settle(act === "wait" ? value : wait);
  }
}
