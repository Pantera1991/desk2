// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyOnboarding, type OnboardingSnapshot } from "@/lib/onboarding";
import { setPrefs } from "@/state/prefs";
import { Rail } from "./Rail";
import protoCss from "@/styles/desk-proto.css?raw";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fresh = (): OnboardingSnapshot => ({
  state: emptyOnboarding(),
  systemName: "Zofia",
  projectExists: false,
  agents: [],
  accounts: [],
  permissions: { microphone: "notDetermined", camera: "denied", screen: "denied", accessibility: "denied", fullDisk: "denied" },
  legacy: "missing",
  paired: false,
  platform: "macos",
});

let root: Root;
let box: HTMLDivElement;

beforeEach(() => {
  setPrefs({ lang: "pl" });
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

describe("M-6: First steps popover label alignment", () => {
  it("left-aligns step labels with .grow and overrides .menu justify-content: space-between", async () => {
    await act(async () => {
      root.render(
        <Rail
          active="start"
          onboarding={fresh()}
          go={vi.fn()}
          onSearch={vi.fn()}
          onLock={vi.fn()}
          onDrop={vi.fn()}
          onKawa={vi.fn()}
          kawaLevel={0}
          listening={false}
          onToggleListen={vi.fn()}
          onOnboarding={vi.fn()}
        />,
      );
    });

    const ringBtn = box.querySelector<HTMLButtonElement>('button[aria-label*="Pierwsze kroki"]')!;
    expect(ringBtn).toBeTruthy();
    await act(async () => { ringBtn.click(); });

    const menu = box.querySelector('[role="dialog"][aria-label="Pierwsze kroki"]')!;
    expect(menu).toBeTruthy();
    const stepButtons = [...menu.querySelectorAll<HTMLButtonElement>("button.more-item")];
    expect(stepButtons.length).toBeGreaterThanOrEqual(7);
    for (const btn of stepButtons) {
      const label = btn.querySelector("span.grow");
      expect(label, `missing .grow on ${btn.textContent}`).not.toBeNull();
    }
    expect(protoCss).toMatch(/\.menu\s+\.more-item\s*\{[^}]*justify-content:\s*flex-start/);
  });
});
