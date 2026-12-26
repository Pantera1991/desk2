import type { Finding } from "./finding";
import type { PageNode } from "./page";
import { nameOf } from "./problems/controls";
import { say, type Named } from "./say";
import type { Problem, Rect } from "./types";

const short = (text: string, most = 60) => {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > most ? `${clean.slice(0, most - 1).trimEnd()}…` : clean;
};

function what(node: PageNode): Named["what"] {
  const role = node.el.getAttribute("role");
  if (node.tag === "a" || role === "link") return "link";
  if (node.tag === "button" || node.tag === "summary" || role === "button" || role === "tab") return "button";
  if (node.tag === "input" || node.tag === "select" || node.tag === "textarea") return "field";
  if (node.tag === "img" || node.tag === "svg") return "image";
  return node.text ? "text" : "element";
}

const describe = (node: PageNode | null): Named =>
  node ? { text: short(node.text || nameOf(node.el) || node.el.textContent || ""), what: what(node) } : { text: "", what: "element" };

/** Classes that name a thing; states and names made by a build tool change from view to view. */
function classes(el: Element): string[] {
  const list = (el.getAttribute("class") ?? "").split(/\s+/);
  const names: string[] = [];
  for (const name of list) {
    if (/^(is|has)-|active|selected|current|open|hover|focus|enter|leave|dark|light|visible|hidden/i.test(name)) continue;
    const plain = name.replace(/(__|_|--)[A-Za-z0-9]{5,}$/, "");
    if (!/^[a-zA-Z][\w-]*$/.test(plain) || /^(css|sc|jsx|svelte|astro|emotion)-/.test(plain) || /\d{3,}/.test(plain)) continue;
    names.push(plain);
    if (names.length === 2) break;
  }
  return names;
}

const steadyId = (el: Element) => (/^[a-zA-Z][a-zA-Z_-]{1,40}$/.test(el.id) ? el.id : "");

/** The same place in the code gives the same words here on every view: no order numbers, no texts. */
function signature(node: PageNode | null): string {
  const parts: string[] = [];
  for (let n = node; n && parts.length < 4; n = n.parent) {
    if (n.tag === "html" || n.tag === "body") break;
    const id = steadyId(n.el);
    const role = n.el.getAttribute("role") ?? (n.tag === "input" ? n.el.getAttribute("type") : null);
    parts.push(n.tag + (id ? `#${id}` : "") + classes(n.el).map((c) => `.${c}`).join("") + (role ? `[${role}]` : ""));
    if (id) break;
  }
  return parts.join("<");
}

/** A selector that finds this very element; >>> goes into a shadow root or a frame. */
function selector(node: PageNode): string {
  const { el } = node;
  const root = el.getRootNode() as Document | ShadowRoot;
  const parts: string[] = [];
  let path = "";
  for (let n: Element | null = el; n; n = n.parentElement) {
    if (n.id && root.querySelectorAll(`#${CSS.escape(n.id)}`).length === 1) {
      parts.unshift(`#${CSS.escape(n.id)}`);
      path = parts.join(" > ");
      break;
    }
    const siblings = n.parentElement ? [...n.parentElement.children].filter((s) => s.localName === n.localName) : [];
    const some = classes(n).map((c) => `.${CSS.escape(c)}`).join("");
    parts.unshift(CSS.escape(n.localName) + some + (siblings.length > 1 ? `:nth-of-type(${siblings.indexOf(n) + 1})` : ""));
    path = parts.join(" > ");
    if (root.querySelectorAll(path).length === 1) break;
  }
  const host = (root as ShadowRoot).host ?? (root as Document).defaultView?.frameElement;
  if (!host) return path;
  let outer = node.parent;
  while (outer && outer.el !== host) outer = outer.parent;
  return outer ? `${selector(outer)} >>> ${path}` : path;
}

const ORDER = { high: 0, medium: 1, low: 2 };

/** Puts the same defects together: a list of forty rows with one pale colour is one problem. */
export function gather(findings: Finding[]): Problem[] {
  const groups = new Map<string, Finding[]>();
  for (const f of findings) {
    const extra = f.kind === "leak" ? `|${f.numbers.word}` : f.kind === "broken-image" ? `|${f.numbers.file}` : f.variant ? `|${f.variant}` : "";
    const key = f.kind === "page-wide" || f.kind === "loading" ? `${f.kind}|${signature(f.node)}` : `${f.kind}${extra}|${signature(f.node)}`;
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
