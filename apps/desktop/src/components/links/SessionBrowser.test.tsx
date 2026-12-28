// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
const events = vi.hoisted(() => new Map<string, Set<(e: { payload: unknown }) => void>>());
const place = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, fn: (e: { payload: unknown }) => void) => {
    if (!events.has(name)) events.set(name, new Set());
    events.get(name)!.add(fn);
    return () => events.get(name)!.delete(fn);
  },
}));
vi.mock("@/lib/api", () => ({ isTauriRuntime: () => true, api: { openExternal: vi.fn(async () => {}) } }));
vi.mock("@/lib/pageStage", () => ({ usePageStage: (_surface: string, find: () => Element | null, on: boolean) => place(on ? find : null) }));
const layout = vi.hoisted(() => ({ keys: {} as Record<string, string> }));
vi.mock("@/state/deskContext", () => ({ useDesk: () => ({ layout }) }));
vi.mock("@/state/prefs", () => ({ useT: () => (key: string) => key, usePrefs: () => ({ lang: "pl" }) }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/lib/platform", () => ({ isMac: () => true }));

import { linkState, openBeside, registerBesideHost, closeBeside } from "@/lib/links";
import { SessionBrowser } from "./SessionBrowser";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const snapshot = (over: Record<string, unknown> = {}, session = "desk") => ({
  activeSession: session, activeTabId: "t1", visible: false, sessionCounts: {},
  tabs: [{ id: "t1", sessionId: session, url: "https://allegro.pl/", title: "Allegro", loading: false, zoom: 1, ...over }],
});
let host: HTMLElement;
let root: Root;
let leave: () => void;
const outside = vi.fn();
const draw = async (blocked = false, session = "desk") => {
  await act(async () => root.render(<><textarea /><SessionBrowser blocked={blocked} session={session} /></>));
  await act(async () => void (await new Promise((done) => setTimeout(done, 5))));
};
const press = (el: EventTarget, over: Partial<KeyboardEventInit> = {}) => {
  const event = new KeyboardEvent("keydown", { key: "w", code: "KeyW", metaKey: true, bubbles: true, cancelable: true, ...over });
  act(() => void el.dispatchEvent(event));
  return event;
};
const stands = () => place.mock.lastCall![0] !== null;
const open = (session = "desk") => linkState().open.has(session);

beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args?: { sessionId?: string }) =>
    command === "browser_profiles" ? { supported: true, profiles: [], used: null } : snapshot({}, args?.sessionId));
  outside.mockReset();
  place.mockClear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  leave = registerBesideHost();
  openBeside();
  window.addEventListener("keydown", outside);
});
afterEach(async () => {
  await act(async () => root.unmount());
  window.removeEventListener("keydown", outside);
  host.remove();
  closeBeside();
  leave();
});

