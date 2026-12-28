// @vitest-environment happy-dom
// Windows with a Polish keyboard: the web view says AltGraph for Ctrl+Alt when the key gives a letter (W-22).
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { isFilePanelToggleShortcut } from "@/components/file-panel/model";
import { DcView } from "@/dc/logic";
import { makeTr } from "@/i18n/tpl";
import { Component } from "@/routes/dc/options.logic";
import template from "@/routes/dc/options.tpl.html?raw";
import { matchesKeyEvent } from "./keys";

const as = (platform: string) => vi.stubGlobal("navigator", { ...navigator, platform });
beforeAll(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); as("Win32"); });
afterAll(() => vi.unstubAllGlobals());
afterEach(() => { window.dispatchEvent(new Event("blur")); document.body.innerHTML = ""; as("Win32"); });

const altGr = (key: string, code: string, shiftKey: boolean, target: Element = document.body) => {
  const e = new KeyboardEvent("keydown", { key, code, shiftKey, bubbles: true, cancelable: true });
  Object.defineProperty(e, "getModifierState", { value: (name: string) => name === "AltGraph" });
  Object.defineProperty(e, "target", { value: target });
  return e;
};
const leftAlt = (type: "keydown" | "keyup") => window.dispatchEvent(new KeyboardEvent(type, { key: "Alt", code: "AltLeft" }));
const works = (target?: Element) => [
  matchesKeyEvent(altGr("Ł", "KeyL", true, target), "sendSelection", {}, false),
  isFilePanelToggleShortcut(altGr("Ę", "KeyE", true, target), false),
  matchesKeyEvent(altGr("€", "KeyU", true, target), "peekWaiting", {}, false),
];

it("Ctrl+Shift+Alt with L, E and U works on the Polish keyboard, also where AltGr gives a letter", () => {
  expect(works()).toEqual([true, true, true]);
  expect(matchesKeyEvent(altGr("ł", "KeyL", false), "sendSelection", {}, false)).toBe(false);
  expect(matchesKeyEvent(altGr("Ł", "KeyL", true), "arrange", {}, false)).toBe(false);
});

it("the right Alt writes Polish letters in a field, and the left one with Ctrl is still the shortcut", () => {
  const field = document.body.appendChild(document.createElement("textarea"));
  expect(works(field)).toEqual([false, false, false]);
  leftAlt("keydown");
  expect(works(field)).toEqual([true, true, true]);
  leftAlt("keyup");
  expect(works(field)).toEqual([false, false, false]);
});

it("on Linux and macOS AltGr stays what it was", () => {
  for (const platform of ["Linux x86_64", "MacIntel"]) {
    as(platform);
    expect(works()).toEqual([false, false, false]);
  }
});

it("Options records such a shortcut under its real keys", async () => {
  const setKey = vi.fn(async () => {});
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const tr = makeTr("pl");
  const props = { tab: "shortcuts", keys: {}, layout: {}, agents: [], projects: [], sessions: [], hiddenSessions: [], actions: { setKey }, tr, toast: vi.fn(), go: vi.fn() };
  await act(async () => root.render(<DcView template={template} logic={Component} props={props} tr={tr} />));
  const combo = () => [...host.querySelectorAll("tr")].find((r) => r.textContent?.includes("Popraw prompt"))!.querySelector<HTMLButtonElement>(".opt-combo")!;
  await act(async () => combo().click());
  const e = altGr("Ą", "KeyA", true, combo());
  await act(async () => { combo().dispatchEvent(e); });
  expect(setKey).toHaveBeenCalledWith("polish", "Ctrl+⌥⇧A");
  await act(async () => root.unmount());
});
