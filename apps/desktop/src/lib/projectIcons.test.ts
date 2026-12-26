import { expect, it } from "vitest";
import { en } from "@/i18n/en";
import { pl } from "@/i18n/pl";
import { PROJECT_ICONS, projectIconPath } from "./projectIcons";

it("every icon has its own shape and a name in both languages", () => {
  expect(new Set(PROJECT_ICONS.map((i) => i.id)).size).toBe(PROJECT_ICONS.length);
  expect(new Set(PROJECT_ICONS.map((i) => i.path)).size).toBe(PROJECT_ICONS.length);
  for (const { id, path } of PROJECT_ICONS) {
    // One path for all parts: a small m at its start would count from the part before.
    expect(path, id).toMatch(/^M/);
    for (const names of [pl, en] as Record<string, string>[]) expect(names[`ctx.icon.${id}`], id).toBeTruthy();
  }
});

it("a project without an icon, or with one this version does not know, shows its usual one", () => {
  const of = (id: string) => PROJECT_ICONS.find((i) => i.id === id)!.path;
  expect(projectIconPath("rocket")).toBe(of("rocket"));
  expect(projectIconPath(null)).toBe(of("folder"));
  expect(projectIconPath(undefined, true)).toBe(of("talk"));
  expect(projectIconPath("from-the-future")).toBe(of("folder"));
  expect(projectIconPath("folder", true)).toBe(of("folder"));
});
