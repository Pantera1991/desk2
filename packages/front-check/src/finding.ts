import { width, type Box, type PageNode } from "./page";
import type { Kind, Severity } from "./types";

/** One place with a defect, before the same defects are put together. */
export interface Finding {
  kind: Kind;
  severity: Severity;
  /** False: it goes to `review`. */
  sure: boolean;
  /** Null: the whole page. */
  node: PageNode | null;
  box: Box;
  numbers: Record<string, number | string>;
  /** Which sentence, when a kind has more than one. */
  variant?: string;
  /** Places with the same cause are one problem, wherever they are. By default the place in the code decides. */
  cause?: string;
}

export const round = (value: number, digits = 0) => Number(value.toFixed(digits));

const SLIDER = /carousel|slider|slideshow|swiper|slick|splide|embla|marquee|ticker|gallery/i;

/** One of a row of equal cards, and another card of that row is wholly out of sight: a strip to slide. */
function inStrip(node: PageNode, hider: PageNode | null): boolean {
  const reach = hider ? hider.inside.reach : node.inside.reach;
  for (let n: PageNode | null = node; n && n !== hider; n = n.parent) {
    const parent = n.el.parentElement;
    if (!parent || parent.children.length < 3) continue;
    const wide = width(n.box);
    if (wide < 60) continue;
    // Inside a frame the box counts from the top window.
    const dx = n.box.left - n.el.getBoundingClientRect().left;
    let same = 0;
    let away = false;
    for (const other of parent.children) {
      if (other.localName !== n.tag) continue;
      const r = other.getBoundingClientRect();
      if (Math.abs(r.width - wide) > 1.5) continue;
      same++;
      if (r.left + dx >= reach.right - 1 || r.right + dx <= reach.left + 1) away = true;
    }
    if (same >= 3 && away) return true;
  }
  return false;
}

/** Moved from its place. A library often leaves a transform that moves nothing. */
const shifted = (style: CSSStyleDeclaration) =>
  (style.transform !== "none" && style.transform !== "matrix(1, 0, 0, 1, 0, 0)") || (style.translate !== "none" && !/^0px( 0px)*$/.test(style.translate)) || style.willChange.includes("transform");

/** Something between the node and the one that hides it slides on purpose. */
export function slides(node: PageNode, hider: PageNode | null): boolean {
  let n: PageNode | null = node;
  while (n) {
    const { style, el } = n;
    if (n !== hider && shifted(style)) return true;
    if (style.scrollSnapAlign !== "none" || style.scrollSnapType !== "none") return true;
    if (SLIDER.test(el.getAttribute("class") ?? "") || SLIDER.test(el.getAttribute("aria-roledescription") ?? "")) return true;
    if (n === hider) break;
    n = n.parent;
  }
  // The label often sits on the section around the strip.
  const around = hider?.parent;
  if (around && SLIDER.test(`${around.el.getAttribute("class") ?? ""} ${around.el.getAttribute("aria-roledescription") ?? ""}`)) return true;
  return inStrip(node, hider);
}
