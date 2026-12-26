import { isMac } from "./platform";

type Key = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

/** ⌘Enter, and Ctrl+Enter on Windows and Linux: a new line in a message. Shift+Enter does it by itself. */
export function startsNewLine(e: Key, mac: boolean = isMac()): boolean {
  return e.key === "Enter" && !e.shiftKey && !e.altKey && (mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);
}

/** Puts a new line in at the cursor, as Shift+Enter does. */
export function insertNewLine(el: HTMLTextAreaElement) {
  // Goes through the editor, so the undo history stays whole.
  if (document.execCommand?.("insertLineBreak")) return;
  const caret = el.selectionStart + 1;
  el.setRangeText("\n", el.selectionStart, el.selectionEnd);
  el.setSelectionRange(caret, caret);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}
