import { expect, it } from "vitest";
import { screenTranslator } from "./platform";
import { displayCombo } from "@/lib/keys";
import { wakeText } from "@/lib/wakeText";

it("keeps Mac labels on macOS and uses localized computer labels elsewhere", () => {
  expect(screenTranslator("en", true)("Ten Mac")).toBe("This Mac");
  expect(screenTranslator("pl", false)("Ten Mac")).toBe("Ten komputer");
  expect(screenTranslator("en", false)("Otwórz w Finderze")).toBe("Open folder");
  expect(screenTranslator("en", false)("Mac milczy.")).toBe("The computer is silent.");
  expect(screenTranslator("pl", false)("Zwykły Mac")).toBe("Tryb zwykły");
  expect(screenTranslator("pl", false)("Mac-mini.local")).toBe("Mac-mini.local");
});

it("says nothing about a Mac, Finder, Fn or Reverb outside macOS (L-20, L-12)", () => {
  const seen = [
    "Kod nie wychodzi z tego Maca.", "Przenieś na tego Maca", "Mac był zajęty, a {service} miał zapas limitu.", "Dzwoni na Macu.",
    "Miejsca na Macu są zajęte. Zadania, które mogą, idą do chmury.", "Globalne dyktowanie wszędzie (Fn · ⌥⇧D)", "Finder", "Pokaż w Finderze",
    "Wbudowany serwer Desk · Qwen3-VL-2B · głos Reverb-TTS", "{model} · Parakeet + Reverb · {steps} kroków · {actions} akcji",
  ];
  for (const lang of ["pl", "en"] as const) {
    const tr = screenTranslator(lang, false);
    for (const text of seen) expect(tr(text)).not.toMatch(/\bMac|Finder|\bFn\b|Reverb/);
    if (lang === "en") for (const text of seen) expect(tr(text)).not.toMatch(/[ąćęłńóśźż]/);
  }
  expect(screenTranslator("pl", true)("Przenieś na tego Maca")).toBe("Przenieś na tego Maca");
  expect(screenTranslator("en", false)("Przenieś na tego Maca")).toBe("Move to this computer");
  for (const lang of ["pl", "en"] as const) {
    expect(wakeText(lang, false).privacy).not.toContain("Mac");
    expect(wakeText(lang, true).privacy).toContain("Mac");
  }
});

it("renders template shortcuts like the actual Windows and Linux defaults", () => {
  const tr = screenTranslator("pl", false);
  expect(tr("Nowy projekt ⌘N")).toBe("Nowy projekt Ctrl+Shift+N");
  expect(tr("⌘`")).toBe(displayCombo("dropdown", {}, false));
  expect(tr("⌘⇧T")).toBe(displayCombo("restore", {}, false));
  // The keys of an editor: Ctrl alone, as `keys` in files.logic.ts and sessions.logic.ts take them.
  for (const lang of ["pl", "en"] as const) {
    expect(["⌘Z", "⌘⇧Z", "⇧⌘Z", "⌘S"].map(screenTranslator(lang, false))).toEqual(["Ctrl+Z", "Ctrl+Shift+Z", "Ctrl+Shift+Z", "Ctrl+S"]);
    expect(["Cofnij ⌘Z", "Ponów ⌘⇧Z"].map(screenTranslator(lang, false)).join()).toMatch(/ Ctrl\+Z,\S+ Ctrl\+Shift\+Z$/);
    expect(screenTranslator(lang, false)("Cofnij operację Git (⌘Z / Ctrl+Z)")).toMatch(/ \(Ctrl\+Z\)$/);
  }
});
