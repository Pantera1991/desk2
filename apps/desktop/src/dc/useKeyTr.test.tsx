// @vitest-environment happy-dom
import { readdirSync, readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { MessageKey } from "@/i18n";
import { useKeyTr } from "./useTr";

const prefs = vi.hoisted(() => ({ lang: "pl" }));
vi.mock("@/state/prefs", () => ({ usePrefs: () => prefs }));
afterEach(() => vi.unstubAllGlobals());

const KEYS = new Map<string, MessageKey>([
  ["Pokaż w Finderze", "files.revealFinder"], ["Cofnij ⌘Z", "files.undoTitle"],
  ["Zainstaluj Docker lub OrbStack i kliknij Odśwież stan.", "dkr.offDescMissing"],
]);
const TEXTS = [...KEYS.keys(), "Finder", "Pokazuję w Finderze · {path}", "Nie udało się otworzyć Findera: {e}", "Ten Mac",
  "Uruchom demona Docker (np. OrbStack lub Docker Desktop), aby zarządzać kontenerami, obrazami i wolumenami.",
  "Klucze w pęku kluczy macOS. Agent dostaje tunel, nie widzi klucza."];

async function said(lang: string, platform: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("navigator", { platform });
  prefs.lang = lang;
  let tr = (text: string) => text;
  const Probe = () => { tr = useKeyTr(KEYS); return null; };
  await act(async () => createRoot(document.createElement("div")).render(<Probe />));
  return TEXTS.map((text) => tr(text));
}

it("Files, Docker, Servers and Review say nothing about a Mac on Linux and Windows (L-20)", async () => {
  for (const platform of ["Linux x86_64", "Win32"]) {
    for (const lang of ["pl", "en"]) for (const text of await said(lang, platform)) expect(text).not.toMatch(/Finder|OrbStack|\bMac|macOS|⌘/);
    expect((await said("pl", platform)).slice(0, 2)).toEqual(["Pokaż w folderze", "Cofnij Ctrl+Shift+Z"]);
  }
  expect((await said("pl", "MacIntel"))).toEqual(TEXTS);
  expect((await said("en", "MacIntel")).slice(0, 2)).toEqual(["Reveal in Finder", "Undo ⌘Z"]);
});

it("no screen has its own translator that leaves the Polish text of a Mac as it is", () => {
  const screens = readdirSync("src/routes").filter((name) => /\.tsx$/.test(name) && !name.includes(".test."));
  expect(screens).toContain("files.tsx");
  expect(screens.filter((name) => /lang === "pl"\) return text\b/.test(readFileSync(`src/routes/${name}`, "utf8")))).toEqual([]);
});
