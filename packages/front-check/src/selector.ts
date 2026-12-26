// Where an element is: for a machine that has to find it, and for joining the same defect across views.
import type { PageNode } from "./page";

/** Classes that name a thing; states and names made by a build tool change from view to view. */
function classes(el: Element): string[] {
  const names: string[] = [];
  for (const name of el.classList) {
    if (/^(is|has)-|active|selected|current|open|hover|focus|enter|leave|dark|light|visible|hidden/i.test(name)) continue;
    const plain = name.replace(/(__|_|--)[A-Za-z0-9]{5,}$/, "");
    if (!/^[a-zA-Z][\w-]*$/.test(plain) || /^(css|sc|jsx|svelte|astro|emotion)-/.test(plain) || /\d{3,}/.test(plain)) continue;
    names.push(plain);
    if (names.length === 2) break;
  }
  return names;
}

/** An id made of words. One like mwDA or a1b2 is made up anew for every element. */
const steadyId = (el: Element) => (/^[a-z]{3,}([-_][a-z]{2,})*$/.test(el.id) ? el.id : "");

/** The same place in the code gives the same words here on every view: no order numbers, no texts. */
export function signature(node: PageNode | null): string {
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
export function selector(node: PageNode): string {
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
    const { localName, classList } = n;
    const siblings = n.parentElement ? [...n.parentElement.children].filter((s) => s.localName === localName) : [];
    const some = classes(n).filter((c) => classList.contains(c)).map((c) => `.${CSS.escape(c)}`).join("");
    parts.unshift(CSS.escape(localName) + some + (siblings.length > 1 ? `:nth-of-type(${siblings.indexOf(n) + 1})` : ""));
    path = parts.join(" > ");
    if (root.querySelectorAll(path).length === 1) break;
  }
  const host = (root as ShadowRoot).host ?? (root as Document).defaultView?.frameElement;
  if (!host) return path;
  let outer = node.parent;
  while (outer && outer.el !== host) outer = outer.parent;
  return outer ? `${selector(outer)} >>> ${path}` : path;
}
