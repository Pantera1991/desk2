// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { invoke, events } = vi.hoisted(() => ({ invoke: vi.fn(), events: [] as (() => void)[] }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async (_: string, fn: () => void) => { events.push(fn); return () => {}; } }));
vi.mock("@/lib/api", () => ({ isTauriRuntime: () => true }));

import { askFor, type AddedExtension, type BrowserExtensions, type ExtensionAsk, type FoundExtension } from "@/lib/browserExtensions";
import type { NativeTab } from "@/lib/nativeBrowser";
import { setPrefs } from "@/state/prefs";
import { ExtensionAskBar, ExtensionButtons, ExtensionPanel } from "./BrowserExtensions";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const VAULT: FoundExtension = {
  path: "/Applications/Vault.app/Contents/PlugIns/safari.appex", name: "Vault", about: "Keeps passwords", maker: "Vault Inc", signed: true, icon: null, passwords: true,
  permissions: ["tabs", "storage", "clipboardWrite", "alarms", "notInOurList"], sites: null,
};
const FOLDER: FoundExtension = { ...VAULT, path: "/tmp/notes", name: "Notes", maker: null, signed: false, passwords: false, permissions: [], sites: ["https://notes.example/*"] };
const ADDED: AddedExtension = {
  id: "com.example.vault", name: "Vault", icon: "data:image/png;base64,AA==", enabled: true, everywhere: true, pinned: true, agentPages: false, heldBy: [], error: null, folder: false, passwords: true,
};
const ASK: ExtensionAsk = { id: 7, extension: ADDED.id, name: "Vault", site: "shop.example", permissions: [] };
const page = { id: "t1", sessionId: "desk", url: "https://shop.example/", title: "", loading: false, extended: true, zoom: 1 } satisfies NativeTab;
let answer: BrowserExtensions;
let host: HTMLElement;
let root: Root;
const draw = (tab: NativeTab | null = page, panel = true) => act(async () => root.render(
  <>
    <header><ExtensionButtons tab={tab} open={panel} onToggle={() => {}} className="key" /></header>
    <ExtensionAskBar tab={tab} />
    {panel && <ExtensionPanel tab={tab} onClose={() => {}} />}
  </>,
));
const name = (b: Element) => b.getAttribute("aria-label") ?? b.textContent;
const button = (wanted: string) => [...host.querySelectorAll("button")].find((b) => name(b) === wanted)!;
const click = (wanted: string) => act(async () => button(wanted).click());
const onBar = () => [...host.querySelectorAll("header button")].map(name);