describe("the browser beside a session", () => {
  it("lets the page stand only on its empty stage, under the bar with ✕", async () => {
    await draw();
    expect(stands()).toBe(true);
    const stage = place.mock.lastCall![0]() as Element;
    expect(stage.className).toBe("session-browser-stage");
    expect(stage.querySelector("button")).toBeNull();
    expect(host.querySelector("header [aria-label='link.close']")).not.toBeNull();
  });

  it("lets no page stand when it is blocked, failed or not this session's", async () => {
    await draw(true);
    expect(stands()).toBe(false);
    await draw(false);
    expect(stands()).toBe(true);
    const say = (payload: unknown) => act(async () => events.get("native-browser-state")!.forEach((fn) => fn({ payload })));
    await say(snapshot({ failed: true }));
    expect(stands(), "failed").toBe(false);
    await say(snapshot({}, "bot:a"));
    expect(stands(), "another browser").toBe(false);
    await say({ ...snapshot(), tabs: [], activeTabId: null });
    expect(stands(), "no tab").toBe(false);
    await say(snapshot());
    expect(stands()).toBe(true);
  });

  it("shows the choice of a profile in place of the page, and the page again after it", async () => {
    await draw();
    const toggle = () => act(async () => host.querySelector<HTMLButtonElement>("header [aria-label='link.profile']")!.click());
    await toggle();
    expect(stands()).toBe(false);
    expect(host.querySelector(".session-browser-stage .profile-panel")).not.toBeNull();
    await toggle();
    expect(stands()).toBe(true);
  });

  it("selects the whole address on the press that comes to it, and the next press puts the cursor there (M-11)", async () => {
    await draw();
    const field = host.querySelector<HTMLInputElement>(".session-browser-address input")!;
    /** WebKit: mousedown, then the focus, and with the button up the cursor lands under the mouse. */
    const click = (at: number) => act(async () => {
      if (!field.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }))) return;
      field.focus();
      field.setSelectionRange(at, at);
    });
    const selected = () => [field.selectionStart, field.selectionEnd];
    const whole = [0, "https://allegro.pl/".length];
    await click(9);
    expect(selected()).toEqual(whole);
    await click(9);
    expect(selected()).toEqual([9, 9]);
    // From the chat beside it.
    await act(async () => host.querySelector("textarea")!.focus());
    await click(4);
    expect(selected()).toEqual(whole);
    // From the native page: only `blur`, and the field stays the active element.
    await click(4);
    expect(selected()).toEqual([4, 4]);
    await act(async () => void field.dispatchEvent(new FocusEvent("blur")));
    await click(4);
    expect(selected()).toEqual(whole);
  });

  it("closes with ✕ and with ⌘W, also while the person writes, and the key goes no further", async () => {
    await draw();
    await act(async () => host.querySelector<HTMLButtonElement>("header [aria-label='link.close']")!.click());
    expect(open()).toBe(false);
    for (const field of ["textarea", ".session-browser-address input"]) {
      act(() => void openBeside());
      const event = press(host.querySelector(field)!);
      expect(open(), field).toBe(false);
      expect(event.defaultPrevented).toBe(true);
    }
    // Nobody else may take the same ⌘W for closing a session or a project.
    expect(outside).not.toHaveBeenCalled();
  });

  it("closes with the person's own shortcut while they write, and ⌘W then does nothing to it", async () => {
    layout.keys = { preview: "⌘⌥P" };
    try {
      await draw();
      const field = host.querySelector("textarea")!;
      press(field);
      expect(open()).toBe(true);
      press(field, { key: "π", code: "KeyP", altKey: true });
      expect(open()).toBe(false);
    } finally {
      layout.keys = {};
    }
  });

  it("closes with ⌘W pressed inside the page", async () => {
    await draw();
    await act(async () => events.get("native-page-close")!.forEach((fn) => fn({ payload: null })));
    expect(open()).toBe(false);
  });

  it("leaves other keys alone, and ⌘W too while a dialog is open", async () => {
    await draw();
    press(host.querySelector("textarea")!, { key: "e", code: "KeyE" });
    expect(open()).toBe(true);
    await draw(true);
    press(host.querySelector("textarea")!);
    expect(open()).toBe(true);
    expect(outside).toHaveBeenCalledTimes(2);
  });

  it("closes only the bot's own browser", async () => {
    const away = registerBesideHost("bot:a");
    openBeside();
    await draw(false, "bot:a");
    press(host.querySelector("textarea")!);
    expect([...linkState().open]).toEqual(["desk"]);
    act(away);
  });

  it("keeps separate pane widths per session and ignores snapshots from another session", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    try {
      const leaveA = registerBesideHost("session:proj-0");
      act(() => void openBeside());
      await draw(false, "session:proj-0");
      const resizer = host.querySelector<HTMLElement>(".session-browser-resize")!;
      act(() => void resizer.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true })));
      const widthA = host.querySelector<HTMLElement>(".session-browser")!.style.width;
      expect(widthA).toBe("540px");

      // Switching to another session in the same project starts with its own independent width.
      act(leaveA);
      const leaveB = registerBesideHost("session:proj-1");
      act(() => void openBeside());
      await act(async () => root.render(<><textarea /><SessionBrowser key="session:proj-1" blocked={false} session="session:proj-1" /></>));
      await act(async () => void (await new Promise((done) => setTimeout(done, 5))));
      expect(host.querySelector<HTMLElement>(".session-browser")!.style.width).toBe("520px");

      // A snapshot from session:proj-0 must not make session:proj-1 display proj-0's page.
      await act(async () => events.get("native-browser-state")!.forEach((fn) => fn({ payload: snapshot({}, "session:proj-0") })));
      expect(stands()).toBe(false);

      act(() => {
        closeBeside("session:proj-0");
        closeBeside("session:proj-1");
        leaveB();
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
