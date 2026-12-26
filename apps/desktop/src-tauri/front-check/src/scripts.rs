//! Browser-side injected scripts:
//! 1. `DETERMINISM_INIT_JS`:
//!    - Running clock starting from a fixed UTC instant (`FIXED_EPOCH + performance.now()`) via
//!      `Proxy(Date)` so `Date()` without `new` returns a string and `lodash.debounce`/timers work.
//!    - Deterministic PRNG (`Math.random`, `crypto.getRandomValues`, `crypto.randomUUID`).
//!    - 1ms CSS animation/transition durations so `transitionend` / `animationend` still fire.
//!    - Safe stubs for `alert`/`confirm`/`prompt`/`open`.
//!    - Storage digest (`storageDigest()`), framework element source lookup (`sourceOf()`),
//!      compile error overlay detection, and `settle()`.
//! 2. `INSPECT_STATE_JS`:
//!    - Structural layout fingerprint without texts/numbers (collapsing repeated sibling rows).
//!    - Deduplicated interactive actions scoped to topmost modal when a modal is open.
//!    - Compile-error overlay detection (Vite & Next.js) -> `FrontReason::Code`.

/// Injected via `Page.addScriptToEvaluateOnNewDocument` before any page code runs.
pub const DETERMINISM_INIT_JS: &str = r##"(() => {
  if (globalThis.__frontEngineInstalled) return;
  globalThis.__frontEngineInstalled = true;

  // --- Running deterministic clock (fixed start + elapsed performance.now()) via Proxy ---
  // Starts at a fixed instant so timestamps are predictable, keeps ticking so debounce/timers
  // work, and handles both `new Date(...)` AND `Date()` without `new` (returning a string).
  const FIXED_EPOCH = Date.UTC(2026, 9, 14, 8, 30, 0);
  const RealDate = Date;
  const realPerfNow = performance.now.bind(performance);
  const currentMs = () => FIXED_EPOCH + Math.floor(realPerfNow());

  const DateProxy = new Proxy(RealDate, {
    construct(target, args, newTarget) {
      if (args.length === 0) {
        return Reflect.construct(target, [currentMs()], newTarget);
      }
      return Reflect.construct(target, args, newTarget);
    },
    apply(_target, _thisArg, _args) {
      return new RealDate(currentMs()).toString();
    },
    get(target, prop, receiver) {
      if (prop === "now") return currentMs;
      return Reflect.get(target, prop, receiver);
    },
  });
  try { globalThis.Date = DateProxy; } catch {}

  // --- Deterministic PRNG (mulberry32) ---
  let seed = 0x2f6e2b1;
  const nextRand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  Math.random = nextRand;
  try {
    if (globalThis.Crypto && Crypto.prototype) {
      Crypto.prototype.getRandomValues = function (array) {
        const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
        for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(nextRand() * 256);
        return array;
      };
      Crypto.prototype.randomUUID = function () {
        const hex = Array.from(this.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;
      };
    }
  } catch {}

  // --- Safe dialog & popup stubs so clicking "Delete" or "Pay" never hangs or opens windows ---
  window.alert = () => {};
  window.confirm = () => true;
  window.prompt = () => "";
  window.open = () => null;

  // --- Near-instant CSS transitions/animations (1ms, NOT 0s!) so transitionend/animationend still fire ---
  const injectStillStyle = () => {
    if (document.getElementById("__front_engine_still_css")) return;
    const style = document.createElement("style");
    style.id = "__front_engine_still_css";
    style.textContent = `
      *, *::before, *::after {
        animation-duration: 1ms !important;
        animation-delay: 0ms !important;
        animation-iteration-count: 1 !important;
        transition-duration: 1ms !important;
        transition-delay: 0ms !important;
        scroll-behavior: auto !important;
        caret-color: transparent !important;
      }
    `;
    (document.head || document.documentElement)?.appendChild(style);
  };
  if (document.documentElement) injectStillStyle();
  document.addEventListener("DOMContentLoaded", injectStillStyle, { once: true });

  // --- Error collector ---
  const errors = [];
  window.addEventListener("error", (e) => {
    const msg = String(e.message || e.error || "JS error");
    if (/ResizeObserver loop/i.test(msg)) return;
    errors.push({
      message: msg,
      source: e.filename || null,
      line: e.lineno || null,
    });
  });
  window.addEventListener("unhandledrejection", (e) => {
    const reason = e.reason ? String(e.reason.message || e.reason) : "unhandled rejection";
    errors.push({ message: reason, source: null, line: null });
  });

  // --- Track in-flight fetch() calls so settle() waits for async API/mock responses ---
  let inFlightFetches = 0;
  if (typeof window.fetch === "function") {
    const realFetch = window.fetch.bind(window);
    window.fetch = (...args) => {
      inFlightFetches++;
      return realFetch(...args).finally(() => {
        inFlightFetches = Math.max(0, inFlightFetches - 1);
      });
    };
  }

  // --- Mutation quiescence helper ---
  let mutations = 0;
  let observer = null;
  const ensureObserver = () => {
    if (observer || !document.documentElement) return;
    observer = new MutationObserver(() => { mutations++; });
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  };
  ensureObserver();
  document.addEventListener("DOMContentLoaded", ensureObserver, { once: true });

  const waitFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const settle = async (maxMs = 600) => {
    injectStillStyle();
    ensureObserver();
    const start = realPerfNow();
    while (realPerfNow() - start < Math.min(maxMs, 450)) {
      const imgsBusy = Array.from(document.images).some((img) => !img.complete && img.offsetWidth > 0);
      const fontsBusy = document.fonts && document.fonts.status === "loading";
      if (inFlightFetches === 0 && !imgsBusy && !fontsBusy) break;
      await sleep(12);
    }
    let stableRounds = 0;
    while (realPerfNow() - start < maxMs && stableRounds < 2) {
      const before = mutations;
      await waitFrame();
      await sleep(14);
      if (inFlightFetches === 0 && mutations === before) stableRounds++;
      else stableRounds = 0;
    }
    await waitFrame();
    return { settledMs: Math.round(realPerfNow() - start) };
  };

  // --- Storage digest so cheap-return only happens when storage/cookies didn't mutate ---
  const storageDigest = () => {
    try {
      const dump = (st) => {
        const keys = [];
        for (let i = 0; i < st.length; i++) keys.push(st.key(i));
        keys.sort();
        return keys.map((k) => `${k}=${st.getItem(k)}`).join("\u0000");
      };
      return `L:${dump(localStorage)}\u0001S:${dump(sessionStorage)}\u0001C:${document.cookie || ""}`;
    } catch {
      return "";
    }
  };

  // --- Extract genuine component source file & line from React / Vue / Svelte dev metadata ---
  // Returns `{ file, line }` ONLY when framework debug metadata exists; otherwise `null`.
  const sourceFromElement = (el) => {
    let cur = el;
    let steps = 0;
    while (cur && cur.nodeType === 1 && steps < 8) {
      steps++;
      // 1. Svelte (`__svelte_meta.loc`)
      if (cur.__svelte_meta && cur.__svelte_meta.loc && cur.__svelte_meta.loc.file) {
        return {
          file: String(cur.__svelte_meta.loc.file),
          line: Number(cur.__svelte_meta.loc.line) || null,
        };
      }
      // 2. Vue 3 (`__vueParentComponent.type.__file`)
      let vcomp = cur.__vueParentComponent;
      let vDepth = 0;
      while (vcomp && vDepth < 8) {
        vDepth++;
        const vf = vcomp.type && vcomp.type.__file;
        if (vf) return { file: String(vf), line: null };
        vcomp = vcomp.parent;
      }
      // 3. React 18/19 (`__reactFiber$...` -> `_debugSource` or `_debugStack`)
      const fiberKey = Object.keys(cur).find(
        (k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$")
      );
      if (fiberKey) {
        let fiber = cur[fiberKey];
        let fDepth = 0;
        while (fiber && fDepth < 12) {
          fDepth++;
          if (fiber._debugSource && fiber._debugSource.fileName) {
            return {
              file: String(fiber._debugSource.fileName),
              line: Number(fiber._debugSource.lineNumber) || null,
            };
          }
          const stack =
            typeof fiber._debugStack === "string"
              ? fiber._debugStack
              : fiber._debugStack && typeof fiber._debugStack.stack === "string"
                ? fiber._debugStack.stack
                : null;
          if (stack) {
            const m = stack.match(/(?:https?:\/\/[^/\s)]+\/|file:\/\/)([^\s:?)]+\.(?:tsx|jsx|ts|js|vue|svelte))(?:\?[^:)]*)?:(\d+)/);
            if (m && !m[1].includes("node_modules")) {
              return { file: m[1], line: Number(m[2]) || null };
            }
          }
          fiber = fiber.return;
        }
      }
      cur = cur.parentElement;
    }
    return null;
  };

  const sourceOf = (selector) => {
    if (!selector) return null;
    try {
      const el = document.querySelector(selector);
      if (!el) return null;
      return sourceFromElement(el);
    } catch {
      return null;
    }
  };

  // --- Long-text stress helper (for static/client-only apps in `long` data mode) ---
  const applyLongTextStress = () => {
    if (document.documentElement.dataset.frontLongApplied === "1") return;
    document.documentElement.dataset.frontLongApplied = "1";
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    let count = 0;
    let node;
    while ((node = walker.nextNode()) && count < 40) {
      const parent = node.parentElement;
      if (!parent) continue;
      const tag = parent.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT") continue;
      const text = (node.nodeValue || "").trim();
      if (text.length >= 4 && text.length <= 60) {
        node.nodeValue = `${text} — VeryLongSyntheticOverflowCheckTokenWithoutSpacesToStressLayoutWrapping`;
        count++;
      }
    }
  };

  globalThis.__frontEngine = {
    settle,
    errors,
    takeErrors: () => errors.splice(0, errors.length),
    storageDigest,
    sourceOf,
    sourceFromElement,
    applyLongTextStress,
  };
})();"##;

