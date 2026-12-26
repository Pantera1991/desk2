// The page that is photographed: the real application on its demo data, plus a handle for the scenes.
// This folder is laid over every commit that is photographed, so it uses only what all of them have.
import { api } from "@/lib/api";
import { setPrefs } from "@/state/prefs";
import { kept } from "./seed";
import "./still.css";

type Json = null | string | number | boolean | Json[] | { [key: string]: Json };

const handle = {
  api: api as unknown as Record<string, unknown>,
  get chats() { return kept.store; },
  setPrefs: (patch: Record<string, unknown>) => setPrefs(patch as never),
  /** Answers of the core that a scene replaces: `{ listSessions: [] }`. */
  answer(answers: Record<string, Json>) {
    for (const [name, value] of Object.entries(answers)) handle.api[name] = async () => structuredClone(value);
  },
  /** What an agent would say: events of `chat://event`, each a second after the one before. */
  say(chatId: string, events: Record<string, Json>[]) {
    for (const event of events) kept.store?.handleEvent({ chatId, ...event } as never);
  },
  async start(answers: Record<string, Json> = {}, chats = true) {
    kept.seeded = chats;
    handle.answer(answers);
    await document.fonts.ready;
    await Promise.all([...document.fonts].map((font) => font.load().catch(() => null)));
    await import("../../src/main");
  },
};
(window as unknown as { __desk: typeof handle }).__desk = handle;

/** What a person would call an element: its label, its hint or its text. */
const nameOf = (el: Element) => {
  const own = el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("placeholder") || "";
  const text = ((el as HTMLElement).innerText ?? el.textContent ?? "").replace(/\s+/g, " ").trim();
  return { own: own.replace(/\s+/g, " ").trim(), text };
};
const CAN_BE_USED = "button, a, input, textarea, select, summary, label, [role=button], [role=tab], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=option], [role=switch], [role=radio], [role=checkbox], [role=treeitem], [tabindex], [contenteditable=true]";
const seen = (el: Element) => {
  const box = el.getBoundingClientRect();
  return box.width > 0 && box.height > 0 && (el as HTMLElement).checkVisibility({ visibilityProperty: true, opacityProperty: false });
};

/** `css:` before a selector, with `>>` before the text in it; anything else is the name of something that can be used, whole first, then its beginning. */
function look(target: string, nth: number): Element | null {
  if (target.startsWith("css:")) {
    const [selector, text] = target.slice(4).split(" >> ");
    return [...document.querySelectorAll(selector)].filter((el) => seen(el) && (!text || nameOf(el).text.startsWith(text) || nameOf(el).own.startsWith(text)))[nth] ?? null;
  }
  const all = [...document.querySelectorAll(CAN_BE_USED)].filter(seen).map((el) => ({ el, ...nameOf(el) }));
  const whole = all.filter((x) => x.own === target || x.text === target);
  const part = all.filter((x) => x.own.startsWith(target) || x.text.startsWith(target));
  const any = [...document.querySelectorAll("body *")].filter((el) => seen(el) && !el.children.length && nameOf(el).text === target);
  return (whole.length ? whole.map((x) => x.el) : part.length ? part.map((x) => x.el) : any)[nth] ?? null;
}

const pointer = {
  /** Where to press; an error says why a person could not. */
  find(target: string, nth = 0): { x: number; y: number } | { error: string } {
    const el = look(target, nth);
    if (!el) return { error: `there is no "${target}"${nth ? ` number ${nth + 1}` : ""}` };
    el.scrollIntoView({ block: "nearest", inline: "nearest" });
    const box = el.getBoundingClientRect();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const top = document.elementFromPoint(x, y);
    if (!top || !(el.contains(top) || top.contains(el) || (el instanceof HTMLLabelElement) || top.closest("label")?.contains(el))) {
      const cover = top ? `${top.tagName.toLowerCase()}.${String((top as HTMLElement).className?.toString?.() ?? "").split(" ")[0]}` : "the edge of the window";
      return { error: `"${target}" is covered by ${cover}` };
    }
    return { x, y };
  },
  focus(target: string, nth = 0): { error: string } | null {
    const el = look(target, nth) as HTMLElement | null;
    if (!el) return { error: `there is no "${target}"` };
    el.focus();
    return null;
  },
  /** Everything that can be used now, for whoever writes a scene. */
  list: () => [...document.querySelectorAll(CAN_BE_USED)].filter(seen).map((el) => {
    const { own, text } = nameOf(el);
    const cls = String((el as HTMLElement).className?.toString?.() ?? "").split(" ").filter(Boolean).slice(0, 2).join(".");
    return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ""}${el.getAttribute("role") ? `[${el.getAttribute("role")}]` : ""}: ${own ? `«${own.slice(0, 60)}» ` : ""}${text.slice(0, 60)}`;
  }),
  /** How much of the screen is hidden below: the window grows by it, so a long page fits in one picture. */
  hiddenBelow: () => Math.max(0, ...[...document.querySelectorAll("*")].flatMap((el) => {
    const more = el.scrollHeight - el.clientHeight;
    if (more < 8 || el.clientWidth < 280 || el.clientHeight < 160) return [];
    return /auto|scroll/.test(getComputedStyle(el).overflowY) ? [more] : [];
  })),
  toTop: () => { for (const el of document.querySelectorAll("*")) if (el.scrollTop) el.scrollTop = 0; },
};
(window as unknown as { __pointer: typeof pointer }).__pointer = pointer;
