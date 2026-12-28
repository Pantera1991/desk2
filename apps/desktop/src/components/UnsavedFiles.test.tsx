// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { dropFileDraft, keepFileDraft } from "@/lib/fileDrafts";
import { setPrefs } from "@/state/prefs";
import { UnsavedFiles } from "./UnsavedFiles";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
  setPrefs({ lang: "pl" });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    dropFileDraft("/work/sklep", "notatki.txt");
    dropFileDraft("/work/sklep", ".env");
    root.unmount();
  });
  host.remove();
});

const render = () => act(async () => root.render(<UnsavedFiles />));

it("mentions lost drafts only when at least one draft will actually be lost on quit (N-7)", async () => {
  // Only a kept draft (e.g. notatki.txt): never warn about drafts being lost.
  await act(async () => keepFileDraft("/work/sklep", "notatki.txt", "stare", "nowe"));
  await render();
  expect(host.textContent).toContain("Szkice wrócą po ponownym uruchomieniu Deska.");
  expect(host.textContent).not.toContain("przepadną");

  // Mixed kept + non-kept (.env): tell the owner to check which ones will be lost.
  await act(async () => keepFileDraft("/work/sklep", ".env", "A=1", "A=2"));
  await render();
  expect(host.textContent).toContain("Sprawdź poniżej, które szkice przepadną po zamknięciu.");
  expect(host.textContent).toContain("przepadnie po zamknięciu");

  // Only non-kept (.env): state plainly that these drafts will be lost.
  await act(async () => dropFileDraft("/work/sklep", "notatki.txt"));
  await render();
  expect(host.textContent).toContain("Te szkice przepadną po zamknięciu.");
  expect(host.textContent).not.toContain("Sprawdź poniżej, które");
});
