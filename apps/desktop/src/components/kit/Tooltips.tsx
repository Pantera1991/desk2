import { useEffect, useLayoutEffect, useRef, useState } from "react";

interface Tip { text: string; box: DOMRect; instant: boolean }
/** How long the pointer rests before the first one; within `WARM` after one closes the next comes at once. */
const WAIT = 500, WARM = 400;
const ID = "kit-tip";

/** Whether the element is called something without its `title`. */
const named = (el: HTMLElement) => el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby") || el.hasAttribute("alt") || Boolean(el.textContent?.trim());

/**
 * The tooltip of coss.com/ui (MIT, `packages/ui/src/components/tooltip.tsx`; here without @base-ui/react) for every `title`
 * in the window. While it is shown the `title` is taken off, so the one of the system does not come as well. A screen reader
 * loses nothing meanwhile: the words are the name of the element when it has no other, and its description when it has.
 */
export function Tooltips() {
  const [tip, setTip] = useState<Tip | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let at: HTMLElement | null = null, text = "", timer = 0, closed = 0, lent = "";
    const back = () => {
      window.clearTimeout(timer);
      if (at && lent) {
        at.removeAttribute(lent);
        if (!at.hasAttribute("title")) at.setAttribute("title", text);
        closed = Date.now();
        setTip(null);
      }
      at = null;
      lent = "";
    };
    const over = (e: Event) => {
      if (at?.contains(e.target as Node)) return;
      back();
      const el = (e.target as Element | null)?.closest?.<HTMLElement>("[title]");
      if (!el?.title) return;
      at = el;
      const instant = Date.now() - closed < WARM;
      timer = window.setTimeout(() => {
        text = el.title;
        if (!el.isConnected || !text) return back();
        lent = !named(el) ? "aria-label" : el.hasAttribute("aria-describedby") ? "data-tip" : "aria-describedby";
        el.setAttribute(lent, lent === "aria-describedby" ? ID : text);
        el.removeAttribute("title");
        setTip({ text, box: el.getBoundingClientRect(), instant });
      }, instant ? 0 : WAIT);
    };
    const events = ["pointerdown", "keydown", "wheel", "blur"] as const;
    const left = (e: Event) => { if (e.type !== "blur" || e.target === window) back(); };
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
  return tip && <div ref={box} id={ID} key={tip.text} className="kit-tip" data-instant={tip.instant} role="tooltip">{tip.text}</div>;
}
