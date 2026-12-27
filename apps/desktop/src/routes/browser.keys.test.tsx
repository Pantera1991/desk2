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

it("selects the whole address on the press that focuses it and leaves the next press to the cursor", () => {
  const input = host.querySelector<HTMLInputElement>(".br-omni-input")!;
  input.value = "https://example.org";
  const now = vi.spyOn(performance, "now").mockReturnValue(1000);
  const press = () => !input.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  const selected = () => [input.selectionStart, input.selectionEnd];
  // Handled here, or WebKit would drop the selection when the button goes up.
  expect(press()).toBe(true);
  expect(document.activeElement).toBe(input);
  expect(selected()).toEqual([0, input.value.length]);
  now.mockReturnValue(1500);
  expect(press()).toBe(false);

  // Back from the web page: the focus comes first, the press a moment later.
  input.blur();
  now.mockReturnValue(3000);
  input.focus();
  input.setSelectionRange(3, 3);
  now.mockReturnValue(3010);
  expect(press()).toBe(true);
  expect(selected()).toEqual([0, input.value.length]);
  now.mockRestore();
});
