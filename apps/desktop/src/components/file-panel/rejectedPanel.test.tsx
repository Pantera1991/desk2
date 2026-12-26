// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addRejectedIdea, clearRejectedIdeasCache, getRejectedIdeas } from "@/lib/rejectedIdeas";

vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));

import { RejectedIdeasSection } from "./RejectedIdeasSection";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  clearRejectedIdeasCache();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  clearRejectedIdeasCache();
});

describe("RejectedIdeasSection", () => {
  it("shows empty state, displays mockup & task rejections, and lets the owner delete and undo", async () => {
    await act(async () => root.render(<RejectedIdeasSection root="/p/shop" sessionKey="c1" />));
    expect(host.textContent).toContain("Brak odrzuconych pomysłów w tym projekcie");

    await act(async () => {
      addRejectedIdea("/p/shop", "mockup", "Ekran koszyka", "Bez karuzeli na górze", "c1");
      addRejectedIdea("/p/shop", "task", "Bash", "Nie uruchamiaj migracji automatycznie", "c1");
    });

    expect(host.textContent).toContain("Odrzucone pomysły");
    expect(host.textContent).toContain("Makieta");
    expect(host.textContent).toContain("Ekran koszyka");
    expect(host.textContent).toContain("Bez karuzeli na górze");
    expect(host.textContent).toContain("Zadanie");
    expect(host.textContent).toContain("Nie uruchamiaj migracji automatycznie");

    // Delete first card and verify undo bar appears and store updates.
    const delButtons = host.querySelectorAll<HTMLButtonElement>(".fp-rej-del");
    expect(delButtons).toHaveLength(2);
    await act(async () => delButtons[0].click());
    expect(getRejectedIdeas("/p/shop", "c1")).toHaveLength(1);
    expect(host.textContent).toContain("Usunięto wpis z listy odrzuconych.");

    // Undo restores the deleted entry.
    await act(async () => host.querySelector<HTMLButtonElement>(".fp-rej-undo-btn")!.click());
    expect(getRejectedIdeas("/p/shop", "c1")).toHaveLength(2);
    expect(host.querySelector(".fp-rej-undo")).toBeNull();
  });
});
