// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it } from "vitest";
import { startStrayKeys } from "./strayKeys";

let stop: () => void;
beforeEach(() => {
  document.body.innerHTML = '<textarea id="field"></textarea><div class="xterm"><textarea id="terminal"></textarea></div>';
  stop = startStrayKeys();
});
afterEach(() => stop());

/** Whether WebKit would put the text in. */
const goesIn = (data: string | null, inputType = "insertText", id = "field") =>
  document.getElementById(id)!.dispatchEvent(new InputEvent("beforeinput", { data, inputType, bubbles: true, cancelable: true }));

it("types no control character of End, Home and the other keys without a letter (M-41)", () => {
  for (const key of ["\u0004", "\u0001", "\u000b", "\u000c", "\u001b", "\u007f", "\uf72b", "\uf729", "\uf708"]) {
    expect(goesIn(key), key.codePointAt(0)!.toString(16)).toBe(false);
  }
});

it("leaves letters, Tab, Enter, pasted text and the terminal alone", () => {
  for (const text of ["a", "ż", "👍", "\uf8ff", "\t", "\n", "\r\n", "a\u0004b"]) expect(goesIn(text), JSON.stringify(text)).toBe(true);
  expect(goesIn(null, "insertLineBreak")).toBe(true);
  expect(goesIn("\u0004", "insertFromPaste")).toBe(true);
  expect(goesIn("\u0004", "insertText", "terminal")).toBe(true);
});
