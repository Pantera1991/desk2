import { round, type Finding } from "../finding";
import { nameOf } from "../name";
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
    const pad = style.boxSizing === "border-box" ? [0, 0] : [px(style.paddingLeft) + px(style.paddingRight), px(style.paddingTop) + px(style.paddingBottom)];
    add({ left, top, right: left + px(style.width) + pad[0], bottom: top + px(style.height) + pad[1] });
  }
  // A link around a picture or a block reacts on all of it.
  for (const child of node.el.children) {
    const n = page.byElement.get(child);
    if (n?.shown) add(n.box);
  }
  return box;
}

/** A link that goes on into the next line is two strips, not the whole rectangle around them. */
function parts(node: PageNode): Box[] | null {
  if (node.style.display !== "inline") return null;
  const list = [...node.el.getClientRects()];
  if (list.length < 2) return null;
  const all = node.el.getBoundingClientRect();
  const dx = node.box.left - all.left;
  const dy = node.box.top - all.top;
  return list.map((r) => ({ left: r.left + dx, top: r.top + dy, right: r.right + dx, bottom: r.bottom + dy }));
}

const flowsInText =(n: PageNode) => n.style.display.startsWith("inline");

/** The blocks that have words of their own, outside of links and buttons. */
function blocksWithWords(page: PageModel): Set<PageNode> {
  const blocks = new Set<PageNode>();
  for (const text of page.texts) {
    if (!letters(text.text)) continue;
    let n: PageNode | null = text;
    while (n && flowsInText(n) && n.tag !== "a" && n.tag !== "button") n = n.parent;
    if (n && !flowsInText(n)) blocks.add(n);
  }
  return blocks;
}

/** A link inside a sentence: its height is the height of the line. */
function inSentence(node: PageNode, blocks: Set<PageNode>): boolean {
  if (!flowsInText(node)) return false;
  let block = node.parent;
  while (block && flowsInText(block)) block = block.parent;
  return block !== null && blocks.has(block);
}

export function touchTargets(page: PageModel): Finding[] {
  if (!page.touch) return [];
  const all = page.controls
    .filter((n) => n.shown && !n.moving && !n.twisted && !n.disabled && !n.silent && n.opacity > 0.1 && width(n.box) > 0.5 && height(n.box) > 0.5 && n.style.pointerEvents !== "none")
    .map((node) => ({ node, box: target(page, node), parts: parts(node) }));
  const small = all.filter(({ box }) => width(box) < MIN - 0.5 || height(box) < MIN - 0.5);
  if (!small.length) return [];
  const isSmall = new Set(small);
  const largeLinks = new Set(all.filter((one) => !isSmall.has(one)).map(({ node }) => node.el.getAttribute("href")));
  const blocks = blocksWithWords(page);
  // Only neighbours matter, so the page is cut into stripes.
  const STRIPE = 64;
  const stripes = new Map<number, typeof all>();
  for (const one of all) {
    for (let s = Math.floor(one.box.top / STRIPE); s <= Math.floor(one.box.bottom / STRIPE); s++) {
      const stripe = stripes.get(s);
      if (stripe) stripe.push(one);
      else stripes.set(s, [one]);
    }
  }
  const found: Finding[] = [];
  for (const one of small) {
    const { node, box } = one;
    const type = node.tag === "input" ? (node.el as HTMLInputElement).type : "";
    // Drawn by the browser itself.
    if ((type === "checkbox" || type === "radio") && node.style.appearance !== "none" && width(node.box) <= 14) continue;
    if (inSentence(node, blocks)) continue;
    // The same place can be reached with a larger one.
    if (node.el.hasAttribute("href") && largeLinks.has(node.el.getAttribute("href"))) continue;
    const x = (box.left + box.right) / 2;
    const y = (box.top + box.bottom) / 2;
    // A circle of 24 px around the middle may not touch another target, nor the circle of another small one.
    const touches = (other: (typeof all)[number]) => {
      if (other === one || other.node.layer !== node.layer) return false;
      const b = other.box;
      const near = (other.parts ?? [b]).some((r) => Math.hypot(Math.max(r.left - x, x - r.right, 0), Math.max(r.top - y, y - r.bottom, 0)) < MIN / 2 - 0.5) ||
        (isSmall.has(other) && Math.hypot((b.left + b.right) / 2 - x, (b.top + b.bottom) / 2 - y) < MIN - 0.5);
      return near && !isWithin(other.node, node) && !isWithin(node, other.node);
    };
    let crowded = false;
    for (let s = Math.floor((y - MIN) / STRIPE); s <= Math.floor((y + MIN) / STRIPE) && !crowded; s++) crowded = stripes.get(s)?.some(touches) ?? false;
    if (crowded) found.push({ kind: "touch-target", severity: "medium", sure: true, node, box, numbers: { width: round(width(box)), height: round(height(box)), need: MIN } });
  }
  return found;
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
