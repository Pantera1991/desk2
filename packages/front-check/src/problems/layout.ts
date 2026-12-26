import { parseColor } from "../color";
import { round, slides, type Finding } from "../finding";
import { wordsOf } from "../name";
import { area, branches, cross, height, holds, isAbove, isWithin, letters, px, width, type Box, type PageModel, type PageNode } from "../page";

/** The page is wider than the window, and what makes it so. */
export function wide(page: PageModel): Finding[] {
  const root = document.scrollingElement ?? document.documentElement;
  const over = root.scrollWidth - root.clientWidth;
  if (over <= 1 || page.fixedX) return [];
  const rtl = getComputedStyle(document.documentElement).direction === "rtl";
  // How far each element reaches past the edge.
  const past = (node: PageNode): number => {
    if (!node.clip.widensPage || node.layer?.position === "fixed" || !node.shown) return 0;
    let edge = rtl ? page.window.left - node.box.left : node.box.right - page.window.right;
    if (node.lines.length && node.inside.widensPage) for (const line of node.lines) edge = Math.max(edge, rtl ? page.window.left - line.left : line.right - page.window.right);
    return edge + (rtl ? -scrollX : scrollX);
  };
  let worst: PageNode | null = null;
  let most = 1;
  for (const node of page.nodes) {
    // The first one in the document that reaches this far is the outermost.
    const edge = node.tag === "html" ? 0 : past(node);
    if (edge > most + 1) {
      most = edge;
      worst = node;
    }
  }
  const box: Box = worst?.box ?? page.window;
  return [{ kind: "page-wide", severity: over > 24 ? "high" : "medium", sure: true, node: worst, box, numbers: { over, window: root.clientWidth } }];
}

/** Buttons, links and text that stick out of the screen with no way to scroll to them. */
export function offScreen(page: PageModel): Finding[] {
  const found: Finding[] = [];
  const reported = new Set<PageNode>();
  const inReported = (node: PageNode) => {
    for (let n: PageNode | null = node; n; n = n.parent) if (reported.has(n)) return true;
    return false;
  };
  const test = (node: PageNode, box: Box, reach: Box, hidesX: PageNode | null, hidesY: PageNode | null, text: boolean) => {
    const w = width(box);
    const h = height(box);
    if (w < 4 || h < 4) return;
    const x = Math.max(reach.left - box.left, box.right - reach.right, 0);
    const y = Math.max(reach.top - box.top, box.bottom - reach.bottom, 0);
    // Wholly outside is a closed menu; a few pixels are a matter of taste.
    if (w - x < 3 || h - y < 3) return;
    const lostX = x > Math.max(4, w * 0.08);
    const lostY = y > Math.max(4, h * (text ? 0.35 : 0.15));
    if (!lostX && !lostY) return;
    const hider = lostX ? hidesX : hidesY;
    // Text that an element hides is a cut text, not a place off the screen.
    if (text && hider) return;
    if (slides(node, hider) || (hider && (height(hider.box) < 4 || width(hider.box) < 4))) return;
    reported.add(node);
    const share = 1 - ((w - x) * (h - y)) / (w * h);
    found.push({ kind: "off-screen", severity: "high", sure: true, node, box, numbers: { hidden: Math.max(1, round(share * 100)) }, variant: hider ? "field" : "window" });
  };
  for (const node of page.controls) {
    if (!node.shown || node.moving || node.twisted || node.silent || node.opacity < 0.1 || inReported(node)) continue;
    test(node, node.box, node.clip.reach, node.clip.hidesX, node.clip.hidesY, false);
  }
  for (const node of page.texts) {
    if (node.moving || node.twisted || node.silent || node.opacity < 0.1 || !letters(node.text) || inReported(node)) continue;
    for (const line of node.lines) {
      if (reported.has(node)) break;
      test(node, line, node.inside.reach, node.inside.hidesX, node.inside.hidesY, true);
    }
  }
  return found;
}

