import { useEffect, useLayoutEffect, useRef, useState } from "react";

interface Tip { text: string; box: DOMRect; instant: boolean }
/** An element under the pointer without its `title`, and what holds the words for a screen reader meanwhile. */
interface Taken { el: HTMLElement; text: string; lent: string }
/** How long the pointer rests before the first one; within `WARM` after one closes the next comes at once. */
const WAIT = 500, WARM = 400;
const ID = "kit-tip";
const TITLED = '[title]:not([title=""])';
/** Splits a trailing keyboard shortcut ("Nowa sesja ⌘N", "Autostart (⌘↵)", "Nowa sesja Ctrl+N") while preserving exact textContent. */
const SHORTCUT_RE = /^(.+?)(\s+)(\(?(?:[⌘⌥⌃⇧]+[^\s)]*|(?:Ctrl|Alt|Shift)(?:\+[A-Za-z0-9,./\-=]+)+)\)?)$/;

function splitTip(text: string): [string, string, string] | null {
  if (text.includes("\n")) return null;
  const m = text.match(SHORTCUT_RE);
  return m ? [m[1], m[2], m[3]] : null;
}

/** Whether the element is called something without its `title`. */
const named = (el: HTMLElement) => el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby") || el.hasAttribute("alt") || Boolean(el.textContent?.trim());

/**
 * The tooltip of coss.com/ui (MIT, `packages/ui/src/components/tooltip.tsx`; here without @base-ui/react) for every `title`
 * in the window. The system reads the `title` as the pointer comes, from the element and from all around it, and shows it
 * later even when it is gone by then. So all of them are taken off at once and stay off until the pointer leaves, also after
 * a click and when the page writes a new one. A screen reader loses nothing meanwhile: the words are the name of the
 * element when it has no other, and its description when it has.
 */
export function Tooltips() {
  const [tip, setTip] = useState<Tip | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    /** The innermost one first: its words are shown. */
    let taken: Taken[] = [];
    let timer = 0, closed = 0, shown = false;
    const show = (instant: boolean) => {
      const [first] = taken;
      if (!first?.el.isConnected) return;
      shown = true;
      setTip({ text: first.text, box: first.el.getBoundingClientRect(), instant });
    };
    const hide = () => {
      window.clearTimeout(timer);
      if (!shown) return;
      shown = false;
      closed = Date.now();
      setTip(null);
    };
    const rewritten = new MutationObserver((changes) => {
      for (const { target } of changes) {
        const one = taken.find((t) => t.el === target);
        if (!one?.el.title) continue;
        one.text = one.el.title;
        one.el.removeAttribute("title");
        if (one.lent !== "aria-describedby") one.el.setAttribute(one.lent, one.text);
        if (shown && one === taken[0]) show(true);
      }
    });
    const back = () => {
      hide();
      rewritten.disconnect();
      for (const { el, text, lent } of taken) {
        el.removeAttribute(lent);
        if (!el.hasAttribute("title")) el.setAttribute("title", text);
      }
      taken = [];
    };
    const over = (e: Event) => {
      const target = e.target as Element | null;
      // All around the taken one are taken too, so a `title` found here belongs to something inside of it.
      if (taken[0]?.el.contains(target) && !target?.closest(TITLED)) return;
      back();
      for (let el = target?.closest?.<HTMLElement>(TITLED); el; el = el.parentElement?.closest<HTMLElement>(TITLED)) {
        const text = el.title;
        // A drawing has a `title` that is no text of its own.
        if (!text) continue;
        const lent = !named(el) ? "aria-label" : taken.length || el.hasAttribute("aria-describedby") ? "data-tip" : "aria-describedby";
        el.setAttribute(lent, lent === "aria-describedby" ? ID : text);
        el.removeAttribute("title");
        rewritten.observe(el, { attributes: true, attributeFilter: ["title"] });
        taken.push({ el, text, lent });
      }
      if (!taken.length) return;
      const instant = Date.now() - closed < WARM;
      timer = window.setTimeout(() => show(instant), instant ? 0 : WAIT);
    };
    const events = ["pointerdown", "keydown", "wheel", "blur"] as const;
    const left = (e: Event) => { if (e.type !== "blur" || e.target === window) hide(); };
    document.addEventListener("pointerover", over);
    document.documentElement.addEventListener("pointerleave", back);
    for (const name of events) window.addEventListener(name, left, { capture: true, passive: true });
    return () => {
      back();
      document.removeEventListener("pointerover", over);
      document.documentElement.removeEventListener("pointerleave", back);
      for (const name of events) window.removeEventListener(name, left, true);
    };
  }, []);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !tip) return;
    const { width, height } = el.getBoundingClientRect();
    const x = Math.max(8, Math.min(tip.box.left + tip.box.width / 2 - width / 2, window.innerWidth - width - 8));
    const above = tip.box.top - height - 6;
    el.style.translate = `${Math.round(x)}px ${Math.round(above < 8 ? tip.box.bottom + 6 : above)}px`;
  }, [tip]);
  const parts = tip ? splitTip(tip.text) : null;
  return tip && (
    <div ref={box} id={ID} key={tip.text} className="kit-tip" data-instant={tip.instant} role="tooltip">
      {parts ? <><span>{parts[0]}</span>{parts[1]}<kbd>{parts[2]}</kbd></> : tip.text}
    </div>
  );
}
