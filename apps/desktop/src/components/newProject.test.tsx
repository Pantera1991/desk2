// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { setPrefs } from "@/state/prefs";
import { NewProjectDialog } from "./dialogs";

vi.mock("@/state/deskContext", () => ({ useDesk: () => ({ locked: false, layout: {} }) }));

let root: Root;
let host: HTMLDivElement;
const on = { onClose: vi.fn(), onCreate: vi.fn(), onClone: vi.fn(), onOpen: vi.fn() };
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });
const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === name)!;
const click = async (name: string) => { await act(async () => button(name).click()); await settle(); };
const type = async (value: string) => {
  const input = document.querySelector<HTMLInputElement>("input.field")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
};

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setPrefs({ lang: "pl" });
  vi.clearAllMocks();
  vi.spyOn(api, "githubRepos").mockResolvedValue(["a/desk2", "a/nowe"].map((fullName) => ({ fullName, description: null, private: true })));
  vi.spyOn(api, "existingProject").mockImplementation(async (dir, name) => (name === "desk2" ? `${dir}/desk2` : null));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(
    <QueryClientProvider client={new QueryClient()}><NewProjectDialog initialName="" agents={[]} projectsDir="/p" {...on} /></QueryClientProvider>,
  ));
  await settle();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); });

it("opens the folder that is already there instead of failing", async () => {
  await type("desk2");
  expect(document.body.textContent).toContain("Ten folder już istnieje");
  await click("Otwórz istniejący");
  expect(on.onOpen).toHaveBeenCalledWith("/p/desk2", "claude");
  expect(on.onCreate).not.toHaveBeenCalled();
});

it("creates a project under a free name", async () => {
  await type("sklep");
  await click("Utwórz i otwórz sesję");
  expect(on.onCreate).toHaveBeenCalledWith({ name: "sklep", agent: "claude", git: true, auto: false });
});

it("clones at once when the folder is free", async () => {
  await click("nowe");
  expect(on.onClone).toHaveBeenCalledWith("a/nowe", "nowe", "claude");
});

it("offers the existing folder or another name when the folder of a repository is taken", async () => {
  await click("desk2");
  expect(on.onClone).not.toHaveBeenCalled();
  expect(button("Otwórz istniejący")).toBeTruthy();
  await type("desk2-kopia");
  await click("Sklonuj i otwórz sesję");
  expect(on.onClone).toHaveBeenCalledWith("a/desk2", "desk2-kopia", "claude");
});

it("shows a persistent error in the dialog when creation fails (M-1, W-03)", async () => {
  on.onCreate.mockResolvedValueOnce("Brak programu git. Zainstaluj Git dla Windows (git-scm.com) albo odznacz „git init”.");
  await type("nowy-bez-gita");
  await click("Utwórz i otwórz sesję");
  const alert = document.querySelector("[role='alert']");
  expect(alert?.textContent).toContain("Brak programu git");
  // Unchecking git init clears the error so the user can retry.
  const checkbox = document.querySelector<HTMLInputElement>("input[type='checkbox']")!;
  await act(async () => { checkbox.click(); });
  expect(document.querySelector("[role='alert']")).toBeNull();
});

it("flags slashes immediately and lets the user pick an existing folder (L-14)", async () => {
  await type("Projekty/proba");
  expect(document.querySelector("[role='alert']")?.textContent).toContain("ukośników");
  expect(button("Utwórz i otwórz sesję").disabled).toBe(true);
  expect(on.onCreate).not.toHaveBeenCalled();

  const pickFolder = vi.fn(async () => "/home/tester/Projekty/proba");
  await act(async () => root.render(
    <QueryClientProvider client={new QueryClient()}>
      <NewProjectDialog initialName="" agents={[]} projectsDir="/p" {...on} onPickFolder={pickFolder} />
    </QueryClientProvider>,
  ));
  await settle();
  await click("Wybierz istniejący folder…");
  expect(pickFolder).toHaveBeenCalledOnce();
  expect(on.onOpen).toHaveBeenCalledWith("/home/tester/Projekty/proba", "claude");
});
