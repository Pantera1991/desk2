// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { makeTr } from "@/i18n/tpl";

let lang: "pl" | "en" = "pl";
vi.mock("@/dc/useTr", () => ({ useTr: () => makeTr(lang) }));

import { GoneFolderBar } from "./GoneFolderBar";

test("says that the folder is gone and goes on in the project only after a click (M-38)", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  const root = createRoot(host);
  const go = vi.fn();
  const show = (project: { path: string; name: string } | null) => act(async () => root.render(<GoneFolderBar project={project} onContinue={go} />));
  await show({ path: "/p/crm", name: "crm" });
  expect(host.textContent).toContain("Folderu tej rozmowy już nie ma. Możesz ją czytać, a pisać dalej w folderze projektu „crm”.");
  expect(go).not.toHaveBeenCalled();
  await act(async () => host.querySelector("button")!.click());
  expect(go).toHaveBeenCalledExactlyOnceWith("/p/crm");
  await show(null);
  expect(host.querySelector("button")).toBeNull();
  expect(host.textContent).toContain("wybierz inny folder pod polem wiadomości");
  lang = "en";
  await show({ path: "/p/crm", name: "crm" });
  expect(host.textContent).toMatch(/is gone.*project “crm”.*Go on in the project folder/);
  await act(async () => root.unmount());
});
