import { parseColor } from "../color";
import { round, slides, type Finding } from "../finding";
import { signature } from "../selector";
import { cross, height, letters, px, width, type Box, type Line, type PageModel, type PageNode } from "../page";

let pen: CanvasRenderingContext2D | null | undefined;

function measure(text: string, style: CSSStyleDeclaration): TextMetrics | null {
  if (pen === undefined) pen = document.createElement("canvas").getContext("2d");
  if (!pen) return null;
  pen.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  pen.letterSpacing = style.letterSpacing === "normal" ? "0px" : style.letterSpacing;
  return pen.measureText(text);
}

/** The letters themselves: a line also has empty room above and below them. */
export function ink(node: PageNode, line: Line): Box {
  const m = measure(node.text.slice(0, 200), node.style);
  if (!m || !m.fontBoundingBoxAscent) return line;
  const baseline = line.top + (height(line) * m.fontBoundingBoxAscent) / (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent);
  return { left: line.left, right: line.right, top: baseline - m.actualBoundingBoxAscent, bottom: baseline + m.actualBoundingBoxDescent };
}

/** From the node up to the hider, both included. */
function* upTo(node: PageNode, hider: PageNode): Generator<PageNode> {
  for (let n: PageNode | null = node; n; n = n.parent) {
    yield n;
    if (n === hider) return;
  }
}

const clamped = (node: PageNode, hider: PageNode) => {
  for (const n of upTo(node, hider)) if (n.style.webkitLineClamp !== "none") return true;
  return false;
};

/** The text fades away at the edge, so the reader sees that there is more. */
function fades(page: PageModel, node: PageNode, hider: PageNode): boolean {
  for (const n of upTo(node, hider)) if (n.style.maskImage !== "none") return true;
  const gradient = (style: CSSStyleDeclaration) => style.position === "absolute" && style.backgroundImage.includes("gradient");
  for (const child of hider.el.children) {
    const n = page.byElement.get(child);
    if (n && gradient(n.style)) return true;
  }
  const view = hider.el.ownerDocument.defaultView!;
  return ["::before", "::after"].some((pseudo) => gradient(view.getComputedStyle(hider.el, pseudo)));
}

/** Rolled up or rolling out: the button that owns it says so, or it has no height at all. */
const folded = (page: PageModel, hider: PageNode) =>
  height(hider.box) < 4 || width(hider.box) < 4 || (hider.el.id !== "" && page.controls.some((c) => c.el.getAttribute("aria-controls") === hider.el.id && c.el.getAttribute("aria-expanded") === "false"));

const full = (node: PageNode, stop: PageNode) => {
  for (const n of upTo(node, stop)) if (n.el.hasAttribute("title") || n.el.hasAttribute("aria-label") || n.el.hasAttribute("data-tooltip") || n.el.hasAttribute("aria-describedby")) return true;
  const above = stop.parent;
  return above !== null && (above.el.hasAttribute("title") || above.el.hasAttribute("data-tooltip"));
};

/** Draws a box that a person sees as the field of this text. */
function drawn({ style, tag }: PageNode): boolean {
  if (tag === "html" || tag === "body") return false;
  if ((parseColor(style.backgroundColor)?.[3] ?? 0) > 0.05) return true;
  const border = (side: "Left" | "Right") => px(style[`border${side}Width`]) > 0 && style[`border${side}Style`] !== "none" && (parseColor(style[`border${side}Color`])?.[3] ?? 0) > 0.05;
  return border("Left") && border("Right");
}

function spill(node: PageNode, size: number): Finding | null {
  // Most texts lie inside of everything around them: numbers settle that without reading any style.
  let left = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const line of node.lines) {
    left = Math.min(left, line.left);
    right = Math.max(right, line.right);
    bottom = Math.max(bottom, line.bottom);
  }
  let outside = false;
  for (let n: PageNode | null = node; n && !outside; n = n.parent) outside = right > n.box.right + 3 || left < n.box.left - 3 || bottom > n.box.bottom + 3;
  if (!outside) return null;

  let field: PageNode | null = null;
  for (let n: PageNode | null = node; n; n = n.parent) {
    const { style } = n;
    if (style.overflowX !== "visible" || style.overflowY !== "visible") return null;
    if (style.display !== "inline" && style.display !== "contents" && drawn(n)) {
      field = n;
      break;
    }
    // Moved out by hand.
    if (n.position === "absolute" || n.position === "fixed" || style.float !== "none") return null;
    if (n.position === "relative" && ["left", "right", "top", "bottom"].some((side) => px(style.getPropertyValue(side)) !== 0)) return null;
    if (["marginLeft", "marginRight", "marginTop", "marginBottom"].some((side) => px(style[side as "marginLeft"]) < 0)) return null;
    if (style.transform !== "none" || style.translate !== "none") return null;
  }
  if (!field || width(field.box) < 8 || height(field.box) < 8) return null;
  const spare = Math.max(3, size * 0.2);
  let side = 0;
  let down = 0;
  let box: Box = node.lines[0];
  for (const line of node.lines) {
    const out = Math.max(line.right - field.box.right, field.box.left - line.left);
    if (out > Math.max(side, spare)) {
      side = out;
      box = line;
    }
    if (line.bottom > field.box.bottom + spare) {
      const deep = ink(node, line).bottom - field.box.bottom;
      if (deep > Math.max(down, spare)) {
        down = deep;
        if (!side) box = line;
      }
    }
  }
  if (!side && !down) return null;
  return { kind: "text-spill", severity: "medium", sure: true, node, box, numbers: { over: round(Math.max(side, down)) }, variant: side ? "side" : "down" };
}

