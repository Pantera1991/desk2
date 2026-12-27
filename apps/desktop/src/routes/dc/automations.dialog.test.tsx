// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DcView } from "@/dc/logic";
import { makeTr } from "@/i18n/tpl";
import { Component } from "./automations.logic";
import template from "./automations.tpl.html?raw";

let root: Root;
let box: HTMLElement;
const save = vi.fn(async () => {});

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  save.mockClear();
  box = document.body.appendChild(document.createElement("main"));
  // The page of Desk can take the focus itself, as the real one does.
  box.tabIndex = -1;
  root = createRoot(box);
  const tr = makeTr("pl");
  const props = {
    page: "jobs", actions: { save }, tr, toast: vi.fn(), templates: [], templateError: false, paired: false, jobs: [], bots: [], running: new Set(),
    projects: [{ path: "work/project", name: "project", isGit: true, worktreeOf: null, lastActiveMs: 1, claudeSessions: 0 }],
  };
  await act(async () => root.render(<DcView template={template} logic={Component as never} props={props} tr={tr} />));
  await click("Nowa automatyzacja");
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
});

const button = (name: string) => [...box.querySelectorAll("button")].find((b) => b.textContent?.includes(name) || b.getAttribute("aria-label") === name)!;
const click = (name: string) => act(async () => button(name).click());
const key = (target: EventTarget, init: KeyboardEventInit) => act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })); });
const type = (selector: string, value: string) => act(async () => {
  const field = box.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
});
const fill = async () => { await type(".auto-name-hero", "Audyt"); await type(".auto-prompt-area", "Sprawdź testy"); };
const form = () => box.querySelector(".auto-studio-modal");
const scrim = () => box.querySelector<HTMLElement>(".scrim")!;

it("saves with ⌘↵ also when a click on a button left the focus outside the window", async () => {
  await fill();
  // WebKit: after a click on a button the keys go to the page or to the body.
  await key(document.body, { key: "Enter", metaKey: true });
  expect(save).toHaveBeenCalledTimes(1);
  expect(form()).toBeNull();
  await click("Nowa automatyzacja");
  await fill();
  await key(box, { key: "Enter", metaKey: true });
  expect(save).toHaveBeenCalledTimes(2);
});

it("saves once when the focus is in a field, and leaves keys of other places alone", async () => {
  await fill();
  const other = document.body.appendChild(document.createElement("input"));
  await key(other, { key: "Enter", metaKey: true });
  other.remove();
  expect(save).not.toHaveBeenCalled();
  await key(box.querySelector(".auto-name-hero")!, { key: "Enter", metaKey: true });
  expect(save).toHaveBeenCalledTimes(1);
  await key(document.body, { key: "Enter", metaKey: true });
  expect(save).toHaveBeenCalledTimes(1);
});

it("asks before a click outside, Escape or the cross lose what was typed", async () => {
  await fill();
  for (const leave of [() => act(async () => scrim().click()), () => key(document.body, { key: "Escape" }), () => click("Zamknij okno")]) {
    await leave();
    expect(box.textContent).toContain("Zamknąć bez zapisywania?");
    await click("Wróć do edycji");
    expect(box.querySelector<HTMLInputElement>(".auto-name-hero")!.value).toBe("Audyt");
    expect(box.textContent).not.toContain("Zamknąć bez zapisywania?");
  }
  await act(async () => scrim().click());
  await click("Odrzuć zmiany");
  expect(form()).toBeNull();
});

it("closes an untouched form without a question", async () => {
  await act(async () => scrim().click());
  expect(form()).toBeNull();
});
