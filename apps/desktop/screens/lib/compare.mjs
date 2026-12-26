// Says what differs between two lists of pictures. First by their hashes; only pictures with different ones are opened.
import fs from "node:fs";
import path from "node:path";
import { openBrowser } from "./shoot.mjs";
import { serve } from "./server.mjs";

/** Runs in the browser: the places that differ, as boxes, and a mark of each that is the same for the same change elsewhere. */
async function look([before, after]) {
  const CELL = 12;
  const load = async (hash) => {
    const bitmap = await createImageBitmap(await (await fetch(`/${hash}.png`)).blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0);
    return { w: bitmap.width, h: bitmap.height, px: new Uint32Array(context.getImageData(0, 0, bitmap.width, bitmap.height).data.buffer) };
  };
  const [a, b] = await Promise.all([load(before), load(after)]);
  const w = Math.max(a.w, b.w);
  const h = Math.max(a.h, b.h);
  const cols = Math.ceil(w / CELL);
  const rows = Math.ceil(h / CELL);
  const cells = new Uint8Array(cols * rows);
  const at = (img, x, y) => (x < img.w && y < img.h ? img.px[y * img.w + x] : 0);
  // A shadow over a wider layer is rounded the other way in places. Nobody sees one or two steps of 255.
  const UNSEEN = 2;
  const same = (p, q) => {
    if (p === q) return true;
    for (let shift = 0; shift < 32; shift += 8) if (Math.abs(((p >>> shift) & 255) - ((q >>> shift) & 255)) > UNSEEN) return false;
    return true;
  };
  let pixels = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!same(at(a, x, y), at(b, x, y))) { pixels++; cells[((y / CELL) | 0) * cols + ((x / CELL) | 0)] = 1; }
  }
  // Cells that touch, or have one empty cell between them, are one place.
  const boxes = [];
  const REACH = 2;
  for (let start = 0; start < cells.length; start++) {
    if (cells[start] !== 1) continue;
    let [x0, y0, x1, y1] = [cols, rows, 0, 0];
    const todo = [start];
    cells[start] = 2;
    while (todo.length) {
      const c = todo.pop();
      const cx = c % cols;
      const cy = (c / cols) | 0;
      x0 = Math.min(x0, cx); x1 = Math.max(x1, cx); y0 = Math.min(y0, cy); y1 = Math.max(y1, cy);
      for (let dy = -REACH; dy <= REACH; dy++) for (let dx = -REACH; dx <= REACH; dx++) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        if (cells[ny * cols + nx] === 1) { cells[ny * cols + nx] = 2; todo.push(ny * cols + nx); }
      }
    }
    const box = { x: x0 * CELL, y: y0 * CELL, w: Math.min(w, (x1 + 1) * CELL) - x0 * CELL, h: Math.min(h, (y1 + 1) * CELL) - y0 * CELL };
    // Only the pixels that changed: what stands around them may be different on another screen.
    let mark = 2166136261;
    for (let y = box.y; y < box.y + box.h; y++) for (let x = box.x; x < box.x + box.w; x++) {
      const [p, q] = [at(a, x, y), at(b, x, y)];
      if (!same(p, q)) for (const n of [x - box.x, y - box.y, p, q]) mark = Math.imul(mark ^ n, 16777619);
    }
    boxes.push({ ...box, mark: `${box.x},${box.y},${box.w},${box.h},${mark >>> 0}` });
  }
  return { w, h, pixels, boxes };
}

/** Up to `pages` pages do the work of `jobs` together. */
export async function inBrowser(dir, jobs, work, pages = 4) {
  if (!jobs.length) return;
  const server = await serve(dir);
  const browser = await openBrowser();
  try {
    const queue = [...jobs];
    await Promise.all(Array.from({ length: Math.min(pages, queue.length) }, async () => {
      const page = await browser.newPage();
      await page.goto(`${server.url}/blank`);
      for (let job = queue.shift(); job; job = queue.shift()) await work(page, job);
    }));
  } finally {
    await browser.close();
    server.close();
  }
}

/** `a` and `b`: what `shoot` gave. Every state that is not the same on both sides, and for each picture where it differs. */
export async function compare(a, b, images) {
  const began = performance.now();
  const pairs = new Map();
  const states = [];
  // What a scene that was cut short did not reach says nothing about the page.
  const cut = new Set([...a.problems, ...b.problems].map((p) => p.scene));
  for (const name of [...new Set([...Object.keys(a.states), ...Object.keys(b.states)])].sort()) {
    const [one, two] = [a.states[name], b.states[name]];
    const [was, is] = [one && !one.failed, two && !two.failed];
    const about = { name, ...(({ scene, screen, group, kind }) => ({ scene, screen, group, kind }))(two ?? one) };
    if (cut.has(about.scene) && !(one && two)) continue;
    if (!was && !is) states.push({ ...about, change: "never", why: two?.failed ?? one?.failed });
    else if (!was) states.push({ ...about, change: "new", pictures: two.pictures, why: one?.failed });
    else if (!is) states.push({ ...about, change: "gone", pictures: one.pictures, why: two?.failed });
    else {
      const variants = Object.keys(two.pictures).filter((v) => one.pictures[v] && one.pictures[v] !== two.pictures[v]);
      if (!variants.length) continue;
      const seen = variants.map((variant) => {
        const key = `${one.pictures[variant]} ${two.pictures[variant]}`;
        if (!pairs.has(key)) pairs.set(key, { before: one.pictures[variant], after: two.pictures[variant] });
        return { variant, pair: pairs.get(key) };
      });
      states.push({ ...about, change: "changed", seen, of: Object.keys(two.pictures).length });
    }
  }
  await inBrowser(images, [...pairs.values()], async (page, pair) => { Object.assign(pair, await page.evaluate(look, [pair.before, pair.after])); });

  for (const state of states) if (state.seen) state.seen = state.seen.filter(({ pair }) => pair.pixels);
  const seen = states.filter((s) => !s.seen || s.seen.length);

  // The same change often shows on many screens, e.g. one more button at the edge of the window. It is described once.
  const first = new Map();
  for (const state of seen.filter((s) => s.change === "changed")) {
    const marks = state.seen.flatMap(({ variant, pair }) => pair.boxes.map((box) => `${variant} ${box.mark}`));
    const news = marks.filter((m) => !first.has(m));
    if (!news.length) state.like = first.get(marks[0]);
    else for (const m of news) first.set(m, state.name);
    for (const one of state.seen) one.news = one.pair.boxes.filter((box) => first.get(`${one.variant} ${box.mark}`) === state.name);
  }
  const known = (list) => new Set(list.map((e) => `${e.state}\0${e.text}`));
  const old = known(a.errors);
  return {
    states: seen,
    errors: b.errors.filter((e) => !old.has(`${e.state}\0${e.text}`)),
    problems: [...a.problems.map((p) => ({ ...p, side: "przed" })), ...b.problems.map((p) => ({ ...p, side: "po" }))],
    seconds: (performance.now() - began) / 1000,
    all: Object.keys(b.states).length,
  };
}

