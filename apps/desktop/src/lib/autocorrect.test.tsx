// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isSafe, startAutocorrect, wordBefore, writesProse } from "./autocorrect";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const WORDS: Record<string, string> = { iwesz: "wiesz", poprawe: "poprawę", wszedzie: "wszędzie", pnpm: "ppm", apka: "arka", sposb: "sposób", kturym: "którym" };
const ask = vi.fn(async (word: string): Promise<string | null> => WORDS[word] ?? null);
const sent = vi.fn();
let root: Root, field: HTMLTextAreaElement, stop: () => void;

function Composer() {
  const [text, setText] = useState("");
  const send = () => { sent(text); setText(""); };
  return (
    <div className="composer">
      <textarea value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) send(); }} />
      <button className="attach" /><button className="send" onClick={send} />
    </div>
  );
}
const set = (value: string, inputType: string, data: string | null) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
  field.setSelectionRange(value.length, value.length);
  field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType, data }));
});
const later = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
/** Lets the tasks run that a key has put behind itself, no clock: timers of 0 ms come in the order they were made. One of them may ask for the next. */
const tasks = () => act(async () => { for (let i = 0; i < 4; i++) await later(0); });
const type = async (text: string) => { for (const c of text) { await set(field.value + c, "insertText", c); await tasks(); } };
const enter = () => act(async () => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
const undo = () => act(async () => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true })));
const press = (selector: string) => act(async () => {
  const button = document.querySelector<HTMLElement>(selector)!;
  button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  button.click();
});
const pause = () => act(async () => void await later(200));

beforeEach(async () => {
  localStorage.clear();
  localStorage.setItem("desk2.prefs", JSON.stringify({ lang: "pl" }));
  ask.mockReset().mockImplementation(async (word) => WORDS[word] ?? null); sent.mockClear();
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<Composer />));
  field = host.querySelector("textarea")!;
  field.focus();
  stop = startAutocorrect(ask);
});
afterEach(async () => { stop(); await act(async () => root.unmount()); document.body.innerHTML = ""; });

