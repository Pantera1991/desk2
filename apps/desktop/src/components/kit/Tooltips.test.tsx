// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Tooltips } from "./Tooltips";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("an icon keeps its name for a screen reader while its tooltip is shown, and gets the title back", () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  document.body.insertAdjacentHTML("beforeend", `<button id="icon" title="Usuń"><svg></svg></button><button id="word" title="Zapisz plik na dysku">Zapisz</button>`);
  const [icon, word] = [document.getElementById("icon")!, document.getElementById("word")!];
  const rest = (el: Element) => act(() => { el.dispatchEvent(new Event("pointerover", { bubbles: true })); vi.advanceTimersByTime(600); });
  act(() => root.render(<Tooltips />));

  rest(icon);
  expect(document.querySelector("[role=tooltip]")?.textContent).toBe("Usuń");
  expect([icon.getAttribute("aria-label"), icon.hasAttribute("title")]).toEqual(["Usuń", false]);

  rest(word);
  expect([icon.title, icon.hasAttribute("aria-label")]).toEqual(["Usuń", false]);
  expect(document.getElementById(word.getAttribute("aria-describedby")!)?.textContent).toBe("Zapisz plik na dysku");

  act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(document.querySelector("[role=tooltip]")).toBeNull();
  expect([word.title, word.hasAttribute("aria-describedby")]).toEqual(["Zapisz plik na dysku", false]);
  act(() => root.unmount());
});
