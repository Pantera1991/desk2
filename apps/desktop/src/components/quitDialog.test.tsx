// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setPrefs } from "@/state/prefs";
import { fileDraft, keepFileDraft } from "@/lib/fileDrafts";
import { QuitDialog } from "./overlays";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let box: HTMLElement;

beforeEach(() => {
  localStorage.clear();
  setPrefs({ lang: "pl" });
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
});

describe("QuitDialog (M-10)", () => {
  it("names the files with changes that are not saved (M-42)", async () => {
    keepFileDraft("/p/app", "a.md", "mine", "base");
    await act(async () => root.render(<QuitDialog persistent={true} onClose={vi.fn()} />));
    expect(box.textContent).toContain("Niezapisane zmiany");
    expect(box.textContent).toContain("app/a.md");
    await act(async () => [...box.querySelectorAll("button")].find((b) => b.textContent === "Odrzuć zmiany")!.click());
    expect(box.textContent).not.toContain("Niezapisane zmiany");
    expect(fileDraft("/p/app", "a.md")).toBeUndefined();
  });

  it("warns that a secret draft will be lost on quit (M-43)", async () => {
    keepFileDraft("/p/app", ".env", "test change", "base");
    await act(async () => root.render(<QuitDialog persistent onClose={vi.fn()} />));
    expect(box.textContent).toContain("app/.env");
    expect(box.textContent).toContain("przepadnie po zamknięciu");
    expect(box.textContent).not.toContain("Desk zachowa je");
  });

  it("promises tmux persistence only when persistent is true", async () => {
    await act(async () => {
      root.render(<QuitDialog persistent={true} tmuxMissing={false} onClose={vi.fn()} />);
    });
    expect(box.textContent).toMatch(/działają dalej w tmux/i);
    expect(box.textContent).not.toMatch(/zostaną przerwane/i);
  });

  it("explains what stops and what returns on Windows (persistent false, tmuxMissing false)", async () => {
    await act(async () => {
      root.render(<QuitDialog persistent={false} tmuxMissing={false} onClose={vi.fn()} />);
    });
    expect(box.textContent).toMatch(/zostaną przerwane/i);
    expect(box.textContent).toMatch(/wrócą po ponownym uruchomieniu/i);
    expect(box.textContent).not.toMatch(/tmux/i);
  });

  it("adds a tmux hint on macOS/Linux when tmux is missing", async () => {
    setPrefs({ lang: "en" });
    await act(async () => {
      root.render(<QuitDialog persistent={false} tmuxMissing={true} onClose={vi.fn()} />);
    });
    expect(box.textContent).toMatch(/will be stopped/i);
    expect(box.textContent).toMatch(/come back on the next start/i);
    expect(box.textContent).toMatch(/Install tmux/i);
    expect(box.textContent).not.toMatch(/keep running in tmux/i);
  });
});
