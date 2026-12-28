import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** The native pages of src-tauri/src/native_browser.rs. Nothing here shows one: `usePageStage` says where it stands. */
export interface NativeTab {
  id: string;
  sessionId: string;
  url: string;
  title: string;
  loading: boolean;
  /** Nothing opened: no such address or no connection. */
  failed?: boolean;
  /** An agent works in this tab now. */
  agent?: boolean;
  /** Extensions work on this page. */
  extended?: boolean;
  zoom: number;
}
export interface NativeBrowserSnapshot {
  activeSession: string;
  activeTabId: string | null;
  visible: boolean;
  devtools?: boolean;
  tabs: NativeTab[];
  sessionCounts: Record<string, number>;
}
/** An agent opened a page (browser_tool.rs): `chat` is its conversation, `session` the browser it works in. */
export interface AgentPage { chat: string; session: string; tab: string }
/** A file a page saves in Downloads; `ok` is null while it runs. */
export interface PageDownload { sessionId: string; tabId: string; path: string; ok: boolean | null }

/** The browser session of Przeglądarka itself: shared logins and tabs. */
export const DESK_SESSION = "desk";

function fnv1a32(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** Matches `native_browser::sanitize_session_id` in Rust so UI and agent always agree on session IDs. */
export function sanitizeSessionId(raw?: string | null): string {
  const trimmed = (raw ?? DESK_SESSION).trim();
  if (!trimmed) return DESK_SESSION;
  const clean = trimmed.replace(/[^a-zA-Z0-9-_:]/g, "");
  if (!clean) return DESK_SESSION;
  if (clean.length <= 64) return clean;
  return `${clean.slice(0, 55)}-${fnv1a32(clean)}`;
}

/** A bot's own browser: its tabs and logins show only beside that bot's chat. */
export const botSession = (botId: string) => sanitizeSessionId(`bot:${botId}`);
export const isBotSession = (session: string) => session.startsWith("bot:");
/** A regular session's own browser: isolated tabs and control, shared owner logins. */
export const isChatSession = (session: string) => session.startsWith("session:");
/** Sessions whose tabs live beside their own chat rather than in the default Przeglądarka view. */
export const isPrivateBrowserSession = (session: string) => isBotSession(session) || isChatSession(session);

/**
 * Canonical browser session ID for a session tile (`slug` / `seschat:<slug>` / `tile:<slug>`),
 * loose conversation (`chat-...`), or bot (`bot:<id>`). Matches `browser_tool::session_of` in Rust.
 */
export function sessionBrowserId(key?: string | null): string {
  const trimmed = key?.trim() ?? "";
  if (!trimmed) return DESK_SESSION;
  if (trimmed === DESK_SESSION || trimmed.startsWith("bot:") || trimmed.startsWith("profile:") || trimmed.startsWith("session:")) {
    return sanitizeSessionId(trimmed);
  }
  const bare = trimmed.startsWith("seschat:")
    ? trimmed.slice("seschat:".length)
    : trimmed.startsWith("tile:")
      ? trimmed.slice("tile:".length)
      : trimmed;
  return bare ? sanitizeSessionId(`session:${bare}`) : DESK_SESSION;
}

const call = (command: string, args?: Record<string, unknown>) => invoke<NativeBrowserSnapshot>(`native_browser_${command}`, args);

export const nativeBrowser = {
  state: () => call("state"),
  select: (defaultUrl: string | null, sessionId = DESK_SESSION) => call("select_session", { sessionId, defaultUrl }),
  open: (url: string, sessionId = DESK_SESSION) => call("open_tab", { sessionId, url, activate: true }),
  activate: (tabId: string) => call("activate_tab", { tabId }),
  /** Show an agent's tab, unless the person reads a page of their own there now. */
  follow: (tabId: string) => call("follow_tab", { tabId }),
  close: (tabId: string) => call("close_tab", { tabId }),
  navigate: (tabId: string, url: string) => call("navigate", { tabId, url }),
  action: (tabId: string, action: "back" | "forward" | "reload" | "stop") => call("action", { tabId, action }),
  onState: (fn: (snapshot: NativeBrowserSnapshot) => void) => listen<NativeBrowserSnapshot>("native-browser-state", (e) => e.payload && fn(e.payload)),
  onAgentPage: (fn: (page: AgentPage) => void) => listen<AgentPage>("browser-beside", (e) => e.payload && fn(e.payload)),
  onDownload: (fn: (download: PageDownload) => void) => listen<PageDownload>("native-browser-download", (e) => e.payload && fn(e.payload)),
  /** ⌘W while a page has the keyboard: Desk's page does not get that key (src-tauri/src/mac_keys.rs). */
  onCloseKey: (fn: () => void) => listen("native-page-close", () => fn()),
};
