// Runs in the page before anything else: a clock that stands until it is told to move, the same "random" numbers
// every time, and nothing left from the visit before. Plain JavaScript: it is given to the browser as text.
(() => {
  const START = Date.UTC(2026, 9, 14, 8, 30); // Wednesday 14 October 2026, 10:30 in Warsaw
  const RealDate = Date;
  const real = {
    raf: window.requestAnimationFrame.bind(window),
    setTimeout: window.setTimeout.bind(window),
    now: performance.now.bind(performance),
  };
  let now = 0;

  // Each scene starts as a fresh installation, with what the scene wants to find there (`?s=`).
  try {
    localStorage.clear();
    sessionStorage.clear();
    const kept = JSON.parse(new URLSearchParams(location.search).get("s") ?? "{}");
    for (const [key, value] of Object.entries(kept)) localStorage.setItem(key, value);
  } catch { /* a sandboxed frame has no storage */ }

  // --- time ---
  let nextId = 1;
  const timers = new Map();
  const add = (fn, ms, args, every, frame = false) => {
    const id = nextId++;
    timers.set(id, { id, at: now + Math.max(every ? 1 : 0, Number(ms) || 0), fn, args, every, frame });
    return id;
  };
  const drop = (id) => { timers.delete(Number(id)); };
  window.setTimeout = (fn, ms, ...args) => add(fn, ms, args, null);
  window.setInterval = (fn, ms, ...args) => add(fn, ms, args, Math.max(1, Number(ms) || 0));
  window.clearTimeout = window.clearInterval = window.cancelAnimationFrame = window.cancelIdleCallback = drop;
  window.requestAnimationFrame = (fn) => add(fn, 16 - (now % 16), [], null, true);
  window.requestIdleCallback = (fn) => add(() => fn({ didTimeout: false, timeRemaining: () => 10 }), 1, [], null);
  performance.now = () => now;
  // eslint-disable-next-line no-global-assign
  Date = class extends RealDate {
    constructor(...args) { args.length ? super(...args) : super(START + now); }
    static now() { return START + Math.floor(now); }
  };

  // --- chance ---
  let seed = 0x2f6e2b1;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  Math.random = random;
  Crypto.prototype.getRandomValues = function (array) {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(random() * 256);
    return array;
  };
  Crypto.prototype.randomUUID = function () {
    const hex = Array.from(this.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;
  };

  // --- getting still ---
  const channel = new MessageChannel();
  const waiting = [];
  channel.port1.onmessage = () => waiting.shift()?.();
  /** One turn of the browser's own loop: React's work, answered promises and messages are done after a few. */
  const turn = () => new Promise((done) => { waiting.push(done); channel.port2.postMessage(0); });
  const turns = async (n) => { for (let i = 0; i < n; i++) await turn(); };
  const frame = () => new Promise((done) => real.raf(() => done()));

  let changes = 0;
  const unloaded = new Set();
  /** A page inside the page tells once that it is loaded, so it is listened to from the moment it is there. */
  const expect = (frame) => {
    // An empty one is there at once and tells nothing.
    if (unloaded.has(frame) || !frame.hasAttribute("src") && !frame.hasAttribute("srcdoc")) return;
    unloaded.add(frame);
    frame.addEventListener("load", () => unloaded.delete(frame), { once: true });
  };
  const watch = () => new MutationObserver((list) => {
    changes++;
    for (const { addedNodes } of list) for (const node of addedNodes) {
      if (node.nodeType !== 1) continue;
      if (node.localName === "iframe") expect(node); else for (const frame of node.getElementsByTagName("iframe")) expect(frame);
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  watch();

  /**
   * Pictures, letters and pages inside the page load for real, so they are waited for. What loads only when it is scrolled
   * to may never come, and gets a second.
   */
  const hopeless = new WeakSet();
  const loaded = async () => {
    const began = real.now();
    const wanted = (e) => !hopeless.has(e) && !(e.loading === "lazy" && real.now() - began > 1000);
    const busy = () => [...[...document.images].filter((i) => !i.complete), ...[...unloaded].filter((f) => f.isConnected)].filter(wanted);
    while (busy().length || document.fonts.status === "loading") {
      if (real.now() - began > 10_000) {
        // Told once, and not waited for again.
        for (const e of busy()) { hopeless.add(e); errors.push(`not loaded in 10 s: ${e.outerHTML.slice(0, 120)}`); }
        break;
      }
      await new Promise((done) => real.setTimeout(done, 4));
    }
  };

  /** Moves the clock and runs what is due on the way, in its order. */
  const advance = async (ms) => {
    const end = now + ms;
    for (let guard = 0; guard < 5000; guard++) {
      let next = null;
      for (const t of timers.values()) if (t.at <= end && (!next || t.at < next.at || (t.at === next.at && t.id < next.id))) next = t;
      if (!next) break;
      now = Math.max(now, next.at);
      // Everything due at the same moment runs together, as in a browser.
      const due = [...timers.values()].filter((t) => t.at <= now).sort((a, b) => a.at - b.at || a.id - b.id);
      for (const t of due) {
        if (!timers.has(t.id)) continue;
        if (t.every) t.at = now + t.every; else timers.delete(t.id);
        try { typeof t.fn === "function" && t.fn(...(t.frame ? [now] : t.args)); } catch (e) { errors.push(String(e?.stack ?? e)); }
      }
      await turns(2);
    }
    now = end;
  };

  const errors = [];
  window.addEventListener("error", (e) => { if (!/ResizeObserver loop/.test(e.message)) errors.push(`${e.message} (${e.filename}:${e.lineno})`); });
  window.addEventListener("unhandledrejection", (e) => errors.push(`unhandled: ${String(e.reason?.stack ?? e.reason)}`));

  const ROUNDS = 12;
  const ROUND = 32;
  /**
   * The page does all it has to do within `ms` of its own time, and then stands. How many rounds that takes depends on
   * how busy the computer is, so the clock always ends at the same moment: a counter on the screen shows the same second.
   */
  let doing = "nothing";
  const settle = async (ms = 600) => {
    doing = "the clock";
    await turns(4);
    await advance(ms);
    const end = now + ROUNDS * ROUND;
    for (let round = 0; round < ROUNDS; round++) {
      const before = changes;
      doing = "pictures and pages inside to load";
      await loaded();
      doing = "a frame to be drawn";
      await frame(); // sizes are measured (ResizeObserver) only when a frame is drawn
      doing = "the clock";
      await turns(3);
      await advance(ROUND);
      if (changes === before) break;
    }
    if (now < end) {
      const before = changes;
      await advance(end - now);
      if (changes !== before) { doing = "the last frame to be drawn"; await frame(); await turns(3); }
    }
    doing = "nothing";
  };

  window.__still = { doing: () => doing, settle, advance, turns, frame, errors, now: () => now, timers: () => timers.size };
})();
