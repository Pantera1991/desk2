// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startArrowText } from "./arrowText";

let stop: () => void;
const modify = vi.fn();

beforeEach(() => {
  modify.mockClear();
  vi.spyOn(window, "getSelection").mockReturnValue({ modify } as unknown as Selection);
  stop = startArrowText();
});
afterEach(() => { stop(); vi.restoreAllMocks(); document.body.innerHTML = ""; });

function field(html = "<textarea>text</textarea>") {
  document.body.innerHTML = html;
  return document.querySelector("textarea")!;
}
/** True: the text did not get into the field. */
function insert(el: Element, data: string, inputType = "insertText") {
  const e = new InputEvent("beforeinput", { data, inputType, bubbles: true, cancelable: true });
  el.dispatchEvent(e);
  return e.defaultPrevented;
}
const press = (el: Element, init: KeyboardEventInit) => el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));

describe("an arrow that macOS hands over as text", () => {
  it.each([
    ["\uf700", "backward", "line"], ["\uf701", "forward", "line"],
    ["\uf702", "backward", "character"], ["\uf703", "forward", "character"],
  ])("moves the cursor instead of writing a box (%j)", (data, direction, by) => {
    expect(insert(field(), data)).toBe(true);
    expect(modify).toHaveBeenCalledExactlyOnceWith("move", direction, by);
  });

  it("selects with Shift", () => {
    const el = field();
    press(el, { key: "ArrowLeft", shiftKey: true });
    insert(el, "\uf702");
    expect(modify).toHaveBeenCalledExactlyOnceWith("extend", "backward", "character");
  });

  it("only drops the character when the app has used the key itself", () => {
    const el = field();
    el.addEventListener("keydown", (e) => e.preventDefault());
    press(el, { key: "ArrowUp" });
    expect(insert(el, "\uf700")).toBe(true);
    expect(modify).not.toHaveBeenCalled();
  });

  it("drops other function keys", () => {
    expect(insert(field(), "\uf708")).toBe(true);
    expect(modify).not.toHaveBeenCalled();
  });

  it("leaves text, the Apple logo, pasted text and terminals alone", () => {
    const el = field();
    for (const text of ["a", "ą", "\uf8ff", "a\uf700"]) expect(insert(el, text), text).toBe(false);
    expect(insert(el, "\uf700", "insertFromPaste")).toBe(false);
    expect(insert(field('<div class="xterm"><textarea></textarea></div>'), "\uf700")).toBe(false);
  });
});
