// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BrowserView } from "./browser";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/lib/pageStage", () => ({ usePageStage: vi.fn() }));
vi.mock("@/components/links/BrowserStart", () => ({ BrowserStart: () => null, QUICK_BOOKMARKS: [] }));
vi.mock("@/components/links/BrowserProfiles", () => ({ ProfileButton: () => null }));
vi.mock("@/components/links/BrowserExtensions", () => ({ ExtensionButtons: () => null, ExtensionAskBar: () => null }));
vi.mock("@/components/links/LoginBar", () => ({ LoginBar: () => null }));

const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;
const terminal = vi.fn();
beforeEach(async () => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.append(host);
  window.addEventListener("keydown", terminal);
  root = createRoot(host);
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><BrowserView /></QueryClientProvider>));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.removeEventListener("keydown", terminal);
  terminal.mockClear();
});

it("consumes ⌘T before the global terminal shortcut and leaves ⌘⇧T for restore", () => {
  const press = (shiftKey: boolean) => document.body.dispatchEvent(new KeyboardEvent("keydown", {
    key: "t", metaKey: true, shiftKey, bubbles: true, cancelable: true,
  }));
  act(() => { expect(press(false)).toBe(false); });
  expect(terminal).not.toHaveBeenCalled();
  expect(press(true)).toBe(true);
  expect(terminal).toHaveBeenCalledOnce();
});

it("selects the whole address on the press that brings the keyboard to it and leaves the next press to the cursor", () => {
  const input = host.querySelector<HTMLInputElement>(".br-omni-input")!;
  input.value = "https://example.org";
  const press = () => !input.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  const selected = () => [input.selectionStart, input.selectionEnd];
  const whole = [0, input.value.length];
  // Handled here, or WebKit would drop the selection when the button goes up.
  expect(press()).toBe(true);
  expect(document.activeElement).toBe(input);
  expect(selected()).toEqual(whole);
  expect(press()).toBe(false);

  // A click in the native page: WebKit sends `blur` without `focusout`, and the field stays the active element.
  // On the way back the press comes before the focus. Chromium sends all of them, with the focus first.
  for (const [leaving, coming] of [[["blur"], []], [["blur", "focusout"], ["focus", "focusin"]]]) {
    for (const type of leaving) input.dispatchEvent(new FocusEvent(type, { bubbles: type === "focusout" }));
    for (const type of coming) input.dispatchEvent(new FocusEvent(type, { bubbles: type === "focusin" }));
    input.setSelectionRange(3, 3);
    expect(press()).toBe(true);
    expect(selected()).toEqual(whole);
    input.dispatchEvent(new FocusEvent("focus"));
    expect(press()).toBe(false);
  }
});