interface Item {
  node: PageNode;
  box: Box;
  text: boolean;
}

const solid = (node: PageNode) => (node.shown && node.opacity > 0.9 && (parseColor(node.style.backgroundColor)?.[3] ?? 0) > 0.9) || (node.tag === "img" && node.shown);

const painted = (node: PageNode) =>
  (parseColor(node.style.backgroundColor)?.[3] ?? 0) > 0.1 || (px(node.style.borderLeftWidth) > 0 && px(node.style.borderRightWidth) > 0 && (parseColor(node.style.borderLeftColor)?.[3] ?? 0) > 0.1) || node.style.backgroundImage !== "none";

export function overlaps(page: PageModel): Finding[] {
  const items: Item[] = [];
  const usable = (node: PageNode) => node.shown && !node.moving && !node.twisted && !node.silent && node.opacity > 0.15;
  for (const node of page.texts) {
    if (!usable(node) || !letters(node.text) || (parseColor(node.style.color)?.[3] ?? 1) < 0.1) continue;
    for (const line of node.lines) {
      // About where the letters are: a line also has room above and below them.
      const h = height(line);
      const box = cross({ left: line.left, right: line.right, top: line.top + h * 0.2, bottom: line.bottom - h * 0.18 }, node.inside.see);
      if (width(box) > 2 && height(box) > 2) items.push({ node, box, text: true });
    }
  }
  for (const node of page.controls) {
    // A link that wraps has a rectangle much larger than itself.
    if (!usable(node) || node.style.display === "inline" || !painted(node)) continue;
    const box = cross(node.box, node.clip.see);
    if (width(box) > 6 && height(box) > 6) items.push({ node, box, text: false });
  }
  items.sort((a, b) => a.box.top - b.box.top);

  const found: Finding[] = [...drawnOver(page, items), ...buried(page, items)];
  const active: Item[] = [];
  for (const item of items) {
    let kept = 0;
    for (const other of active) {
      if (other.box.bottom <= item.box.top) continue;
      active[kept++] = other;
      if (other.box.right <= item.box.left || other.box.left >= item.box.right) continue;
      const one = pair(item, other);
      if (one) found.push(one);
    }
    active.length = kept;
    active.push(item);
  }
  return found;
}

/** The edge of a drawing or a photo runs through a line of text. Only a suspicion: its edge may be transparent. */
function drawnOver(page: PageModel, items: Item[]): Finding[] {
  const found: Finding[] = [];
  for (const media of page.media) {
    const box = cross(media.box, media.clip.see);
    if (media.moving || media.twisted || media.opacity < 0.15 || width(box) < 40 || height(box) < 30) continue;
    for (const { node, box: line, text } of items) {
      if (line.top >= box.bottom) break;
      if (!text || line.bottom <= box.top || line.left >= box.right || line.right <= box.left) continue;
      const common = cross(line, box);
      if (width(common) < 6 || width(common) > width(line) * 0.6 || height(common) < height(line) * 0.6) continue;
      if (node.layer !== media.layer || isWithin(node, media)) continue;
      found.push({ kind: "overlap", severity: "medium", sure: false, node, box: common, numbers: { pixels: round(width(common)) }, variant: "drawing" });
    }
  }
  return found;
}

/** A text runs out of its own box and under the card next to it. */
function buried(page: PageModel, items: Item[]): Finding[] {
  const found: Finding[] = [];
  const done = new Set<PageNode>();
  for (const { node, box, text } of items) {
    if (!text || done.has(node) || node.silent || (box.right <= node.box.right + 3 && box.left >= node.box.left - 3)) continue;
    // What comes later in the page is painted later, when neither is lifted by hand.
    for (let i = node.order + 1; i < page.nodes.length; i++) {
      const lid = page.nodes[i];
      const common = cross(lid.box, box);
      if (width(common) < 4 || height(common) < height(box) * 0.6 || lid.position !== "static" || lid.layer !== node.layer || lid.moving || !solid(lid) || isWithin(lid, node)) continue;
      const share = width(common) / width(box);
      if (share > 0.92 || !isAbove(lid, node)) continue;
      done.add(node);
      found.push({ kind: "overlap", severity: "high", sure: true, node, box, numbers: { hidden: Math.max(1, round(share * 100)) }, variant: "covered" });
      break;
    }
  }
  return found;
}

