// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DcView } from "@/dc/logic";
import { screenTranslator } from "@/i18n/platform";
import { Component } from "./glos.logic";
import template from "./glos.tpl.html?raw";

const show = async (mac: boolean, tab = "") => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const tr = screenTranslator("pl", mac);
  const props = { isMac: mac, wayland: !mac, tr, actions: {}, toast: vi.fn(), go: vi.fn() };
  await act(async () => createRoot(host).render(<DcView template={template} logic={Component} props={props} tr={tr} />));
  if (tab) await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent!.trim() === tab)!.click());
  return host;
};

it("Voice names the Fn key only on macOS, the only system that has it (L-20)", async () => {
  expect((await show(true, "Na żywo")).textContent).toContain("Przytrzymaj Fn");
  const text = (await show(false, "Na żywo")).textContent!;
  expect(text).toContain("Historia sesji");
  expect(text).not.toMatch(/\bFn\b|Finder|tego Maca/);
});

it("the note about shortcuts on Wayland keeps the padding of the card (L-5)", async () => {
  const note = (await show(false)).querySelector('[data-wayland-notice="voice"]')!;
  expect(note.classList).toContain("dv-shortcuts");
  expect(readFileSync("src/styles/glos.css", "utf8")).toMatch(/\.dv \.dv-shortcuts\{padding:12px 24px/);
});
