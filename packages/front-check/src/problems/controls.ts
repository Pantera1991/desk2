import { round, type Finding } from "../finding";
import { area, height, isWithin, letters, px, width, type Box, type PageModel, type PageNode } from "../page";

/** WCAG 2.2, 2.5.8 Target Size (Minimum). */
const MIN = 24;

/** The place that reacts may be larger than what is drawn: a label, or an invisible ::after. */
function target(page: PageModel, node: PageNode): Box {
  let box = node.box;
  const add = (b: Box) => {
    box = { left: Math.min(box.left, b.left), top: Math.min(box.top, b.top), right: Math.max(box.right, b.right), bottom: Math.max(box.bottom, b.bottom) };
  };
  if (node.tag === "input") {
    for (const label of (node.el as HTMLInputElement).labels ?? []) {
      const n = page.byElement.get(label);
      if (n) add(n.box);
    }
    return box;
  }
  if (width(box) >= MIN && height(box) >= MIN) return box;
  const view = node.el.ownerDocument.defaultView!;
  for (const pseudo of ["::before", "::after"]) {
    const style = view.getComputedStyle(node.el, pseudo);
    if (style.content === "none" || style.position !== "absolute" || node.position === "static") continue;
    const left = node.box.left + px(style.left);
    const top = node.box.top + px(style.top);
    add({ left, top, right: left + px(style.width) + px(style.paddingLeft) + px(style.paddingRight), bottom: top + px(style.height) + px(style.paddingTop) + px(style.paddingBottom) });
  }
  // A link around a picture or a block reacts on all of it.
  for (const child of node.el.children) {
    const n = page.byElement.get(child);
    if (n?.shown) add(n.box);
  }
  return box;
}

/** A link inside a sentence: its height is the height of the line. */
function inSentence(page: PageModel, node: PageNode): boolean {
  if (!node.style.display.startsWith("inline")) return false;
  let block = node.parent;
  while (block && block.style.display.startsWith("inline")) block = block.parent;
  if (!block) return false;
  const own = letters(node.el.textContent ?? "");
  let around = 0;
  for (const text of page.texts) {
    if (!isWithin(text, block) || isWithin(text, node)) continue;
    let n: PageNode | null = text;
    while (n && n !== block && n.style.display.startsWith("inline") && n.tag !== "a" && n.tag !== "button") n = n.parent;
    if (n === block) around += letters(text.text);
  }
  return around > 0 && own > 0;
}

export function touchTargets(page: PageModel): Finding[] {
  if (!page.touch) return [];
  const all = page.controls
    .filter((n) => n.shown && !n.moving && !n.twisted && !n.disabled && !n.silent && n.opacity > 0.1 && width(n.box) > 0.5 && height(n.box) > 0.5 && n.style.pointerEvents !== "none")
    .map((node) => ({ node, box: target(page, node) }));
  const small = all.filter(({ box }) => width(box) < MIN - 0.5 || height(box) < MIN - 0.5);
  const isSmall = new Set(small);
  const found: Finding[] = [];
  for (const one of small) {
    const { node, box } = one;
    const type = node.tag === "input" ? (node.el as HTMLInputElement).type : "";
    // Drawn by the browser itself.
    if ((type === "checkbox" || type === "radio") && node.style.appearance !== "none" && width(node.box) <= 14) continue;
    const x = (box.left + box.right) / 2;
    const y = (box.top + box.bottom) / 2;
    const crowded = all.some((other) => {
      if (other === one || other.node.layer !== node.layer || isWithin(other.node, node) || isWithin(node, other.node)) return false;
      const b = other.box;
      if (isSmall.has(other)) return Math.hypot((b.left + b.right) / 2 - x, (b.top + b.bottom) / 2 - y) < MIN - 0.5;
      return Math.hypot(Math.max(b.left - x, x - b.right, 0), Math.max(b.top - y, y - b.bottom, 0)) < MIN / 2 - 0.5;
    });
    if (!crowded || inSentence(page, node)) continue;
    // The same place can be reached with a larger one.
    const href = node.el.getAttribute("href");
    if (href && all.some((other) => !isSmall.has(other) && other.node.el.getAttribute("href") === href)) continue;
    found.push({ kind: "touch-target", severity: "medium", sure: true, node, box, numbers: { width: round(width(box)), height: round(height(box)), need: MIN } });
  }
  return found;
}

const byId = (el: Element, ids: string) =>
  ids.split(/\s+/).map((id) => (el.getRootNode() as Document | ShadowRoot).getElementById?.(id)?.textContent ?? "").join(" ").trim();

/** The words that a screen reader finds inside. */
function content(el: Element): string {
  let text = "";
  const list = el.localName === "slot" && (el as HTMLSlotElement).assignedNodes().length ? (el as HTMLSlotElement).assignedNodes() : (el.shadowRoot ?? el).childNodes;
  for (const child of list) {
    if (child.nodeType === 3) text += child.nodeValue;
    else if (child.nodeType === 1) {
      const c = child as Element;
      if (c.getAttribute("aria-hidden") === "true" || c.localName === "style" || c.localName === "script") continue;
      text += ` ${named(c) || content(c)}`;
    }
    if (/\S/.test(text)) break;
  }
  return text.trim();
}

function named(el: Element): string {
  const from = el.getAttribute("aria-labelledby");
  return (from && byId(el, from)) || el.getAttribute("aria-label")?.trim() || el.getAttribute("alt")?.trim() || (el.localName === "title" ? "" : el.getAttribute("title")?.trim()) || "";
}

export function nameOf(el: Element): string {
  const name = named(el);
  if (name) return name;
  const tag = el.localName;
  if (tag === "input" || tag === "select" || tag === "textarea") {
    const field = el as HTMLInputElement;
    for (const label of field.labels ?? []) {
      const text = named(label) || content(label);
      if (text) return text;
    }
    if (field.placeholder?.trim()) return field.placeholder.trim();
    if (tag === "input" && /^(submit|reset)$/.test(field.type)) return field.value || field.type;
    if (tag === "input" && field.type === "button") return field.value.trim();
    return el.getAttribute("aria-placeholder") ?? "";
  }
  return content(el);
}

export function nameless(page: PageModel): Finding[] {
  const found: Finding[] = [];
  for (const node of page.controls) {
    if (!node.shown || node.silent || node.disabled || area(node.box) < 1 || node.opacity < 0.1) continue;
    const { el, tag } = node;
    if (el.getAttribute("role") === "presentation" || el.getAttribute("role") === "none") continue;
    if (nameOf(el)) continue;
    const role = el.getAttribute("role") ?? tag;
    const variant = role === "a" || role === "link" ? "link" : tag === "input" || tag === "select" || tag === "textarea" || role === "combobox" || role === "textbox" || role === "searchbox" ? "field" : "button";
    found.push({ kind: "no-name", severity: "medium", sure: true, node, box: node.box, numbers: { role: variant }, variant });
  }
  return found;
}
