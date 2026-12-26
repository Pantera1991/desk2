// What an element is called: for a screen reader, and for a sentence in the report.
import { isTyped, type PageNode } from "./page";
import { short } from "./say";

/** A name borrowed from other elements; what somebody has written in one of them is not a name. */
const byId = (el: Element, ids: string) =>
  ids.split(/\s+/).map((id) => {
    const from = (el.getRootNode() as Document | ShadowRoot).getElementById?.(id);
    if (!from) return "";
    return isTyped(from) ? (from.getAttribute("aria-label") ?? "") : from.getAttribute("aria-label")?.trim() || content(from, true);
  }).join(" ").trim();

/** The words that a screen reader finds inside. A borrowed name does not borrow again: it could go round in a circle. */
function content(el: Element, borrowed = false): string {
  let text = "";
  const list = el.localName === "slot" && (el as HTMLSlotElement).assignedNodes().length ? (el as HTMLSlotElement).assignedNodes() : (el.shadowRoot ?? el).childNodes;
  for (const child of list) {
    if (child.nodeType === 3) text += child.nodeValue;
    else if (child.nodeType === 1) {
      const c = child as Element;
      if (c.getAttribute("aria-hidden") === "true" || c.localName === "style" || c.localName === "script") continue;
      // Its own name may count, its content never.
      if (isTyped(c)) {
        text += ` ${c.getAttribute("aria-label") ?? ""}`;
        continue;
      }
      text += ` ${named(c, borrowed) || content(c, borrowed)}`;
    }
    if (/\S/.test(text)) break;
  }
  return text.trim();
}

/** Given on purpose: a label, not the content. */
function named(el: Element, borrowed = false): string {
  const from = borrowed ? null : el.getAttribute("aria-labelledby");
  return (from && byId(el, from)) || el.getAttribute("aria-label")?.trim() || el.getAttribute("alt")?.trim() || (el.localName === "title" ? "" : el.getAttribute("title")?.trim()) || "";
}

/** The name of a control, or an empty text when it has none. */
export function nameOf(el: Element): string {
  const name = named(el);
  if (name) return name;
  const tag = el.localName;
  if (tag === "input" || tag === "select" || tag === "textarea") {
    const field = el as HTMLInputElement;
    for (const label of field.labels ?? []) {
      const text = named(label) || content(label);
      if (text) return text;
    }
    if (field.placeholder?.trim()) return field.placeholder.trim();
    if (tag === "input" && /^(submit|reset)$/.test(field.type)) return field.value || field.type;
    if (tag === "input" && field.type === "button") return field.value.trim();
    return "";
  }
  const role = el.getAttribute("role");
  // What is written in a field is not its name.
  if (role === "textbox" || role === "searchbox" || role === "combobox") return el.getAttribute("aria-placeholder") ?? el.getAttribute("data-placeholder") ?? (role === "combobox" ? content(el) : "");
  return content(el);
}

/** The words that the report quotes. What a person has written somewhere is never among them. */
export function wordsOf(node: PageNode): string {
  let text: string;
  if (node.typed) {
    let field = node;
    while (field.parent?.typed) field = field.parent;
    const el = field.el;
    text = named(el) || (el.localName === "input" || el.localName === "textarea" || el.localName === "select" ? nameOf(el) : (el.getAttribute("aria-placeholder") ?? ""));
  } else if (node.silent) {
    // It, or what is inside, may be a copy of what is typed in a field, also one that nobody sees or that lies elsewhere.
    text = "";
  } else text = node.text || nameOf(node.el);
  return short(text);
}
