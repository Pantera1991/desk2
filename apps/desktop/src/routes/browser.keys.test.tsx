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

it("selects the address after mouse-up but preserves a dragged selection", () => {
  const input = host.querySelector<HTMLInputElement>(".br-omni-input")!;
  input.value = "https://example.org";
  input.focus();
  input.setSelectionRange(3, 3);
  input.click();
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length]);
  input.setSelectionRange(2, 5);
  input.click();
  expect([input.selectionStart, input.selectionEnd]).toEqual([2, 5]);
});

it("omits Inspector unless the native build reports devtools support", () => {
  expect(host.querySelector('[aria-label="Inspector"]')).toBeNull();
});