beforeEach(() => {
  setPrefs({ lang: "pl" });
  answer = { available: true, tooOld: null, added: [], found: [], asks: [] };
  invoke.mockReset();
  invoke.mockImplementation(async (command: string) => (command === "browser_extension_folder" ? FOLDER : answer));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("offers Bitwarden when this Mac has no extension, and shows a new one by itself", async () => {
  await draw();
  await click("Pokaż w App Store");
  expect(invoke).toHaveBeenLastCalledWith("browser_extension_open", { place: "store" });
  answer = { ...answer, found: [VAULT] };
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(host.querySelector(".profile-row small")!.textContent).toBe("Hasła · Vault Inc");
  expect(host.textContent).not.toContain("Bitwarden");
});

it("asks before it adds, and names what else the extension can do", async () => {
  answer = { ...answer, found: [VAULT] };
  await draw();
  await click("Dodaj: Vault");
  expect(document.activeElement!.textContent).toBe("Dodać Vault?");
  expect(host.querySelector(".extension-who p")!.textContent).toBe("Vault Inc · podpis sprawdzony");
  expect([...host.querySelectorAll(".extension-can b")].map((b) => b.textContent)).toEqual(["Czytać i zmieniać strony", "Widzieć adresy otwartych kart", "Zapisywać swoje dane na tym Macu", "A także"]);
  expect(host.querySelector(".extension-can li:last-child small")!.textContent).toBe("kopiować do schowka, uprawnienie „notInOurList”");
  expect(invoke).not.toHaveBeenCalledWith("browser_extension_add", expect.anything());
  answer = { ...answer, found: [], added: [ADDED] };
  await click("Dodaj rozszerzenie");
  expect(invoke).toHaveBeenLastCalledWith("browser_extension_add", { path: VAULT.path, everywhere: true, agreed: { permissions: VAULT.permissions, sites: null } });
  expect(onBar()).toEqual(["Vault", "Rozszerzenia"]);
  expect(host.querySelector(".extension-row small")!.textContent).toBe("Włączone na wszystkich stronach");
});

it("says that a folder is not signed, on which sites it works, and keeps the choice to ask", async () => {
  await draw();
  await click("Wczytaj z folderu…");
  expect(host.querySelector(".extension-who p")!.textContent).toContain("bez podpisu");
  expect(host.querySelector(".extension-can small")!.textContent).toBe("Widzi też to, co wpisujesz. Tylko na: https://notes.example/*.");
  await act(async () => host.querySelectorAll<HTMLInputElement>("input[type=radio]")[1].click());
  invoke.mockImplementation(async () => { throw "brakuje pliku"; });
  await click("Dodaj rozszerzenie");
  expect(invoke).toHaveBeenLastCalledWith("browser_extension_add", { path: FOLDER.path, everywhere: false, agreed: { permissions: [], sites: FOLDER.sites } });
  expect(host.querySelector("[role=alert]")!.textContent).toBe("brakuje pliku");
});

it("turns things on and off and removes only after a second yes", async () => {
  answer = { ...answer, added: [{ ...ADDED, agentPages: true, heldBy: ["Notes"] }] };
  await draw();
  await act(async () => host.querySelector<HTMLElement>(".extension-name")!.click());
  expect(host.querySelector(".extension-more .extension-warn")!.textContent).toBe("Zadziała, gdy włączysz to też dla: Notes.");
  await click("Strony otwarte przez agentów: Vault");
  expect(invoke).toHaveBeenLastCalledWith("browser_extension_set", { id: ADDED.id, wish: { agentPages: false } });
  await click("Ikona na pasku: Vault");
  expect(invoke).toHaveBeenLastCalledWith("browser_extension_set", { id: ADDED.id, wish: { pinned: false } });
  await click("Usuń z Deska");
  expect(host.querySelector(".extension-more p")!.textContent).toBe("Usunąć Vault z Deska?Desk zapomni też jego dane i logowanie. Sejf i aplikacja zostają.");
  expect(invoke).not.toHaveBeenCalledWith("browser_extension_remove", expect.anything());
  await click("Usuń");
  expect(invoke).toHaveBeenLastCalledWith("browser_extension_remove", { id: ADDED.id });
});

it("opens the popup under its icon, and says why it does not work on a page of an agent", async () => {
  answer = { ...answer, added: [ADDED, { ...ADDED, id: "off", name: "Off", enabled: false }, { ...ADDED, id: "hidden", name: "Hidden", pinned: false }] };
  await draw(page, false);
  expect(onBar()).toEqual(["Vault", "Rozszerzenia"]);
  await click("Vault");
  expect(invoke).toHaveBeenLastCalledWith("browser_extension_popup", { id: ADDED.id, at: { x: 0, y: 0, width: 0, height: 0 }, width: window.innerWidth });
  await draw({ ...page, extended: false }, false);
  expect(onBar()[0]).toBe("Vault. To strona agenta, więc rozszerzenie tu nie działa.");
});

it("shows what went wrong and tries again", async () => {
  answer = { ...answer, added: [{ ...ADDED, error: "brakuje pliku manifest.json" }] };
  await draw();
  expect(host.querySelector("[data-bad]")!.textContent).toBe("Nie wczytało się: brakuje pliku manifest.json");
  expect(onBar()).toEqual(["Rozszerzenia"]);
  await click("Spróbuj ponownie: Vault");
  expect(invoke).toHaveBeenLastCalledWith("browser_extension_retry", { id: ADDED.id });
});

it("asks about a site only on that site", async () => {
  answer = { ...answer, added: [ADDED], asks: [ASK] };
  await draw({ ...page, url: "https://news.example/" }, false);
  expect(host.querySelector("[role=status]")).toBeNull();
  await draw(page, false);
  expect(host.querySelector("[role=status] span")!.textContent).toBe("Vault chce działać na stronie shop.example. Zobaczy ją i to, co na niej wpisujesz.");
  answer = { ...answer, asks: [] };
  await click("Pozwól");
  expect(invoke).toHaveBeenLastCalledWith("browser_extension_answer", { ask: 7, ok: true });
  expect(host.querySelector("[role=status]")).toBeNull();
  answer = { ...answer, asks: [{ ...ASK, site: null, permissions: ["downloads"] }] };
  await act(async () => events.at(-1)!());
  expect(host.querySelector("[role=status] span")!.textContent).toBe("Vault prosi o więcej: pobierać pliki.");
  expect(askFor(answer.asks, undefined)?.id).toBe(7);
});

it("sends a Mac with an old system to its updates, and has no button on other systems", async () => {
  answer = { ...answer, tooOld: "14.7" };
  await draw();
  expect(host.textContent).toContain("Ten Mac ma macOS 14.7.");
  await click("Otwórz uaktualnienia systemu");
  expect(invoke).toHaveBeenLastCalledWith("browser_extension_open", { place: "update" });
  answer = { available: false, tooOld: null, added: [], found: [], asks: [] };
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(onBar()).toEqual([]);
});
