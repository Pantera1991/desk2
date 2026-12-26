import type { Box, PageNode } from "./page";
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

const SLIDER = /carousel|slider|swiper|slick|splide|embla|marquee|ticker/i;

/** Something between the node and the one that hides it slides on purpose. */
export function slides(node: PageNode, hider: PageNode | null): boolean {
  let n: PageNode | null = node;
  while (n) {
    const { style, el } = n;
    if (n !== hider || hider === null) {
      if (style.transform !== "none" || style.translate !== "none" || style.willChange.includes("transform")) return true;
    }
    if (style.scrollSnapAlign !== "none" || style.scrollSnapType !== "none") return true;
    if (SLIDER.test(el.getAttribute("class") ?? "") || SLIDER.test(el.getAttribute("aria-roledescription") ?? "")) return true;
    if (n === hider) break;
    n = n.parent;
  }
  // The label often sits on the section around the strip.
  const around = hider?.parent;
  return around ? SLIDER.test(`${around.el.getAttribute("class") ?? ""} ${around.el.getAttribute("aria-roledescription") ?? ""}`) : false;
}