/// Detect Vite or Next.js compile-error overlay in the current document.
pub const DETECT_COMPILE_ERROR_JS: &str = r##"(() => {
  // 1. Vite error overlay (`<vite-error-overlay>` custom element with shadow DOM)
  const viteOverlay = document.querySelector("vite-error-overlay");
  if (viteOverlay) {
    const text = (viteOverlay.shadowRoot ? viteOverlay.shadowRoot.textContent : viteOverlay.textContent) || "Vite compile error";
    return text.trim().slice(0, 1200);
  }
  // 2. Next.js compile/build error overlay inside `<nextjs-portal>` shadow DOM or error page
  const nextPortal = document.querySelector("nextjs-portal");
  if (nextPortal && nextPortal.shadowRoot) {
    const txt = (nextPortal.shadowRoot.textContent || "").trim();
    if (/Failed to compile|Build Error|Module not found|SyntaxError|Parsing ecmascript source code/i.test(txt)) {
      return txt.slice(0, 1200);
    }
  }
  const bodyTxt = (document.body?.innerText || "").slice(0, 1200);
  if (/^\s*(Failed to compile|Build Error|\[plugin:vite:|Internal server error:)/im.test(bodyTxt)) {
    return bodyTxt.trim();
  }
  return null;
})()"##;

