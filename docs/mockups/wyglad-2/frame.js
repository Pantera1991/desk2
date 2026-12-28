// Runs in the frame before Desk: what the page would get from an address of its own, then the scene that was asked for.
(() => {
  const S = window.__scene;
  // Storage: the page has no origin, so it gets one that lives as long as the frame.
  const box = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => void m.set(k, String(v)), removeItem: (k) => void m.delete(k), clear: () => m.clear(), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };
  for (const name of ["localStorage", "sessionStorage"]) Object.defineProperty(window, name, { value: box(), configurable: true });
  localStorage.setItem("desk2.prefs", JSON.stringify({ lang: "pl", windowTheme: S.theme }));
  // The address.
  let hash = "#" + S.at, history = null;
  window.__place = {
    get hash() { return history ? "#" + history.location.href : hash; },
    set hash(v) { const to = String(v).replace(/^#/, ""); if (history) history.push(to); else hash = "#" + to; },
    use(h) { history = h; h.subscribe(() => window.dispatchEvent(new Event("hashchange"))); return h; },
  };
  // The demo data belong to one morning: the clock starts then and goes on.
  const Real = Date, shift = Real.parse("2026-10-14T08:30:00Z") - Real.now();
  Date = class extends Real { constructor(...a) { a.length ? super(...a) : super(Real.now() + shift); } static now() { return Real.now() + shift; } };
  if (!crypto.randomUUID) crypto.randomUUID = () => "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (+c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (+c / 4)))).toString(16));
  try { Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => {}, readText: async () => "" }, configurable: true }); } catch {}
  const open = window.open; window.open = () => null; void open;

  const nameOf = (el) => ({ own: (el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("placeholder") || "").trim(), text: (el.innerText ?? "").replace(/\s+/g, " ").trim() });
  const seen = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const find = (target) => {
    if (target.startsWith("css:")) { const [sel, text] = target.slice(4).split(" >> "); return [...document.querySelectorAll(sel)].find((el) => seen(el) && (!text || nameOf(el).text.startsWith(text) || nameOf(el).own.startsWith(text))); }
    const all = [...document.querySelectorAll("button, a, input, textarea, [role=tab], [role=switch]")].filter(seen);
    return all.find((el) => { const n = nameOf(el); return n.own === target || n.text === target; }) ?? all.find((el) => { const n = nameOf(el); return n.own.startsWith(target) || n.text.startsWith(target); });
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms = 6000) => { const end = Real.now() + ms; for (;;) { const got = fn(); if (got || Real.now() > end) return got; await wait(40); } };
  const press = (el, button = 0) => { for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) el.dispatchEvent(new (type[0] === "p" ? PointerEvent : MouseEvent)(type, { bubbles: true, button })); button ? el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button })) : el.click(); };
  const tell = (more) => parent.postMessage({ look: S.id, version: S.version, ...more }, "*");

  addEventListener("message", (e) => { if (e.data?.prefs) window.__desk?.setPrefs(e.data.prefs); if (e.data && "origin" in e.data) marks(e.data.origin); });
  // "Show where a part comes from": a frame and a name over every part of the list, drawn over the page and never in it.
  let layer = null, timer = 0;
  const marks = (on) => {
    clearInterval(timer);
    layer?.remove(); layer = null;
    if (!on) return;
    layer = document.createElement("div");
    layer.id = "origin"; layer.style.cssText = "position:fixed;inset:0;z-index:99999;pointer-events:none;overflow:hidden";
    document.body.append(layer);
    const draw = () => {
      const taken = [];
      const html = [];
      for (const [set, name, selector] of window.ORIGIN) for (const el of document.querySelectorAll(selector)) {
        const r = el.getBoundingClientRect();
        if (r.width < 8 || r.height < 8 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
        const top = document.elementFromPoint(Math.min(innerWidth - 2, Math.max(1, r.left + r.width / 2)), Math.min(innerHeight - 2, Math.max(1, r.top + Math.min(r.height / 2, 14))));
        if (top && !el.contains(top) && !top.contains(el)) continue;
        const [label, , colour] = window.SETS[set];
        const small = r.width < 90 || r.height < 34;
        const text = small ? label : `${label} · ${name}`;
        const wide = text.length * 5.4 + 8;
        let x = Math.min(Math.max(0, r.left), innerWidth - wide), y = Math.max(0, r.top - 6);
        for (let i = 0; i < 6 && taken.some((t) => x < t[0] + t[2] && x + wide > t[0] && y < t[1] + 12 && y + 12 > t[1]); i++) y += 12;
        taken.push([x, y, wide]);
        html.push(`<i style="position:absolute;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;border:1.5px solid ${colour};border-radius:6px"></i><b style="position:absolute;left:${x}px;top:${y}px;padding:0 4px;border-radius:3px;background:${colour};color:#fff;font:600 9px/12px Inter,sans-serif;white-space:nowrap">${text}</b>`);
      }
      const next = html.join("");
      if (layer && layer.dataset.was !== next) { layer.innerHTML = next; layer.dataset.was = next; }
    };
    draw(); timer = setInterval(draw, 500);
  };
  window.__run = async () => {
    const missed = [];
    try {
      await until(() => window.__desk);
      await window.__desk.start({ answers: S.answers ?? {}, chats: S.chats !== false });
      await until(() => document.querySelector(".app2 .scr, .app2 .rj, .app2 .st-page"));
      await wait(350);
      for (const [act, a, b] of S.steps ?? []) {
        if (act === "say") {
          const id = a === "tile" ? "seschat:acme-crm-claude-1" : a;
          await until(() => window.__desk.chats?.get(id), 3000);
          if (a === "tile") window.__desk.chats.get(id).meta.started = true;
          window.__desk.say(id, b);
        } else if (act === "wait") await wait(a);
        else {
          const el = await until(() => find(a), 2500);
          if (!el) { missed.push(a); continue; }
          if (act === "click") press(el);
          if (act === "hover") el.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
          if (act === "key") el.dispatchEvent(new KeyboardEvent("keydown", { key: b, code: b, bubbles: true, cancelable: true }));
          if (act === "show") el.scrollIntoView({ block: b ?? "center" });
          if (act === "type") { el.focus(); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, b); el.dispatchEvent(new Event("input", { bubbles: true })); }
        }
        await wait(160);
      }
    } catch (error) { missed.push(String(error)); }
    if (S.origin) marks(true);
    tell({ ready: true, missed });
  };
  // The window got narrow: what the scene shows has to come into sight again.
  addEventListener("resize", () => setTimeout(() => { for (const [act, a, b] of S.steps ?? []) if (act === "show") find(a)?.scrollIntoView({ block: b ?? "center" }); }, 250));
  addEventListener("error", (e) => tell({ error: String(e.message) }));
})();
