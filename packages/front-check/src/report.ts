import type { Finding } from "./finding";
import type { PageNode } from "./page";
import { wordsOf } from "./name";
import { selector, signature } from "./selector";
import { say, type Named } from "./say";
import type { Problem, Rect } from "./types";

function what(node: PageNode): Named["what"] {
  const role = node.el.getAttribute("role");
  if (node.typed) return "field";
  if (node.tag === "a" || role === "link") return "link";
  if (node.tag === "button" || node.tag === "summary" || role === "button" || role === "tab") return "button";
  if (node.tag === "input" || node.tag === "select" || node.tag === "textarea") return "field";
  if (node.tag === "img" || node.tag === "svg") return "image";
  return node.text ? "text" : "element";
}

const describe = (node: PageNode | null): Named => (node ? { text: wordsOf(node), what: what(node) } : { text: "", what: "element" });

const ORDER = { high: 0, medium: 1, low: 2 };

/** Puts the same defects together: a list of forty rows with one pale colour is one problem. */
export function gather(findings: Finding[]): Problem[] {
  const groups = new Map<string, Finding[]>();
  for (const f of findings) {
    const key = [f.kind, f.variant, f.cause ?? signature(f.node)].filter(Boolean).join("|");
    const group = groups.get(key);
    if (group) group.push(f);
    else groups.set(key, [f]);
  }
  const problems: Problem[] = [];
  for (const [key, group] of groups) {
    group.sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
    const first = group[0];
    const places = new Set(group.map((f) => f.node)).size;
    const rects: Rect[] = group.slice(0, 50).map(({ box }) => ({
      x: Math.round(box.left + scrollX),
      y: Math.round(box.top + scrollY),
      width: Math.round(box.right - box.left),
      height: Math.round(box.bottom - box.top),
    }));
    const named = describe(first.node);
    problems.push({
      kind: first.kind,
      severity: first.severity,
      key,
      rects,
      element: first.node ? { selector: selector(first.node), text: named.text } : null,
      numbers: { ...first.numbers, places },
      say: say(first.kind, first.variant, first.numbers, named, places),
    });
  }
  return problems.sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
}