/// Evaluates inside the current page to produce:
/// - `skeleton`: layout fingerprint without texts/numbers, collapsing repeated sibling rows to 1
/// - `routeKey`: normalized URL path/hash with numeric/UUID segments replaced by `:id`
/// - `screen`: human-readable screen heading or route address (in the project's own words)
/// - `loginDetected`: whether this view looks like an auth/login wall
/// - `serverError`: whether this view shows a 500/SSR error screen
/// - `compileError`: Vite/Next compile error overlay text if present
/// - `viteCss`: list of Vite `<style data-vite-dev-id>` paths
/// - `actions`: deduplicated visible interactive targets with human-readable labels & selectors
pub const INSPECT_STATE_JS: &str = r##"(() => {
  const MAX_NODES = 650;
  let visited = 0;

  const normalizeRoute = () => {
    const u = new URL(location.href);
    const normSegs = (p) => p
      .split("/")
      .map((seg) => {
        if (!seg) return "";
        if (/^\d+$/.test(seg)) return ":id";
        if (/^[0-9a-f]{8}-[0-9a-f-]{12,}$/i.test(seg)) return ":uuid";
        if (/^[0-9a-f]{16,}$/i.test(seg)) return ":hex";
        return seg;
      })
      .join("/");
    const hash = u.hash && u.hash.startsWith("#/") ? "#" + normSegs(u.hash.slice(1).split("?")[0]) : "";
    return normSegs(u.pathname) + hash;
  };

  const isVisible = (el) => {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName;
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "META" || tag === "LINK" || tag === "HEAD" || tag === "NEXTJS-PORTAL" || tag === "NEXT-ROUTE-ANNOUNCER" || tag === "VITE-ERROR-OVERLAY") return false;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity || "1") <= 0.01) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0.5 && r.height > 0.5;
  };

  const structuralSig = (el, depth) => {
    if (visited >= MAX_NODES || depth > 9) return "";
    visited++;
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute("role") || "";
    const type = tag === "input" ? (el.getAttribute("type") || "text") : "";
    const stateFlags = [];
    for (const attr of ["aria-expanded", "aria-selected", "aria-checked", "aria-current", "aria-modal", "open", "data-state"]) {
      const v = el.getAttribute(attr);
      if (v !== null && v !== "" && v !== "false") stateFlags.push(`${attr}=${v}`);
    }
    if (el.disabled) stateFlags.push("disabled");
    let box = "";
    if (depth <= 3 || role === "dialog" || tag === "dialog" || tag === "nav" || tag === "main" || tag === "aside" || tag === "form") {
      const r = el.getBoundingClientRect();
      box = `@${Math.round(r.left / 128)},${Math.round(r.top / 128)},${Math.round(r.width / 128)},${Math.round(r.height / 128)}`;
    }

    const childSigs = [];
    const closedDetails = tag === "details" && !el.open;
    for (const ch of el.children) {
      if (closedDetails && ch.tagName !== "SUMMARY") continue;
      if (!isVisible(ch)) continue;
      const s = structuralSig(ch, depth + 1);
      if (s) childSigs.push(s);
    }

    const collapsed = [];
    for (let i = 0; i < childSigs.length; i++) {
      const cur = childSigs[i];
      if (collapsed.length > 0 && collapsed[collapsed.length - 1].sig === cur) {
        collapsed[collapsed.length - 1].rep = true;
      } else {
        collapsed.push({ sig: cur, rep: false });
      }
    }
    const inner = collapsed.map((c) => (c.rep ? `${c.sig}*` : c.sig)).join(",");
    const head = `${tag}${role ? `[r=${role}]` : ""}${type ? `[t=${type}]` : ""}${stateFlags.length ? `[${stateFlags.join(";")}]` : ""}${box}`;
    return inner ? `${head}(${inner})` : head;
  };

  const body = document.body;
  const skeleton = body ? structuralSig(body, 0) : "empty";

  const firstH1 = document.querySelector("h1, [role='heading']");
  const h1Text = firstH1 ? (firstH1.textContent || "").trim().replace(/\s+/g, " ").slice(0, 60) : "";
  const titleText = (document.title || "").trim().slice(0, 60);
  const routeKey = normalizeRoute();
  const screen = h1Text || titleText || routeKey || "/";

  const hasPasswordInput = Array.from(document.querySelectorAll("input[type='password']")).some(isVisible);
  const routeLooksLogin = /\/(login|signin|sign-in|auth|logowanie)\b/i.test(routeKey);
  const loginDetected = hasPasswordInput || routeLooksLogin;

  const bodyTextSample = (body?.innerText || "").slice(0, 1000);
  const serverError =
    /\b(500\s*Internal Server Error|Application error: a server-side exception|__next_error__|Unhandled Runtime Error)\b/i.test(bodyTextSample)
    || Boolean(document.querySelector(".next-error-h1"));

  // Compile error overlay check (Vite / Next.js)
  let compileError = null;
  const viteOverlay = document.querySelector("vite-error-overlay");
  if (viteOverlay) {
    const txt = (viteOverlay.shadowRoot ? viteOverlay.shadowRoot.textContent : viteOverlay.textContent) || "Vite compile error";
    compileError = txt.trim().slice(0, 1200);
  } else {
    const nextPortal = document.querySelector("nextjs-portal");
    if (nextPortal && nextPortal.shadowRoot) {
      const txt = (nextPortal.shadowRoot.textContent || "").trim();
      if (/Failed to compile|Build Error|Module not found|SyntaxError|Parsing ecmascript source code/i.test(txt)) {
        compileError = txt.slice(0, 1200);
      }
    }
  }
  if (!compileError && /^\s*(Failed to compile|Build Error|\[plugin:vite:|Internal server error:)/im.test(bodyTextSample)) {
    compileError = bodyTextSample.trim();
  }

  const cssEscape = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : s.replace(/([^\w-])/g, "\\$1"));
  const selectorFor = (el) => {
    if (el.id) return `#${cssEscape(el.id)}`;
    const testId = el.getAttribute("data-testid") || el.getAttribute("data-front-id");
    if (testId) return `[data-testid="${testId.replace(/"/g, '\\"')}"]`;
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.body && parts.length < 5) {
      let part = cur.tagName.toLowerCase();
      if (cur.id) {
        parts.unshift(`#${cssEscape(cur.id)}`);
        break;
      }
      const role = cur.getAttribute("role");
      if (role) part += `[role="${role}"]`;
      const parent = cur.parentElement;
      if (parent) {
        const sameTag = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
        if (sameTag.length > 1) {
          part += `:nth-of-type(${sameTag.indexOf(cur) + 1})`;
        }
      }
      parts.unshift(part);
      cur = parent;
    }
    return parts.join(" > ");
  };

  const labelFor = (el) => {
    const aria = el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("placeholder");
    if (aria && aria.trim()) return aria.trim().replace(/\s+/g, " ").slice(0, 60);
    const txt = (el.innerText || el.textContent || "").trim().replace(/\s+/g, " ");
    if (txt) return txt.slice(0, 60);
    const val = el.getAttribute("value") || el.getAttribute("href") || el.tagName.toLowerCase();
    return String(val).slice(0, 60);
  };

  const slotKeyFor = (el) => {
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.body && parts.length < 6) {
      const tag = cur.tagName.toLowerCase();
      const role = cur.getAttribute("role") || "";
      parts.unshift(`${tag}${role ? `[${role}]` : ""}`);
      cur = cur.parentElement;
    }
    const txt = (el.getAttribute("aria-label") || el.innerText || "").trim().replace(/\d+/g, "#").slice(0, 32);
    const href = el.tagName === "A" ? (el.getAttribute("href") || "").replace(/\d+/g, "#") : "";
    return `${parts.join(">")}|${txt}|${href}`;
  };

  const interactiveSelector = [
    "a[href]",
    "button",
    "[role='button']",
    "[role='tab']",
    "[role='menuitem']",
    "[role='switch']",
    "[role='checkbox']",
    "[role='option']",
    "summary",
    "input[type='submit']",
    "input[type='button']",
    "input[type='checkbox']",
    "input[type='radio']",
  ].join(",");

  const seenSlots = new Set();
  const actions = [];
  const dialogs = Array.from(document.querySelectorAll("dialog[open], [role='dialog'], [aria-modal='true']")).filter(isVisible);
  const scopeRoot = dialogs.length > 0 ? dialogs[dialogs.length - 1] : document;
  const rawEls = Array.from(scopeRoot.querySelectorAll(interactiveSelector));

  for (const el of rawEls) {
    if (actions.length >= 28) break;
    if (!isVisible(el)) continue;
    if (el.disabled || el.getAttribute("aria-disabled") === "true") continue;
    if (el.tagName === "A") {
      const href = (el.getAttribute("href") || "").trim();
      if (!href || href.startsWith("mailto:") || href.startsWith("tel:") || href.startsWith("javascript:")) continue;
      try {
        const resolved = new URL(href, location.href);
        if (resolved.origin !== location.origin) continue;
      } catch {
        continue;
      }
    }
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    if (r.bottom < -50 || r.right < -50 || r.top > 4000) continue;

    const slot = slotKeyFor(el);
    if (seenSlots.has(slot)) continue;
    seenSlots.add(slot);

    actions.push({
      act: "click",
      label: labelFor(el),
      selector: selectorFor(el),
      slot,
      isLink: el.tagName === "A",
    });
  }

  const inputs = Array.from(scopeRoot.querySelectorAll("input[type='text'], input[type='search'], input:not([type]), textarea"));
  let addedInputs = 0;
  for (const el of inputs) {
    if (addedInputs >= 2) break;
    if (!isVisible(el) || el.disabled || el.readOnly) continue;
    if (el.value && el.value.trim().length > 0) continue;
    actions.push({
      act: "type",
      label: labelFor(el),
      selector: selectorFor(el),
      value: "test",
      slot: slotKeyFor(el),
      isLink: false,
    });
    addedInputs++;
  }

  const viteCss = Array.from(document.querySelectorAll("style[data-vite-dev-id]"))
    .map((s) => s.getAttribute("data-vite-dev-id"))
    .filter(Boolean);

  return {
    skeleton,
    routeKey,
    url: location.href,
    screen,
    loginDetected,
    serverError,
    compileError,
    viteCss,
    actions,
  };
})()"##;

