// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { DcView } from "@/dc/logic";
import { makeTr } from "@/i18n/tpl";
import { Component } from "./options.logic";
import template from "./options.tpl.html?raw";

beforeAll(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("navigator", { ...navigator, platform: "MacIntel", userAgent: "Macintosh" });
});
afterAll(() => vi.unstubAllGlobals());

it("Options lists the shortcut that improves the prompt and records a new one", async () => {
  const tr = makeTr("pl");
  const setKey = vi.fn(async () => {});
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const props = { tab: "shortcuts", keys: {}, layout: {}, agents: [], projects: [], sessions: [], hiddenSessions: [], actions: { setKey }, tr, toast: vi.fn(), go: vi.fn() };
  await act(async () => root.render(<DcView template={template} logic={Component} props={props} tr={tr} />));
  const row = () => [...host.querySelectorAll("tr")].find((r) => r.textContent?.includes("Popraw prompt"))!;
  const combo = () => row().querySelector<HTMLButtonElement>(".opt-combo")!;
  expect(combo().textContent).toBe("⌘G");
  const press = (init: KeyboardEventInit) => act(async () => { combo().dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })); });
  await act(async () => combo().click());
  await press({ key: "g", code: "KeyG" });
  expect(row().querySelector("[role=alert]")?.textContent).toContain("podczas pisania");
  expect(setKey).not.toHaveBeenCalled();
  await press({ key: "I", code: "KeyI", metaKey: true, shiftKey: true });
  expect(setKey).toHaveBeenCalledWith("polish", "⌘⇧I");
  await act(async () => root.unmount());
  host.remove();
});

it("Options explains Wayland global shortcut limits on Dropdown and Shortcuts tabs in PL and EN", async () => {
  for (const lang of ["pl", "en"] as const) {
    const tr = makeTr(lang);
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const base = { keys: {}, layout: {}, agents: [], projects: [], sessions: [], hiddenSessions: [], actions: { setKey: vi.fn(), toggleDropdown: vi.fn(), patchLayout: vi.fn() }, tr, toast: vi.fn(), go: vi.fn() };
    await act(async () => root.render(<DcView template={template} logic={Component} props={{ ...base, tab: "dropdown", wayland: false }} tr={tr} />));
    expect(host.querySelector('[data-wayland-notice="dropdown"]')).toBeNull();
    await act(async () => root.render(<DcView template={template} logic={Component} props={{ ...base, tab: "dropdown", wayland: true }} tr={tr} />));
    const dropText = host.querySelector('[data-wayland-notice="dropdown"]')?.textContent ?? "";
    expect(dropText).toContain("Wayland");
    expect(dropText).toContain(lang === "pl" ? "Klawiatura" : "Keyboard");
    await act(async () => root.render(<DcView template={template} logic={Component} props={{ ...base, tab: "shortcuts", wayland: true }} tr={tr} />));
    const shortText = host.querySelector('[data-wayland-notice="shortcuts"]')?.textContent ?? "";
    expect(shortText).toContain("Wayland");
    expect(shortText).toContain("X11");
    await act(async () => root.unmount());
    host.remove();
  }
});
