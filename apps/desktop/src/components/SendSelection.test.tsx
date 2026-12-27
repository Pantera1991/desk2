// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sessionTileViews } from "@/lib/chatUi";
import { readDraft } from "@/lib/composerDrafts";
import { tileChatId } from "@/lib/tileChat";
import { SendSelection } from "./SendSelection";

const mocks = vi.hoisted(() => ({ toast: vi.fn(), paste: vi.fn(async (_slug: string, _text: string) => {}) }));
vi.mock("@/lib/api", () => ({ api: { pasteIntoSession: mocks.paste } }));
vi.mock("@/state/deskContext", () => ({ useDesk: () => ({ sessions: [{ slug: "s", agent: "claude", path: "/p/desk" }], activeSlug: "s", layout: {} }) }));
vi.mock("@/state/prefs", () => ({ usePrefs: () => ({ lang: "pl" }), useT: () => (key: string, v?: Record<string, string>) => `${key} ${v?.ref ?? ""}` }));
vi.mock("./ui/toast", () => ({ useToast: () => mocks.toast }));
vi.mock("@/lib/keys", () => ({ matchesKeyEvent: () => true }));
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

let root: Root;
beforeEach(() => {
  localStorage.clear();
  mocks.toast.mockReset();
  mocks.paste.mockReset();
  document.body.innerHTML = '<div id="app"></div><pre data-sel-path="a.ts"><span data-sel-line="4">const a = 1;</span></pre>';
  root = createRoot(document.getElementById("app")!);
  act(() => root.render(<SendSelection locked={false} />));
  const line = document.querySelector("[data-sel-line]")!;
  const range = document.createRange();
  range.selectNodeContents(line);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
});
afterEach(() => act(() => root.unmount()));

const press = () => act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "l", cancelable: true })); });

it("M-30: the shortcut puts the lines in the field of a chat session, and says so only then", async () => {
  sessionTileViews.set("s", "chat");
  await press();
  expect(readDraft(tileChatId("s")).text).toContain("a.ts:4\n```\nconst a = 1;");
  expect(mocks.paste).not.toHaveBeenCalled();
  expect(mocks.toast).toHaveBeenCalledWith("sel.sent a.ts:4");
});

it("M-30: the right click offers the session, and its terminal takes the lines when it shows one", async () => {
  sessionTileViews.set("s", "term");
  mocks.paste.mockRejectedValueOnce(new Error("closed"));
  act(() => { window.dispatchEvent(new MouseEvent("contextmenu", { cancelable: true })); });
  await act(async () => { document.querySelector<HTMLElement>('[role="menuitem"]')!.click(); });
  expect(mocks.paste).toHaveBeenCalledWith("s", expect.stringContaining("a.ts:4"));
  expect(mocks.toast).toHaveBeenCalledWith("toast.failed ");
});