/** The scenes with something in `found` that a second look can take back. */
export const doubtful = (found) => [...new Set([...found.states.filter((s) => s.change === "changed" || s.why), ...found.problems].map((s) => s.scene))];

/**
 * A busy computer sometimes gives a picture that is not finished: a blurred line, a missing card. So the scenes with
 * differences are photographed again on both sides. What looked the same at least once is the same, and a step that
 * could be done once can be done. Changes `a` and `b`; `a2` and `b2` are the second look.
 */
export function agree(a, b, a2, b2) {
  for (const [first, second] of [[a, a2], [b, b2]]) {
    first.problems = first.problems.filter((p) => second.problems.some((q) => q.scene === p.scene));
    for (const [name, s] of Object.entries(second.states)) if (!s.failed && (first.states[name]?.failed ?? true)) first.states[name] = s;
  }
  for (const [name, one] of Object.entries(a.states)) {
    const two = b.states[name];
    if (!two) continue;
    for (const [variant, was] of Object.entries(one.pictures)) {
      const after = [two.pictures[variant], b2.states[name]?.pictures[variant]].filter(Boolean);
      const shared = [was, a2.states[name]?.pictures[variant]].find((hash) => hash && after.includes(hash));
      if (shared) one.pictures[variant] = two.pictures[variant] = shared;
    }
  }
}

/** One picture for an agent or a pull request: before, after and the difference side by side, cut to what changed. */
export async function strips(found, images, dir) {
  const jobs = [];
  let number = 0;
  for (const state of found.states) {
    if (state.change !== "changed" || state.like) continue;
    state.number = ++number;
    // The picture with the most that is new; the usual window when it says as much as the others.
    state.best = [...state.seen].sort((x, y) => y.news.length - x.news.length || x.pair.w - y.pair.w)[0];
    state.strip = `${String(number).padStart(3, "0")}.png`;
    jobs.push(state);
  }
  fs.mkdirSync(dir, { recursive: true });
  await inBrowser(images, jobs, async (page, state) => {
    const { pair, news } = state.best;
    const data = await page.evaluate(async ([before, after, boxes, W, H]) => {
      const load = async (hash) => createImageBitmap(await (await fetch(`/${hash}.png`)).blob());
      const [a, b] = await Promise.all([load(before), load(after)]);
      const pad = 48;
      const x0 = Math.max(0, Math.min(...boxes.map((r) => r.x)) - pad);
      const y0 = Math.max(0, Math.min(...boxes.map((r) => r.y)) - pad);
      const w = Math.min(W, Math.max(...boxes.map((r) => r.x + r.w)) + pad) - x0;
      const h = Math.min(H, Math.max(...boxes.map((r) => r.y + r.h)) + pad) - y0;
      const side = w <= h * 2.2;
      const gap = 16;
      const canvas = new OffscreenCanvas(side ? w * 3 + gap * 2 : w, side ? h : h * 3 + gap * 2);
      const c = canvas.getContext("2d");
      c.fillStyle = "#d946ef";
      c.fillRect(0, 0, canvas.width, canvas.height);
      const spot = (i) => (side ? [(w + gap) * i, 0] : [0, (h + gap) * i]);
      const put = (img, i) => { const [x, y] = spot(i); c.save(); c.beginPath(); c.rect(x, y, w, h); c.clip(); c.drawImage(img, x - x0, y - y0); c.restore(); };
      for (const i of [0, 1, 2]) { const [x, y] = spot(i); c.fillStyle = "#000"; c.fillRect(x, y, w, h); }
      put(a, 0); put(b, 1); put(a, 2);
      c.globalCompositeOperation = "difference";
      put(b, 2);
      c.globalCompositeOperation = "source-over";
      const [dx, dy] = spot(2);
      c.strokeStyle = "#f43f5e";
      c.lineWidth = 2;
      for (const r of boxes) c.strokeRect(dx + r.x - x0, dy + r.y - y0, r.w, r.h);
      const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
      let text = "";
      for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
      return btoa(text);
    }, [pair.before, pair.after, news.length ? news : pair.boxes, pair.w, pair.h]);
    fs.writeFileSync(path.join(dir, state.strip), Buffer.from(data, "base64"));
  });
}
