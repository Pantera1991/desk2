// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));
vi.mock("@/state/deskContext", () => ({ useDesk: () => ({ agents: [], updateLayout: vi.fn() }) }));

import { DictationSettingsCard } from "./DictationSettingsCard";

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("innerHeight", 700);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(200);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([[640, "bottom"], [200, "top"]])("opens the list of engines where there is room, with the button at %i px", async (top, side) => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(600, top, 230, 32));
  await act(async () => root.render(<DictationSettingsCard />));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!.click());
  const list = host.querySelector<HTMLElement>('[role="listbox"]')!;
  expect(list.style.getPropertyValue(side)).toContain("100%");
  expect(list.style.getPropertyValue(side === "top" ? "bottom" : "top")).toBe("");
});
