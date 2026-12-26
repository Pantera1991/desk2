/**
 * The same words as FrontKind in packages/protocol/src/front.ts, which decides. Two differences:
 * "squashed" is not there yet, and "odd-one" is only there, because nothing here looks for it.
 */
export type Kind =
  | "page-wide"
  | "text-cut"
  | "text-spill"
  | "text-ellipsis"
  | "overlap"
  | "off-screen"
  | "contrast"
  | "touch-target"
  | "broken-image"
  | "blank"
  | "loading"
  | "leak"
  | "no-name"
  | "squashed"
  | "js-error"
  | "request-failed"
  | "dead-click";

export type Severity = "high" | "medium" | "low";

/** In CSS pixels of the whole page, so it stays right after scrolling. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Problem {
  kind: Kind;
  severity: Severity;
  /** The same defect on another view, width or theme has the same key. */
  key: string;
  /** Every place on this page, the worst one first. */
  rects: Rect[];
  /** Null when the problem is about the whole page or comes from outside of it. */
  element: { selector: string; text: string } | null;
  /** What the sentence is built from. */
  numbers: Record<string, number | string>;
  say: { pl: string; en: string };
}

export interface Report {
  /** Safe to show to a person as they are. */
  problems: Problem[];
  /** Suspicions: a rule alone cannot settle them, so an AI or a person should look first. */
  review: Problem[];
  /** How many things are still coming in with an animation. They were left out: check again when it is 0. */
  settling: number;
  ms: number;
  view: { width: number; height: number; pageWidth: number; pageHeight: number };
}

export interface Options {
  /** Judge the size of touch targets. By default: a coarse pointer or a window at most 600 px wide. */
  touch?: boolean;
  /** How long the page has been given to settle. By default the time since it was opened; pass it after a route change. */
  waitedMs?: number;
  /** Kinds to leave out. */
  skip?: Kind[];
}
