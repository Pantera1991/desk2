// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { makeTr } from "@/i18n/tpl";
import { emptyChat } from "@/lib/chatModel";
import { setPrefs } from "@/state/prefs";
import { Component, type ChatPaneProps } from "./chat.logic";

type Vals = { draft: string; fieldRef: (el: HTMLTextAreaElement | null) => void; typeDraft: (e: unknown) => void; composerKey: (e: unknown) => void };

let n = 0;
function composer(text: string, from: number, to = from) {
  const actions = {
    send: vi.fn(), enqueue: vi.fn(), interrupt: vi.fn(), answer: vi.fn(), configure: vi.fn(() => true), setFolder: vi.fn(),
    pickFiles: vi.fn(async () => []), openFolder: vi.fn(), workflow: vi.fn(),
  } as unknown as ChatPaneProps["actions"];
  const logic = new Component({
    thread: { meta: { id: `line-${++n}`, title: "", modelIdx: 0, effort: 2, perm: "ask", cwd: "/p", projectPath: "/p", projectName: "p", started: true, createdAt: 0, tile: null, mirror: false }, chat: emptyChat() },
    files: [], skills: [], mcp: [], projects: [], cleanDir: "/empty", branch: null, tile: true, actions, tr: makeTr("pl"), lang: "pl", toast: vi.fn(),
  });
  const vals = () => logic.renderVals() as unknown as Vals;
  const el = document.body.appendChild(document.createElement("textarea"));
  el.addEventListener("input", (e) => vals().typeDraft(e));
  vals().fieldRef(el);
  el.value = text;
  vals().typeDraft({ target: el });
  el.setSelectionRange(from, to);
  const enter = (mods = {}) => {
    const e = { key: "Enter", code: "Enter", shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, preventDefault: vi.fn(), ...mods };
    vals().composerKey(e);
    return e.preventDefault.mock.calls.length > 0;
  };
  return { actions, el, enter, draft: () => vals().draft };
}
const on = (platform: string) => vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);

beforeAll(() => setPrefs({ lang: "pl" }));
afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = ""; });

describe("Enter in a message", () => {
  it.each([["MacIntel", { metaKey: true }], ["Win32", { ctrlKey: true }]])("starts a new line at the cursor with the main modifier (%s)", (platform, mods) => {
    on(platform);
    const c = composer("raz dwa", 3, 4);
    expect(c.enter(mods)).toBe(true);
    expect(c.actions.send).not.toHaveBeenCalled();
    expect(c.draft()).toBe("raz\ndwa");
    expect([c.el.selectionStart, c.el.selectionEnd]).toEqual([4, 4]);
  });

  it("sends without a modifier and leaves Shift+Enter to the field", () => {
    on("MacIntel");
    const c = composer("raz", 3);
    expect(c.enter({ shiftKey: true })).toBe(false);
    expect(c.actions.send).not.toHaveBeenCalled();
    c.enter();
    expect(c.actions.send).toHaveBeenCalledOnce();
  });
});
