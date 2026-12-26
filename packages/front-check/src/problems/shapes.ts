import { parseColor } from "../color";
import { round, type Finding } from "../finding";
import { height, px, width, type PageModel, type PageNode } from "../page";

const seen = ({ tag, style }: PageNode) =>
  tag === "img" || (parseColor(style.backgroundColor)?.[3] ?? 0) > 0.05 || (px(style.borderTopWidth) > 0 && style.borderTopStyle !== "none" && (parseColor(style.borderTopColor)?.[3] ?? 0) > 0.05);

const twins = (page: PageModel, node: PageNode) => {
  const name = node.el.getAttribute("class");
  return page.nodes.filter((n) => n !== node && n.tag === node.tag && n.shown && n.el.getAttribute("class") === name);
};

/** A small circle, such as a radio button or an avatar, that a tight row has pressed into an oval. */
export function squashed(page: PageModel): Finding[] {
  const found: Finding[] = [];
  for (const node of page.nodes) {
    const w = width(node.box);
    const h = height(node.box);
    const long = Math.max(w, h);
    const short = Math.min(w, h);
    // Flatter than this it is a shadow or a line, and one pixel is rounding.
    if (short < 5 || long < 10 || long > 80 || short / long > 0.93 || short / long < 0.4 || long - short < 1.5) continue;
    if (!node.shown || node.moving || node.twisted || node.opacity < 0.1 || node.text) continue;
    const radius = node.style.borderTopLeftRadius;
    const half = /^50%/.test(radius);
    if ((!half && (radius.includes("%") || px(radius) < long / 2)) || !seen(node)) continue;
    const others = twins(page, node);
    const round1 = others.filter((n) => Math.abs(width(n.box) - height(n.box)) < 1 && (Math.abs(width(n.box) - w) < 1 || Math.abs(height(n.box) - h) < 1)).length;
    const alike = others.filter((n) => Math.abs(width(n.box) - w) < 1 && Math.abs(height(n.box) - h) < 1).length;
    // A long rounded shape is a pill, unless its twins are circles. Many equal ovals are meant to be ovals.
    if (half ? alike > 1 && alike >= round1 : round1 < 2 || round1 < alike) continue;
    found.push({ kind: "squashed", severity: "low", sure: true, node, box: node.box, numbers: { width: round(w), height: round(h) } });
  }
  return found;
}
