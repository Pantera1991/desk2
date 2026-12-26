// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startSelectAll } from "./selectAll";

let stop: () => void;

beforeEach(() => { stop = startSelectAll(true); });
afterEach(() => { stop(); document.body.innerHTML = ""; });

function field(html: string): HTMLTextAreaElement | HTMLInputElement {
  document.body.innerHTML = html;
  const el = document.querySelector<HTMLTextAreaElement | HTMLInputElement>("textarea, input")!;
  el.focus();
  el.setSelectionRange(el.value.length, el.value.length);
  return el;
}

function press(el: Element, init: KeyboardEventInit = {}): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { key: "a", code: "KeyA", metaKey: true, bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(e);
  return e;
}

const selected = (el: HTMLTextAreaElement | HTMLInputElement) => el.value.slice(el.selectionStart!, el.selectionEnd!);

describe("⌘A", () => {
  it("selects the whole text of a message field", () => {
    const el = field('<div class="composer"><textarea>first line\nsecond line</textarea></div>');
    expect(press(el).defaultPrevented).toBe(true);
    expect(selected(el)).toBe("first line\nsecond line");
  });

  it("selects the text of an input, also in a window that keeps its keys to itself", () => {
    const el = field('<div id="dialog"><input value="a name"></div>');
    document.getElementById("dialog")!.addEventListener("keydown", (e) => e.stopPropagation());
    press(el);
    expect(selected(el)).toBe("a name");
  });

  it("leaves the terminal to xterm", () => {
    const el = field('<div class="xterm"><textarea class="xterm-helper-textarea">x</textarea></div>');
    expect(press(el).defaultPrevented).toBe(false);
    expect(selected(el)).toBe("");
  });

  it("leaves chat panes and non-text inputs alone", () => {
    const chat = field('<div class="cx-talk"><textarea>chat text</textarea></div>');
    expect(press(chat).defaultPrevented).toBe(false);
    for (const type of ["radio", "checkbox", "range", "color", "button"]) {
      document.body.innerHTML = `<input type="${type}" value="v">`;
      const el = document.querySelector<HTMLInputElement>("input")!;
      el.focus();
      expect(press(el).defaultPrevented, type).toBe(false);
    }
  });

  it("does nothing outside a field", () => {
    document.body.innerHTML = "<button>b</button>";
    expect(press(document.querySelector("button")!).defaultPrevented).toBe(false);
  });

  it("leaves other chords alone", () => {
    const el = field("<textarea>text</textarea>");
    for (const init of [{ shiftKey: true }, { altKey: true }, { ctrlKey: true }, { metaKey: false }, { metaKey: false, ctrlKey: true }, { key: "b" }]) {
      expect(press(el, init).defaultPrevented).toBe(false);
      expect(selected(el)).toBe("");
    }
  });

  it("leaves Ctrl+A of Windows and Linux to the system", () => {
    stop();
    stop = startSelectAll(false);
    const el = field("<textarea>text</textarea>");
    expect(press(el).defaultPrevented).toBe(false);
  });
});