/// Click or type on a target inside the page using its CSS selector (with fallback by accessible text).
pub fn perform_action_js(act: &str, selector: &str, label: &str, value: Option<&str>) -> String {
    let sel_json = serde_json::to_string(selector).unwrap_or_else(|_| "\"\"".into());
    let lbl_json = serde_json::to_string(label).unwrap_or_else(|_| "\"\"".into());
    let val_json = serde_json::to_string(value.unwrap_or("")).unwrap_or_else(|_| "\"\"".into());
    let act_json = serde_json::to_string(act).unwrap_or_else(|_| "\"click\"".into());
    format!(
        r#"(() => {{
  const act = {act_json};
  const selector = {sel_json};
  const label = {lbl_json};
  const value = {val_json};

  const isVisible = (el) => {{
    if (!el) return false;
    const st = getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden") return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  }};

  let el = null;
  if (selector) {{
    try {{
      const found = document.querySelector(selector);
      if (isVisible(found)) el = found;
    }} catch {{}}
  }}
  if (!el && label) {{
    const all = Array.from(document.querySelectorAll("a, button, [role='button'], [role='tab'], [role='menuitem'], summary, input, textarea"));
    el = all.find((c) => {{
      if (!isVisible(c)) return false;
      const t = (c.getAttribute("aria-label") || c.getAttribute("title") || c.getAttribute("placeholder") || c.innerText || c.textContent || "").trim().replace(/\s+/g, " ");
      return t === label || t.startsWith(label);
    }}) || null;
  }}
  if (!el) return {{ ok: false, error: "target not found: " + (label || selector) }};

  try {{ el.scrollIntoView({{ block: "center", inline: "nearest", behavior: "instant" }}); }} catch {{}}

  if (act === "type") {{
    el.focus();
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", {{ bubbles: true }}));
    el.dispatchEvent(new Event("change", {{ bubbles: true }}));
    return {{ ok: true }};
  }}

  if (act === "key") {{
    const target = document.activeElement || document.body;
    target.dispatchEvent(new KeyboardEvent("keydown", {{ key: value || label, bubbles: true }}));
    target.dispatchEvent(new KeyboardEvent("keyup", {{ key: value || label, bubbles: true }}));
    return {{ ok: true }};
  }}

  el.click();
  if (document.activeElement && document.activeElement !== document.body && document.activeElement.tagName !== "INPUT" && document.activeElement.tagName !== "TEXTAREA") {{
    try {{ document.activeElement.blur(); }} catch {{}}
  }}
  return {{ ok: true }};
}})()"#
    )
}