function cut(page: PageModel, node: PageNode, size: number): Finding | null {
  const { reach, hidesX, hidesY } = node.inside;

  if (hidesX) {
    let dots: PageNode | null = null;
    for (const n of upTo(node, hidesX)) if (n.style.textOverflow === "ellipsis" && n.style.overflowX !== "visible") dots ??= n;
    if (dots) {
      const wide = dots.el.scrollWidth - dots.el.clientWidth;
      if (wide <= 1 || full(node, dots) || slides(node, hidesX) || width(dots.box) < 4) return null;
      const share = dots.el.clientWidth / dots.el.scrollWidth;
      return { kind: "text-ellipsis", severity: "low", sure: false, node, box: dots.box, numbers: { visible: round(share * 100) } };
    }
    const spare = Math.max(2, size * 0.2);
    let worst = 0;
    let box: Box | null = null;
    for (const line of node.lines) {
      const right = line.right - reach.right;
      const left = reach.left - line.left;
      const lost = Math.max(right, left);
      if (lost <= Math.max(worst, spare) || width(line) - lost < 3 || line.bottom <= reach.top + 2 || line.top >= reach.bottom - 2) continue;
      worst = lost;
      box = cross(line, reach);
    }
    if (box && !slides(node, hidesX) && !fades(page, node, hidesX) && !folded(page, hidesX) && !clamped(node, hidesX))
      return { kind: "text-cut", severity: "high", sure: true, node, box, numbers: { lost: round(worst) }, variant: "side" };
  }

  if (hidesY) {
    let found: { box: Box; share: number; variant: string } | null = null;
    let whole = 0;
    let gone = 0;
    for (const line of node.lines) {
      if (line.bottom <= reach.bottom && line.top >= reach.top) {
        whole++;
        continue;
      }
      const letter = ink(node, line);
      const tall = height(letter);
      const lost = Math.max(letter.bottom - reach.bottom, reach.top - letter.top);
      if (lost <= Math.max(1.5, size * 0.12)) whole++;
      else if (tall - lost < 1.5) gone++;
      else found ??= { box: cross(line, reach), share: lost / tall, variant: "half" };
    }
    // Room for one line, and the text needed more.
    if (!found && whole > 0 && gone > 0 && height(hidesY.box) < 2 * height(node.lines[0]) + 8) found = { box: node.lines[0], share: gone / (whole + gone), variant: "lines" };
    if (found && !clamped(node, hidesY) && !slides(node, hidesY) && !fades(page, node, hidesY) && !folded(page, hidesY))
      return { kind: "text-cut", severity: "high", sure: true, node, box: found.box, numbers: { lost: round(found.share * 100) }, variant: found.variant };
  }
  return null;
}

function hint(node: PageNode): Finding | null {
  const el = node.el as HTMLInputElement;
  if (!el.placeholder || el.value || node.tag !== "input") return null;
  const { style } = node;
  // Not clientWidth: for a field Chrome already leaves the padding out of it.
  const room = width(node.box) - px(style.borderLeftWidth) - px(style.borderRightWidth) - px(style.paddingLeft) - px(style.paddingRight);
  const need = measure(el.placeholder, style)?.width ?? 0;
  if (room < 8 || need - room < Math.max(3, px(style.fontSize) * 0.3) || style.textOverflow === "ellipsis" || el.title) return null;
  return { kind: "text-cut", severity: "medium", sure: true, node, box: node.box, numbers: { lost: round(need - room) }, variant: "hint" };
}

/** A picture of a screen, cropped on purpose: one frame cuts three different things, or the same content on two opposite sides. */
function cropped(page: PageModel, hider: PageNode, cuts: Finding[]): boolean {
  const different = new Set(cuts.map((f) => signature(f.node)));
  const { reach } = hider.inside;
  const media = new Set(page.media);
  // Everything around the text sticks out on both sides: moved there by hand, or centred to be cropped.
  for (const f of cuts) {
    if (f.node === hider) continue;
    for (let n = f.node!.parent; n && n !== hider; n = n.parent) {
      if (f.variant === "side" ? n.box.left < reach.left - 8 && n.box.right > reach.right + 8 : n.box.top < reach.top - 8 && n.box.bottom > reach.bottom + 8) return true;
    }
  }
  let above = false;
  let below = false;
  for (let i = hider.order + 1; i < page.nodes.length; i++) {
    const node = page.nodes[i];
    if (node.depth <= hider.depth) break;
    if (node.lost) different.add(signature(node));
    if (!node.text && !media.has(node)) continue;
    above ||= node.box.top < reach.top - 3;
    below ||= node.box.bottom > reach.bottom + 3;
  }
  return different.size >= 3 || (above && below);
}

export function textProblems(page: PageModel): Finding[] {
  const found: Finding[] = [];
  const cuts = new Map<PageNode, Finding[]>();
  for (const node of page.texts) {
    // Hidden from screen readers: a drawing made of text, cut to fit the picture.
    if (node.moving || node.twisted || node.code || node.silent || node.opacity < 0.1 || !letters(node.text)) continue;
    const size = px(node.style.fontSize);
    if (size < 5) continue;
    const one = cut(page, node, size) ?? spill(node, size);
    if (!one) continue;
    found.push(one);
    if (one.kind === "text-cut") {
      const hider = (one.variant === "side" ? node.inside.hidesX : node.inside.hidesY)!;
      cuts.set(hider, [...(cuts.get(hider) ?? []), one]);
    }
  }
  for (const [hider, list] of cuts) if (cropped(page, hider, list)) for (const f of list) f.sure = false;
  for (const node of page.controls) {
    if (node.shown && !node.moving && !node.twisted && width(node.box) > 0) {
      const one = hint(node);
      if (one) found.push(one);
    }
  }
  return found;
}
