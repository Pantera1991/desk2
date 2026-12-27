export interface SelectedLine {
  /** Line number in the file; null for a deleted diff line. */
  n: number | null;
  text: string;
  /** Diff sign (`+`, `-` or a space); absent for plain file lines. */
  sign?: string;
}

export interface SelectionRef {
  path: string;
  start: number;
  end: number;
  text: string;
  /** A view without lines of the file (the outline of a JSON file): only its path can be named. */
  loose?: true;
}

/** Turns selected lines of one file (or diff) into a reference; null when there is nothing to send. */
export function selectionRef(path: string, lines: SelectedLine[]): SelectionRef | null {
  if (!path || lines.length === 0) return null;
  const nums = lines.map((l) => l.n).filter((n): n is number => n !== null);
  return {
    path,
    start: nums.length ? Math.min(...nums) : 0,
    end: nums.length ? Math.max(...nums) : 0,
    text: lines.map((l) => (l.sign !== undefined ? l.sign : "") + l.text).join("\n"),
  };
}

/** The prompt text: where the lines are, then the lines in a fence the text cannot close. */
export function formatSelection(ref: SelectionRef): string {
  const place = ref.loose ? ref.path : ref.start === 0 ? `${ref.path} (deleted lines)` : ref.start === ref.end ? `${ref.path}:${ref.start}` : `${ref.path}:${ref.start}-${ref.end}`;
  const longest = Math.max(2, ...(ref.text.match(/`+/g) ?? []).map((m) => m.length));
  const fence = "`".repeat(longest + 1);
  return `${place}\n${fence}\n${ref.text}\n${fence}\n`;
}

const NOT_AGENTS = new Set(["shell", "run"]);

/** Sessions that can take the selection into their prompt: the active one first, shells and runs left out. */
export function agentTargets<T extends { slug: string; agent: string }>(sessions: T[], activeSlug: string | null): T[] {
  const agents = sessions.filter((s) => !NOT_AGENTS.has(s.agent));
  return [...agents.filter((s) => s.slug === activeSlug), ...agents.filter((s) => s.slug !== activeSlug)];
}

/** The text of a line without its number, as a range: the number is not a part of the file. */
function lineRange(line: HTMLElement): Range {
  const r = document.createRange();
  const code = line.querySelector<HTMLElement>(".rv-source");
  r.selectNodeContents(code ?? line);
  const numbers = code ? [] : [...line.querySelectorAll(".ln")];
  if (numbers.length) r.setStartAfter(numbers[numbers.length - 1]);
  return r;
}

const withoutBreak = (text: string) => text.replace(/\r?\n$/, "");

/** Whether any of the text of the line is selected. A selection that only ends at its beginning takes none of it. */
function touchesText(range: Range, line: Range): boolean {
  const both = line.cloneRange();
  if (range.compareBoundaryPoints(Range.START_TO_START, line) > 0) both.setStart(range.startContainer, range.startOffset);
  if (range.compareBoundaryPoints(Range.END_TO_END, line) < 0) both.setEnd(range.endContainer, range.endOffset);
  return withoutBreak(both.toString()) !== "";
}

/** Reads the current text selection when it lies on lines marked `data-sel-line` inside a `data-sel-path` container. */
export function readDomSelection(sel: Selection | null = typeof window === "undefined" ? null : window.getSelection()): SelectionRef | null {
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  const anchor = range.commonAncestorContainer;
  const el = anchor.nodeType === 1 ? (anchor as Element) : anchor.parentElement;
  const root = el?.closest<HTMLElement>("[data-sel-path]");
  if (!root) return null;
  const path = root.dataset.selPath ?? "";
  const marked = [...root.querySelectorAll<HTMLElement>("[data-sel-line]")];
  if (!marked.length) {
    const text = sel.toString().trim();
    return path && text ? { path, start: 0, end: 0, text, loose: true } : null;
  }
  const lines = marked.filter((line) => range.intersectsNode(line)).map((line) => {
    const own = lineRange(line);
    const raw = line.dataset.selLine ?? "";
    const sign = line.dataset.selSign;
    return { taken: touchesText(range, own), line: { n: raw === "" ? null : Number(raw), text: withoutBreak(own.toString()), ...(sign !== undefined ? { sign } : {}) } };
  });
  // A click three times on a line selects to the beginning of the next one: that one was not picked.
  const first = lines.findIndex((l) => l.taken);
  const last = lines.map((l) => l.taken).lastIndexOf(true);
  return selectionRef(path, (first < 0 ? lines : lines.slice(first, last + 1)).map((l) => l.line));
}
