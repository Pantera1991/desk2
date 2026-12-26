import { useEffect, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauriRuntime } from "@/lib/api";

/** The extensions of the built-in browser (src-tauri/src/browser_extensions.rs). */
export interface AddedExtension {
  id: string;
  name: string;
  icon: string | null;
  enabled: boolean;
  /** On all pages; else Desk asks on every new site. */
  everywhere: boolean;
  /** Its icon stands on the bar. */
  pinned: boolean;
  agentPages: boolean;
  /** Extensions that keep all of them away from the pages of agents. */
  heldBy: string[];
  /** Why it does not run. */
  error: string | null;
  /** From a folder and not from an app. */
  folder: boolean;
  passwords: boolean;
}
export interface FoundExtension {
  path: string;
  name: string;
  about: string;
  maker: string | null;
  signed: boolean;
  icon: string | null;
  /** A password manager that Desk knows. */
  passwords: boolean;
  permissions: string[];
  /** The sites it wants to work on; null for all of them. */
  sites: string[] | null;
}
export interface ExtensionAsk {
  id: number;
  extension: string;
  name: string;
  /** The site it wants to work on, or null when it wants more permissions. */
  site: string | null;
  permissions: string[];
}
export interface BrowserExtensions {
  /** Only a Mac has them. */
  available: boolean;
  /** The version of a macOS that is too old for them. */
  tooOld: string | null;
  added: AddedExtension[];
  found: FoundExtension[];
  asks: ExtensionAsk[];
}
interface Entry {
  data: BrowserExtensions | null;
  /** What runs now: the id or the path of an extension, or "folder". */
  busy: string | null;
  error: string | null;
}

const NOTHING: Entry = { data: null, busy: null, error: null };
let entry = NOTHING;
const listeners = new Set<() => void>();
const get = () => entry;
const set = (patch: Partial<Entry>) => {
  entry = { ...entry, ...patch };
  listeners.forEach((fn) => fn());
};

let turn = 0;
/** An answer that was asked for before a change does not undo it on the screen. */
async function load(): Promise<void> {
  const mine = ++turn;
  try {
    const data = await invoke<BrowserExtensions>("browser_extensions");
    if (mine === turn && !entry.busy) set({ data });
  } catch (e) {
    if (mine === turn) set({ error: String(e) });
  }
}

let stop: (() => void) | null = null;
/** An app that was installed meanwhile shows up when the person comes back to Desk. */
function watch() {
  let alive = true;
  let off: (() => void) | undefined;
  const again = () => void load();
  void listen("browser-extensions", again).then((fn) => (alive ? (off = fn) : fn()));
  window.addEventListener("focus", again);
  again();
  return () => {
    alive = false;
    off?.();
    window.removeEventListener("focus", again);
  };
}
const subscribe = (fn: () => void) => {
  if (!listeners.size && isTauriRuntime()) stop = watch();
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
    if (!listeners.size) {
      stop?.();
      stop = null;
    }
  };
};

/** True when it was done. */
async function run(busy: string, command: string, args: Record<string, unknown>): Promise<boolean> {
  if (entry.busy) return false;
  turn += 1;
  set({ busy, error: null });
  try {
    set({ data: await invoke<BrowserExtensions>(command, args), busy: null });
    return true;
  } catch (e) {
    set({ busy: null, error: String(e) });
    return false;
  }
}

export const browserExtensions = {
  /** `shown` is what the person read before saying yes; nothing more is allowed. */
  add: (shown: FoundExtension, everywhere: boolean) =>
    run(shown.path, "browser_extension_add", { path: shown.path, everywhere, agreed: { permissions: shown.permissions, sites: shown.sites } }),
  set: (id: string, wish: Partial<Pick<AddedExtension, "enabled" | "pinned" | "agentPages">>) => run(id, "browser_extension_set", { id, wish }),
  remove: (id: string) => run(id, "browser_extension_remove", { id }),
  retry: (id: string) => run(id, "browser_extension_retry", { id }),
  answer: (ask: ExtensionAsk, ok: boolean) => run(ask.extension, "browser_extension_answer", { ask: ask.id, ok }),
  open: (place: "store" | "update") => void invoke("browser_extension_open", { place }).catch((e) => set({ error: String(e) })),
  /** The person picks a folder; the answer is what the panel then asks about. */
  async folder(): Promise<FoundExtension | null> {
    if (entry.busy) return null;
    set({ busy: "folder", error: null });
    try {
      const found = await invoke<FoundExtension | null>("browser_extension_folder");
      set({ busy: null });
      return found;
    } catch (e) {
      set({ busy: null, error: String(e) });
      return null;
    }
  },
  /** Opens its popup under the button. */
  popup(id: string, button: Element) {
    const { x, y, width, height } = button.getBoundingClientRect();
    invoke("browser_extension_popup", { id, at: { x, y, width, height }, width: window.innerWidth }).catch((e) => set({ error: String(e) }));
  },
  forgetError: () => entry.error && set({ error: null }),
};

export function useBrowserExtensions(): Entry {
  return useSyncExternalStore(subscribe, get, get);
}

/** While the panel is open: an app from the App Store shows up by itself. */
export function useFreshExtensions() {
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const timer = window.setInterval(() => !document.hidden && void load(), 4_000);
    return () => window.clearInterval(timer);
  }, []);
}

/** The question about the page of `url`, if one waits. More permissions are asked about on every page. */
export function askFor(asks: ExtensionAsk[], url: string | undefined): ExtensionAsk | null {
  let site: string | null = null;
  try {
    site = new URL(url ?? "").hostname.toLowerCase();
  } catch {
    // No page, no site.
  }
  return asks.find((ask) => ask.site === null || ask.site === site) ?? null;
}
