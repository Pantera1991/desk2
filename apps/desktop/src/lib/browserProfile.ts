import { useEffect, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "@/lib/api";
import { DESK_SESSION, isBotSession } from "@/lib/nativeBrowser";

/** Canonical store key matching `native_browser::storage_session`: regular sessions share `"desk"`. */
export const storageSession = (session: string) =>
  isBotSession(session) || session.startsWith("profile:") ? session : DESK_SESSION;

/** A profile of Chrome, Brave… on this computer (src-tauri/src/agent_browser/bring.rs). */
export interface BrowserProfile { sourceId: string; name: string; email: string | null; browserName: string }
export interface BrowserProfiles {
  /** Off a Mac the built-in browser cannot take the sign-ins of a profile yet. */
  supported: boolean;
  profiles: BrowserProfile[];
  /** The profile whose sign-ins this browser session has, and when they were taken. */
  used: { sourceId: string; name: string; at: number } | null;
  /** True when the command actually completed (false when cancelled or on initial load). */
  changed?: boolean;
}
interface Entry {
  data: BrowserProfiles | null;
  /** What runs now: the id of a profile, or "out". */
  busy: string | null;
  error: string | null;
}

const NOTHING: Entry = { data: null, busy: null, error: null };
/** One per browser cookie store: regular sessions share the owner store, bots keep their own. */
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
const get = (session: string) => entries.get(storageSession(session)) ?? NOTHING;
const set = (session: string, patch: Partial<Entry>) => {
  const key = storageSession(session);
  entries.set(key, { ...get(key), ...patch });
  listeners.forEach((fn) => fn());
};
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

const loading = new Set<string>();
async function load(session: string): Promise<void> {
  const key = storageSession(session);
  if (!isTauriRuntime()) return set(key, { data: { supported: false, profiles: [], used: null } });
  if (loading.has(key)) return;
  loading.add(key);
  try {
    const data = await invoke<BrowserProfiles>("browser_profiles", { sessionId: session });
    if (!get(key).busy) set(key, { data });
  } catch (e) {
    set(key, { error: String(e) });
  } finally {
    loading.delete(key);
  }
}

/** True when it was done; false after an error, or when the person said no. */
async function run(session: string, busy: string, command: string, args: Record<string, unknown>): Promise<boolean> {
  const key = storageSession(session);
  if (get(key).busy) return false;
  const before = get(key).data?.used?.at;
  set(key, { busy, error: null });
  try {
    const data = await invoke<BrowserProfiles>(command, { sessionId: session, ...args });
    set(key, { data, busy: null });
    return typeof data.changed === "boolean" ? data.changed : data.used?.at !== before;
  } catch (e) {
    set(key, { busy: null, error: String(e) });
    return false;
  }
}

/** Test-only helper to clear cached profile state between test cases. */
export function _resetBrowserProfilesForTest(): void {
  entries.clear();
  loading.clear();
}

export const takeProfile = (session: string, sourceId: string) => run(session, sourceId, "browser_profile_use", { sourceId });
export const signOut = (session: string) => run(session, "out", "browser_sign_out", {});

export function useBrowserProfiles(session: string): Entry {
  useEffect(() => void load(session), [session]);
  return useSyncExternalStore(subscribe, () => get(session), () => get(session));
}
