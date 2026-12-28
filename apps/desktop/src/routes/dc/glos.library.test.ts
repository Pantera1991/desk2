// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { parseTemplate } from "@/dc/parse";
import { renderTemplate } from "@/dc/render";
import { getPrefs, readPrefs, setPrefs } from "@/state/prefs";

const system = vi.hoisted(() => ({ linux: false }));
vi.mock("@/lib/runtime", () => ({ isBrowserPreview: () => false }));
vi.mock("@/lib/platform", async (original) => ({ ...(await original<object>()), isLinux: () => system.linux }));

import { Component } from "./glos.logic";
import template from "./glos.tpl.html?raw";

const GROUP = { A: 0, C: 2, F: 5 };
const screen = () => new Component({ live: { setMode: vi.fn(), mountPreview: vi.fn(), startTuning: vi.fn() }, gestureMode: { mode: 0, seq: 0 }, camera: "off", toast: vi.fn() }) as any;
const card = (view: any, group: keyof typeof GROUP, id: string) => { view.setState({ group: GROUP[group] }); return view.renderVals().gestures.find((g: any) => g.id === id); };

beforeEach(() => { system.linux = false; localStorage.clear(); setPrefs({ gesturesOff: [], faceUnlock: false }); });

it("turns a gesture off and on for good, and counts it", () => {
  const view = screen();
  expect(card(view, "F", "F2")).toMatchObject({ on: true });
  const before = view.renderVals().enabledCount;
  card(view, "F", "F2").toggle();
  expect(card(view, "F", "F2").on).toBe(false);
  expect(view.renderVals().enabledCount).toBe(before - 1);
  // What a restart reads.
  expect(readPrefs().gesturesOff).toEqual(["F2"]);
  expect(card(screen(), "F", "F2").on).toBe(false);
  card(view, "F", "F2").toggle();
  expect(getPrefs().gesturesOff).toEqual([]);
});

it("has one setting for the face unlock, here and in its own card", () => {
  const view = screen();
  expect(card(view, "F", "F3").on).toBe(false);
  card(view, "F", "F3").toggle();
  expect(getPrefs().faceUnlock).toBe(true);
  expect(view.renderVals().faceOn).toBe(true);
});

it("has no face unlock to turn on in Linux", () => {
  system.linux = true;
  const view = screen();
  expect(card(view, "F", "F3")).toBeUndefined();
  expect(view.renderVals().total).toBe(4);
});

it("hides unsupported gestures and keeps their saved settings", () => {
  setPrefs({ gesturesOff: ["A1", "B5"] });
  const view = screen();
  expect(view.renderVals().groups).toHaveLength(2);
  expect(view.renderVals().total).toBe(5);
  expect(card(view, "A", "A1")).toBeUndefined();
  expect(card(view, "C", "C1")).toBeDefined();
  const html = renderToStaticMarkup(createElement("div", null, renderTemplate(parseTemplate(template), view.renderVals(), (s: string) => s)));
  expect(html).not.toContain("pa pa");
  expect(html).not.toContain("odejście od komputera");
  expect(html).not.toContain("Wzrok: skalibrowany");
  expect(html).not.toContain("Wskazywanie i klik");
  card(view, "F", "F2").toggle();
  expect(readPrefs().gesturesOff).toEqual(["A1", "B5", "F2"]);
});