/** Two bars that float on their own: a text shows through another one when neither has a background. */
function through(top: Item, low: Item, way: PageNode[]): Finding | null {
  if (!top.text || !low.text) return null;
  const common = cross(top.box, low.box);
  if (area(common) < Math.min(area(top.box), area(low.box)) * 0.12) return null;
  if (way.some((n) => painted(n) || n.style.backdropFilter !== "none" || n.style.maskImage !== "none")) return null;
  return { kind: "overlap", severity: "medium", sure: false, node: top.node, box: common, numbers: { other: wordsOf(low.node), pixels: round(Math.min(width(common), height(common))) }, variant: "texts" };
}

function pair(a: Item, b: Item): Finding | null {
  if (a.node === b.node) return null;
  const common = cross(a.box, b.box);
  if (width(common) < 3 || height(common) < 3) return null;
  if (isWithin(a.node, b.node) || isWithin(b.node, a.node)) return null;
  const ways = branches(a.node, b.node);
  const aOver = isAbove(a.node, b.node, ways);
  const [top, low] = aOver ? [a, b] : [b, a];
  const way = aOver ? ways.a : ways.b;
  if (a.node.layer !== b.node.layer) return through(top, low, way);
  // What the upper one brings with it hides the lower one.
  const lid = way.find((n) => solid(n) && area(cross(n.box, common)) > area(common) * 0.6);

  if (top.text && low.text && !lid) {
    if (area(common) < Math.min(area(a.box), area(b.box)) * 0.12) return null;
    return { kind: "overlap", severity: "high", sure: true, node: top.node, box: common, numbers: { other: wordsOf(low.node), pixels: round(Math.min(width(common), height(common))) }, variant: "texts" };
  }
  if (low.text && lid) {
    const share = area(cross(lid.box, low.box)) / area(low.box);
    if (share < 0.08 || share > 0.92) return null;
    // A list or a card opened over the page is large, a button laid on a text is not.
    const lifted = way.some((n) => (n.position === "absolute" && n.style.zIndex !== "auto" && Number(n.style.zIndex) > 0) || n.style.boxShadow !== "none");
    if (lifted || height(lid.box) > 3.5 * height(low.box) + 12) return null;
    return { kind: "overlap", severity: "high", sure: true, node: low.node, box: low.box, numbers: { other: wordsOf(top.node), hidden: round(share * 100) }, variant: "covered" };
  }
  // A text runs over the edge of somebody else's button, and nobody placed either of them by hand.
  if (top.text !== low.text) {
    const button = top.text ? low : top;
    const words = top.text ? top : low;
    if (lid || width(common) < 6 || height(common) < 5 || holds(button.box, words.box, 2) || [...ways.a, ...ways.b].some((n) => n.position !== "static")) return null;
    return { kind: "overlap", severity: "high", sure: true, node: button.node, box: common, numbers: { other: wordsOf(words.node), pixels: round(Math.min(width(common), height(common))) }, variant: "controls" };
  }
  if (!top.text && !low.text) {
    if (width(common) < 5 || height(common) < 5 || holds(a.box, b.box, 2) || holds(b.box, a.box, 2)) return null;
    if (area(common) < Math.min(area(a.box), area(b.box)) * 0.1) return null;
    return { kind: "overlap", severity: "high", sure: true, node: top.node, box: common, numbers: { other: wordsOf(low.node), pixels: round(Math.min(width(common), height(common))) }, variant: "controls" };
  }
  return null;
}
