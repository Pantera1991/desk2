// Runs in the frame before the app: the clock of the made-up day, and the hand that leads to the scene.
(() => {
  const S = window.__scene;
  // Nothing leaves the mockup: the app would tell its server of notifications about this phone.
  window.fetch = () => Promise.reject(new TypeError("no network in the mockup"));
  for (const name of ["XMLHttpRequest", "WebSocket", "EventSource"]) window[name] = class { constructor() { throw new TypeError("no network in the mockup"); } };
  navigator.sendBeacon = () => false;
  const Real = Date, shift = new Real(2026, 11, 28, 10, 44).getTime() - Real.now();
  Date = class extends Real { constructor(...a) { a.length ? super(...a) : super(Real.now() + shift); } static now() { return Real.now() + shift; } };
  if (!crypto.randomUUID) crypto.randomUUID = () => "10000000-1000-4000-8000-100000000000";
  const seen = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const nameOf = (el) => (el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.innerText || "").replace(/\s+/g, " ").trim();
  const all = () => [...document.querySelectorAll("[data-press], [role=button], [role=tab], [role=switch], [role=radio], button, input, textarea")].filter((el) => seen(el) && el.getAttribute("aria-disabled") !== "true");
  /** "Name", "Name*" (only its beginning), "~part"; the last one on the screen wins with "!" in front: a sheet lies over the rest. */
  const find = (want) => {
    let list = all(); if (want[0] === "!") { list.reverse(); want = want.slice(1); }
    if (want[0] === "~") return list.find((el) => nameOf(el).includes(want.slice(1)));
    if (want.endsWith("*")) return list.find((el) => nameOf(el).startsWith(want.slice(0, -1)));
    return list.find((el) => nameOf(el) === want);
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms = 6000) => { const end = Real.now() + ms; for (;;) { const got = fn(); if (got || Real.now() > end) return got; await wait(30); } };
  /** A button that has just been switched on hears a press only after the next drawing. */
  const press = async (el) => { await wait(120); el.click(); };
  const tell = (more) => parent.postMessage({ phone: S.id, version: S.version, frame: S.frame, ...more }, "*");
  const steps = async () => {
    const missed = [];
    await until(() => all().length > 2);
    for (const step of S.steps ?? []) {
      if (typeof step === "number") await wait(step);
      else if (step.type !== undefined) { const el = await until(() => (step.into.any ?? [step.into]).map(find).find(Boolean)); if (!el) { missed.push(step.into); continue; } el.focus(); if (document.activeElement !== el) window.__phone.setKeyboard(S.keyboard); // a page inside of a page may not take the cursor
        const set = Object.getOwnPropertyDescriptor(el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value").set; set.call(el, step.type); el.dispatchEvent(new Event("input", { bubbles: true })); }
      else if (step.focus) { const el = await until(() => find(step.focus)); el ? el.focus() : missed.push(step.focus); }
      else if (step.emit) window.__phone.emit(step.emit, step.with);
      else if (step.scroll !== undefined) { const areas = [...document.querySelectorAll("div")].filter((d) => seen(d) && d.scrollHeight > d.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(d).overflowY)); const a = areas[areas.length - 1]; if (a) a.scrollTop = step.scroll < 0 ? a.scrollHeight : step.scroll; }
      else { const el = await until(() => (typeof step === "string" ? find(step) : step.any.map(find).find(Boolean))); if (!el) { missed.push(typeof step === "string" ? step : step.any.join(" | ")); continue; } await press(el); }
      await wait(60);
    }
    await wait(S.still && !document.querySelector('[aria-label="Zezwól"], [aria-label="Odpowiedz"], [aria-label="Tylko kółka"]') ? 300 : 800);
    tell({ ready: true, missed });
  };
  addEventListener("message", (e) => { if (e.data?.back) window.__phone?.goBack(); });
  addEventListener("error", (e) => tell({ error: String(e.message) }));
  addEventListener("unhandledrejection", (e) => tell({ error: String(e.reason?.message ?? e.reason) }));
  window.__hand = { all, nameOf, find, seen };
  addEventListener("DOMContentLoaded", () => void steps());
})();
