// Runs in the page: finds what a person would press by its name. Plain JavaScript: it is given to the browser as text.
(() => {
  /** What a person would call an element: its label, its hint or its text. */
  const nameOf = (el) => {
    const own = el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("placeholder") || "";
    const text = (el.innerText ?? el.textContent ?? "").replace(/\s+/g, " ").trim();
    return { own: own.replace(/\s+/g, " ").trim(), text };
  };
  const CAN_BE_USED = "button, a, input, textarea, select, summary, label, [role=button], [role=tab], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=option], [role=switch], [role=radio], [role=checkbox], [role=treeitem], [tabindex], [contenteditable=true]";
  const seen = (el) => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && el.checkVisibility({ visibilityProperty: true, opacityProperty: false });
  };

  /** `css:` before a selector, with `>>` before the text in it; anything else is the name of something that can be used, whole first, then its beginning. */
  const look = (target, nth) => {
    if (target.startsWith("css:")) {
      const [selector, text] = target.slice(4).split(" >> ");
      return [...document.querySelectorAll(selector)].filter((el) => seen(el) && (!text || nameOf(el).text.startsWith(text) || nameOf(el).own.startsWith(text)))[nth] ?? null;
    }
    const all = [...document.querySelectorAll(CAN_BE_USED)].filter(seen).map((el) => ({ el, ...nameOf(el) }));
    const whole = all.filter((x) => x.own === target || x.text === target);
    const part = all.filter((x) => x.own.startsWith(target) || x.text.startsWith(target));
    const any = [...document.querySelectorAll("body *")].filter((el) => seen(el) && !el.children.length && nameOf(el).text === target);
    return (whole.length ? whole.map((x) => x.el) : part.length ? part.map((x) => x.el) : any)[nth] ?? null;
  };

  window.__pointer = {
    /** Where to press; an error says why a person could not. */
    find(target, nth = 0) {
      const el = look(target, nth);
      if (!el) return { error: `there is no "${target}"${nth ? ` number ${nth + 1}` : ""}` };
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
      const box = el.getBoundingClientRect();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      const top = document.elementFromPoint(x, y);
      if (!top || !(el.contains(top) || top.contains(el) || el instanceof HTMLLabelElement || top.closest("label")?.contains(el))) {
        const cover = top ? `${top.tagName.toLowerCase()}.${String(top.className?.toString?.() ?? "").split(" ")[0]}` : "the edge of the window";
        return { error: `"${target}" is covered by ${cover}` };
      }
      return { x, y };
    },
    focus(target, nth = 0) {
      const el = look(target, nth);
      if (!el) return { error: `there is no "${target}"` };
      el.focus();
      return null;
    },
    /** Everything that can be used now, for whoever describes a state. */
    list: () => [...document.querySelectorAll(CAN_BE_USED)].filter(seen).map((el) => {
      const { own, text } = nameOf(el);
      const cls = String(el.className?.toString?.() ?? "").split(" ").filter(Boolean).slice(0, 2).join(".");
      return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ""}${el.getAttribute("role") ? `[${el.getAttribute("role")}]` : ""}: ${own ? `«${own.slice(0, 60)}» ` : ""}${text.slice(0, 60)}`;
    }),
    /** How much of the page is hidden below: the window grows by it, so a long page fits in one picture. */
    hiddenBelow: () => Math.max(0, ...[...document.querySelectorAll("*")].flatMap((el) => {
      const more = el.scrollHeight - el.clientHeight;
      if (more < 8 || el.clientWidth < 280 || el.clientHeight < 160) return [];
      return el === document.scrollingElement || /auto|scroll/.test(getComputedStyle(el).overflowY) ? [more] : [];
    })),
  };
})();