describe("autocorrect", () => {
  it("corrects a finished word and keeps the caret where the owner writes", async () => {
    await type("a iwesz co wszedzie, ");
    expect(field.value).toBe("a wiesz, co wszędzie, ");
    expect(field.selectionStart).toBe(field.value.length);
  });

  it("changes nothing while the key is still handled, or WebKit would undo the typing with the correction", async () => {
    await type("mam juz");
    await set("mam juz ", "insertText", " ");
    expect(field.value).toBe("mam juz ");
    await tasks();
    expect(field.value).toBe("mam już ");
    // The next key does not wait for that task.
    await type("i juz");
    await set("mam już i juz ", "insertText", " ");
    await enter();
    expect(sent).toHaveBeenCalledWith("mam już i już ");
  });

  it("corrects the last word also when Enter comes right after it, and sends the message once", async () => {
    let answer = (_: string | null) => {};
    ask.mockImplementation((word) => word === "wszedzie" ? new Promise((done) => { answer = done; }) : Promise.resolve(null));
    await type("szukaj wszedzie");
    await enter();
    expect(sent).not.toHaveBeenCalled();
    await act(async () => answer("wszędzie"));
    expect(sent.mock.calls).toEqual([["szukaj wszędzie"]]);
    await pause();
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("sends the message once when the checker is silent, Enter is pressed twice or the owner writes on", async () => {
    ask.mockImplementation(() => new Promise(() => {}));
    await type("szukaj wszedzie");
    await enter();
    await pause();
    expect(sent.mock.calls).toEqual([["szukaj wszedzie"]]);

    await type("drugi sposb");
    await enter();
    await enter();
    await pause();
    expect(sent.mock.calls.slice(1)).toEqual([["drugi sposb"]]);

    await type("trzeci kturym");
    await enter();
    await act(async () => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true })));
    await type("a");
    expect(sent.mock.calls.slice(2)).toEqual([["trzeci kturym"]]);
    expect(field.value).toBe("a");
  });

  it("puts no mark at the end when Cmd+Enter only starts a new line", async () => {
    const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    field.dataset.modEnter = "newline";
    await type("czy to jest dobre");
    await act(async () => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true })));
    expect(sent).toHaveBeenLastCalledWith("czy to jest dobre");
    await type("czy to jest dobre");
    await enter();
    expect(sent).toHaveBeenLastCalledWith("czy to jest dobre?");
    platform.mockRestore();
  });

  it("corrects the last word before Enter sends it", async () => {
    await type("to do poprawe");
    await pause();
    await enter();
    expect(sent).toHaveBeenCalledWith("to do poprawę.");
  });

  it("leaves technical words, code, paths and names", async () => {
    const text = "pnpm apka `iwesz poprawe` src/poprawe @iwesz poprawe.ts --iwesz ";
    await type(text);
    expect(field.value).toBe(text);
  });

  it("fixes words of this work without the checker", async () => {
    await type("promtow juz ");
    expect(field.value).toBe("promptów już ");
  });

  it("does not insist after an undo or when the word is written again", async () => {
    await type("sposb ");
    expect(field.value).toBe("sposób ");
    await act(async () => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true })));
    expect(field.value).toBe("sposb ");
    expect(field.selectionStart).toBe(6);
    await type("sposb ");
    expect(field.value).toBe("sposb sposb ");
    await set("", "deleteContentBackward", null);
    await type("iwesz ");
    await set("", "deleteContentBackward", null);
    await type("iwesz iwesz ");
    expect(field.value).toBe("iwesz iwesz ");
  });

  it("leaves a command of the shell as it was written, also with a quick Enter", async () => {
    await type("! echo juz iwesz ");
    await pause();
    await type("poprawe");
    await enter();
    expect(sent.mock.calls).toEqual([["! echo juz iwesz poprawe"]]);
    expect(ask).not.toHaveBeenCalled();
    // Made a command while the checker still thinks about its last word.
    let answer!: (word: string) => void;
    ask.mockImplementationOnce(() => new Promise((done) => { answer = done; }));
    await type("rm iwesz ");
    await set("!rm iwesz ", "insertText", "!");
    await act(async () => answer("wiesz"));
    await enter();
    expect(sent.mock.calls[1]).toEqual(["!rm iwesz "]);
    // The next message is corrected again.
    await type("poprawe ");
    expect(field.value).toBe("poprawę ");
  });

  it("is quiet when it is off, and after a paste", async () => {
    await set("iwesz ", "insertFromPaste", null);
    expect(field.value).toBe("iwesz ");
    localStorage.setItem("desk2.prefs", JSON.stringify({ lang: "pl", autocorrect: false }));
    await set("", "deleteContentBackward", null);
    await type("iwesz juz ");
    expect(field.value).toBe("iwesz juz ");
    expect(ask).not.toHaveBeenCalled();
  });

  it("does not touch a text that changed before the answer came", async () => {
    let answer!: (word: string) => void;
    ask.mockImplementationOnce(() => new Promise((done) => { answer = done; }));
    await type("iwesz ");
    await set("", "deleteContentBackward", null);
    await act(async () => answer("wiesz"));
    expect(field.value).toBe("");
  });

  it("puts a comma in while the owner writes on, once", async () => {
    await type("myślę że działa ale wolno");
    expect(field.value).toBe("myślę, że działa, ale wolno");
    expect(field.selectionStart).toBe(field.value.length);
  });

  it("corrects a word and then puts the comma it asks for", async () => {
    await type("ekran w kturym jest ");
    expect(field.value).toBe("ekran, w którym jest ");
  });

  it("finds the word again when a comma moved it before the checker answered", async () => {
    let answer!: (word: string) => void;
    ask.mockImplementation((word) => word === "poprawe" ? new Promise<string | null>((done) => { answer = done; }) : Promise.resolve(null));
    await type("zrób kawę a potem poprawe bo pilne ");
    await act(async () => answer("poprawę"));
    await tasks();
    expect(field.value).toBe("zrób kawę, a potem poprawę, bo pilne ");
  });

  it("puts the caret back behind the word after an undo and a redo from the menu, or typing would replace the word", async () => {
    // What WebKit does with Cmd+Z of the menu: the page gets no key, and the word that came back is selected.
    const native = async (inputType: string, value: string, from: number, to: number) => {
      field.addEventListener("input", () => field.setSelectionRange(from, to), { once: true });
      await set(value, inputType, null);
      await tasks();
    };
    await type("robie wiec ");
    expect(field.value).toBe("robie więc ");
    await native("historyUndo", "robie wiec ", 6, 10);
    expect([field.selectionStart, field.selectionEnd]).toEqual([11, 11]);
    await native("historyRedo", "robie więc ", 10, 10);
    expect([field.selectionStart, field.selectionEnd]).toEqual([11, 11]);
    await native("historyUndo", "robie wiec ", 6, 10);
    await type("to dobrze");
    expect(field.value).toBe("robie wiec to dobrze");
  });

  it("does not put a comma back after an undo, nor after it is deleted", async () => {
    await type("myślę że ");
    await undo();
    expect(field.value).toBe("myślę że ");
    expect(field.selectionStart).toBe(9);
    await type("działa myślę że działa ale nie");
    expect(field.value).toBe("myślę że działa myślę że działa, ale nie");
    await set("myślę że działa myślę że działa ale nie", "deleteContentBackward", null);
    await type(" i działa ale nie ");
    expect(field.value).toBe("myślę że działa myślę że działa ale nie i działa ale nie ");
  });

  it("puts commas in again when the same words start another message", async () => {
    for (let i = 0; i < 3; i++) {
      await type("myślę że tak bo");
      expect(field.value).toBe("myślę, że tak bo");
      await enter();
      expect(field.value).toBe("");
    }
    await type("myślę że tak ");
    await set("", "deleteContentBackward", null);
    await type("myślę że tak ");
    expect(field.value).toBe("myślę, że tak ");
  });

  it("ends the sentence only when it is sent: Enter or the button", async () => {
    await type("to jest gotowe ");
    await press(".attach");
    expect(field.value).toBe("to jest gotowe ");
    await press(".send");
    expect(sent).toHaveBeenLastCalledWith("to jest gotowe. ");
    await type("czy to działa");
    await act(async () => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true })));
    expect(field.value).toBe("czy to działa");
    await enter();
    expect(sent).toHaveBeenLastCalledWith("czy to działa?");
    await type("tak");
    await enter();
    expect(sent).toHaveBeenLastCalledWith("tak");
  });

  it("leaves the end mark out after an undo", async () => {
    field.addEventListener("keydown", (e) => { if (e.key === "Enter") e.stopPropagation(); });
    await type("to jest gotowe");
    await enter();
    expect(field.value).toBe("to jest gotowe.");
    await undo();
    await enter();
    expect(field.value).toBe("to jest gotowe");
    await type(" na dziś");
    await enter();
    expect(field.value).toBe("to jest gotowe na dziś");
  });

  it("puts no end mark in a pasted text, in a field that says no, or when Enter picks from a list", async () => {
    await set("to jest gotowe", "insertFromPaste", null);
    await enter();
    expect(sent).toHaveBeenLastCalledWith("to jest gotowe");
    field.dataset.sentenceEnd = "off";
    await type("to jest gotowe");
    await enter();
    expect(sent).toHaveBeenLastCalledWith("to jest gotowe");
    delete field.dataset.sentenceEnd;
    field.setAttribute("aria-activedescendant", "x");
    await type("to jest gotowe");
    await enter();
    expect(sent).toHaveBeenLastCalledWith("to jest gotowe");
  });

  it("puts no punctuation in when it is off", async () => {
    localStorage.setItem("desk2.prefs", JSON.stringify({ lang: "pl", autocorrect: false }));
    await type("myślę że to działa");
    await enter();
    expect(sent).toHaveBeenLastCalledWith("myślę że to działa");
  });

  it("keeps the bubble of macOS out of every field, which would take the keyboard back after a click elsewhere", async () => {
    const late = document.body.appendChild(document.createElement("textarea"));
    late.focus();
    expect([field.getAttribute("autocorrect"), late.getAttribute("autocorrect")]).toEqual(["off", "off"]);
    // Desk itself corrects there as before.
    field.focus();
    await type("a iwesz ");
    expect(field.value).toBe("a wiesz ");
  });

  it("corrects the last word when Tab leaves the field", async () => {
    await type("szukaj wszedzie");
    await pause();
    await act(async () => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true })));
    expect(field.value).toBe("szukaj wszędzie");
  });

  it("knows which fields hold prose", () => {
    const make = (html: string) => { const d = document.createElement("div"); d.innerHTML = html; return d.firstElementChild; };
    expect(writesProse(make("<textarea class='field'></textarea>"))).toBe(true);
    expect(writesProse(make("<input data-autocorrect='on' spellcheck='false'>"))).toBe(true);
    for (const html of ["<input>", "<textarea spellcheck='false'></textarea>", "<textarea class='field mono'></textarea>", "<textarea class='code'></textarea>", "<textarea readonly></textarea>"]) expect(writesProse(make(html))).toBe(false);
  });

  it("accepts only clear corrections", () => {
    expect(isSafe("wszedzie", "wszędzie", false)).toBe(true);
    expect(isSafe("jset", "jest", false)).toBe(true);
    expect(isSafe("kawa", "kara", false)).toBe(false);
    expect(isSafe("Iwesz", "Wiesz", false)).toBe(false);
    expect(isSafe("Iwesz", "Wiesz", true)).toBe(true);
    expect(isSafe("promtow", "promów", false)).toBe(true);
    expect(isSafe("naprawde", "na prawdę", false)).toBe(false);
    expect(wordBefore("Hej. („Iwesz”)", 14)).toMatchObject({ word: "Iwesz", start: 7, sentenceStart: true });
    expect(wordBefore("wersja USA", 10)).toBeNull();
  });
});
