import { expect, it } from "vitest";
import { screenTranslator } from "./platform";
import { displayCombo } from "@/lib/keys";

it("keeps Mac labels on macOS and uses localized computer labels elsewhere", () => {
  expect(screenTranslator("en", true)("Ten Mac")).toBe("This Mac");
  expect(screenTranslator("pl", false)("Ten Mac")).toBe("Ten komputer");
  expect(screenTranslator("en", false)("Otwórz w Finderze")).toBe("Open folder");
  expect(screenTranslator("en", false)("Mac milczy.")).toBe("The computer is silent.");
  expect(screenTranslator("pl", false)("Zwykły Mac")).toBe("Tryb zwykły");
  expect(screenTranslator("pl", false)("Mac-mini.local")).toBe("Mac-mini.local");
});

it("renders template shortcuts like the actual Windows and Linux defaults", () => {
  const tr = screenTranslator("pl", false);
  expect(tr("Nowy projekt ⌘N")).toBe("Nowy projekt Ctrl+Shift+N");
  expect(tr("⌘`")).toBe(displayCombo("dropdown", {}, false));
  expect(tr("⌘⇧T")).toBe(displayCombo("restore", {}, false));
});
