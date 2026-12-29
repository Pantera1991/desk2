// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DcView } from "@/dc/logic";
import { makeTr } from "@/i18n/tpl";
import { emptyChat, type Turn } from "@/lib/chatModel";
import type { ThreadMeta } from "@/lib/chatStore";
import { flushDrafts, readDraft } from "@/lib/composerDrafts";
import { Component, type ChatPaneProps } from "./chat.logic";
import template from "./chat.tpl.html?raw";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tr = makeTr("pl");
const said = (i: number, text = `odpowiedź ${i}`): Turn => ({
  id: `a${i}`, role: "agent", blocks: [{ kind: "text", text }], running: false, interrupted: false, at: i, endedAt: i + 1, error: null, agent: "claude", model: "Claude",
});
const long = Array.from({ length: 200 }, (_, i): Turn => (i % 2 ? said(i) : { id: `u${i}`, role: "user", text: `pytanie ${i}`, attachments: [], at: i }));
const props = (turns: Turn[]): ChatPaneProps => ({
  thread: {
    meta: { id: "c1", title: "", modelIdx: 0, effort: 2, perm: "ask", cwd: "/p", projectPath: "/p", projectName: "p", started: true, createdAt: 0, tile: null, mirror: false } as ThreadMeta,
    chat: { ...emptyChat(), turns },
  },
  files: [], skills: [], mcp: [], projects: [], cleanDir: "/empty", branch: null, tile: false,
  actions: { send: vi.fn(), interrupt: vi.fn(), answer: vi.fn(), configure: () => true, setFolder: vi.fn(), pickFiles: async () => [], openFolder: vi.fn(), workflow: vi.fn() },
  tr, lang: "pl", toast: vi.fn(),
});

let root: Root, host: HTMLElement;
const show = (p: ChatPaneProps) => act(async () => root.render(createElement(DcView<ChatPaneProps>, { template, logic: Component, props: p, tr })));
const field = () => host.querySelector<HTMLTextAreaElement>(".composer textarea")!;
const type = async (text: string) => {
  for (const c of text) await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), field().value + c);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const stored = () => (JSON.parse(localStorage.getItem("desk2.drafts") ?? "{}") as Record<string, string>).c1;

beforeEach(async () => {
  flushDrafts();
  localStorage.clear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await show(props(long));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

it("draws no message again while the owner types, and draws what changed in the conversation", async () => {
  const drawn = vi.spyOn(Component.prototype as unknown as { turnVals: () => unknown }, "turnVals");
  await type("długa wiadomość");
  expect(field().value).toBe("długa wiadomość");
  expect(drawn).not.toHaveBeenCalled();
  await show(props([...long.slice(0, -1), said(199, "zmieniona odpowiedź")]));
  expect(host.querySelector(".turns")!.textContent).toContain("zmieniona odpowiedź");
  expect(field().value).toBe("długa wiadomość");
});

it("keeps the storage out of typing, but saves the draft when the owner leaves it", async () => {
  const storage = [vi.spyOn(Storage.prototype, "getItem"), vi.spyOn(Storage.prototype, "setItem")];
  await type("szkic");
  for (const call of storage) expect(call.mock.calls.filter(([key]) => key === "desk2.drafts")).toEqual([]);
  expect(readDraft("c1").text).toBe("szkic");

  field().dispatchEvent(new Event("focusout", { bubbles: true }));
  expect(stored()).toBe("szkic");
  await type("u");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(stored()).toBe("szkicu");
  await type(" 2");
  window.dispatchEvent(new Event("pagehide"));
  expect(stored()).toBe("szkicu 2");
  await type("!");
  await act(async () => root.render(null));
  expect(stored()).toBe("szkicu 2!");
});

it("saves during long typing without a pause, and a sent message does not come back", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    for (let i = 0; i < 5; i++) { await type("a"); vi.advanceTimersByTime(100); }
    expect(stored()).toBe("aaaa");
    await type("b");
    await act(async () => host.querySelector<HTMLButtonElement>(".btn-round.send")!.click());
    expect(stored()).toBeUndefined();
    vi.advanceTimersByTime(1000);
    expect(stored()).toBeUndefined();
  } finally { vi.useRealTimers(); }
});

it("puts the chosen file in on Enter and Tab instead of sending what is typed after @", async () => {
  const p = { ...props(long), files: ["docs/notatki.md", "docs/notes.md", "src/app.ts"] };
  await show(p);
  const press = async (key: string) => {
    const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    await act(async () => void field().dispatchEvent(e));
    return e;
  };
  // An active descendant tells the autocorrection that this Enter does not send.
  const chosen = () => document.getElementById(field().getAttribute("aria-activedescendant") ?? "")?.textContent?.trim();

  await type("zobacz @not");
  expect(chosen()).toBe("docs/notatki.md");
  await press("ArrowDown");
  expect(chosen()).toBe("docs/notes.md");
  expect((await press("Enter")).defaultPrevented).toBe(true);
  expect(field().value).toBe("zobacz @docs/notes.md ");
  expect(host.querySelector(".plus-menu")).toBeNull();
  await type("@app");
  await press("Tab");
  expect(field().value).toBe("zobacz @docs/notes.md @src/app.ts ");
  expect(p.actions.send).not.toHaveBeenCalled();

  // Nothing found, or the list closed: Enter sends as always.
  await type("@nic");
  expect(field().hasAttribute("aria-activedescendant")).toBe(false);
  await press("Enter");
  expect(p.actions.send).toHaveBeenCalledOnce();

  // A command of the shell runs as it was written.
  const runShell = vi.fn(async () => {});
  await show({ ...p, actions: { ...p.actions, runShell } });
  await type("!ssh ja@x @not");
  expect(host.querySelector(".plus-menu")).toBeNull();
  await press("Enter");
  expect(runShell).toHaveBeenCalledWith("ssh ja@x @not");
});

it("puts the cursor behind the draft in a session opened again, and leaves it where the owner moved it", async () => {
  const at = (id: string): ChatPaneProps => { const p = props([]); return { ...p, thread: { ...p.thread, meta: { ...p.thread.meta, id } } }; };
  const caret = () => [field().selectionStart, field().selectionEnd];
  await type("szkic");
  // After a restart the field is new.
  await act(async () => root.render(null));
  await show(at("c1"));
  field().setSelectionRange(0, 0);
  field().focus();
  expect(caret()).toEqual([5, 5]);
  field().setSelectionRange(2, 2);
  field().blur();
  field().focus();
  expect(caret()).toEqual([2, 2]);
  // Another session in the same field, and back.
  await show(at("c2"));
  field().blur();
  await show(at("c1"));
  field().setSelectionRange(0, 0);
  field().focus();
  expect(caret()).toEqual([5, 5]);
});
