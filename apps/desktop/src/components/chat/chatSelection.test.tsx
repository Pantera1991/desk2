// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DcView } from "@/dc/logic";
import { makeTr } from "@/i18n/tpl";
import { emptyChat, type AgentTurn, type Turn, type UserTurn } from "@/lib/chatModel";
import {
  defaultSelectAll,
  formatChatTranscript,
  isChatSelectAllKey,
  selectAllPressed,
} from "@/lib/chatSelection";
import type { ThreadMeta } from "@/lib/chatStore";
import { setPrefs } from "@/state/prefs";
import { Component, INITIAL_VISIBLE_TURNS, type ChatPaneProps } from "./chat.logic";
import template from "./chat.tpl.html?raw";

const mockPlatform = vi.hoisted(() => ({ mac: true }));
const invoke = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@tauri-apps/api/core", async (orig) => ({ ...(await orig<typeof import("@tauri-apps/api/core")>()), invoke }));
vi.mock("@/lib/runtime", async (orig) => ({ ...(await orig<typeof import("@/lib/runtime")>()), isTauriRuntime: () => true }));
vi.mock("@/lib/platform", async (orig) => {
  const actual = await orig<typeof import("@/lib/platform")>();
  return { ...actual, isMac: () => mockPlatform.mac };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const userTurn = (id: string, text: string, at: number, attachments: string[] = []): UserTurn => ({
  id,
  role: "user",
  text,
  attachments,
  at,
});

const agentTurn = (id: string, text: string, at: number, extra: Partial<AgentTurn> = {}): AgentTurn => ({
  id,
  role: "agent",
  blocks: [{ kind: "text", text }],
  running: false,
  interrupted: false,
  at,
  endedAt: at + 500,
  error: null,
  agent: "claude",
  model: "Claude Sonnet",
  ...extra,
});

function makeProps(id: string, turns: Turn[], extra: Partial<ChatPaneProps> = {}, metaPatch: Partial<ThreadMeta> = {}): ChatPaneProps {
  const tr = makeTr("pl");
  const chat = { ...emptyChat(), turns };
  const meta: ThreadMeta = {
    id,
    title: "",
    modelIdx: 0,
    effort: 2,
    perm: "ask",
    cwd: "/p",
    projectPath: "/p",
    projectName: "proj",
    started: true,
    createdAt: 0,
    tile: id.startsWith("seschat:") ? id.slice(8) : null,
    mirror: false,
    ...metaPatch,
  };
  return {
    thread: { meta, chat },
    files: [],
    skills: [],
    mcp: [],
    projects: [],
    cleanDir: "/empty",
    branch: null,
    tile: !!meta.tile,
    actions: {
      send: vi.fn(),
      interrupt: vi.fn(),
      answer: vi.fn(),
      configure: vi.fn(() => true),
      setFolder: vi.fn(),
      pickFiles: vi.fn(async () => []),
      openFolder: vi.fn(),
      workflow: vi.fn(),
      copy: vi.fn(async () => {}),
    },
    tr,
    lang: "pl",
    toast: vi.fn(),
    ...extra,
  };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  mockPlatform.mac = true;
  setPrefs({ lang: "pl" });
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  window.getSelection()?.removeAllRanges();
  host.remove();
  vi.unstubAllGlobals();
});

function fireKey(target: EventTarget, init: Partial<KeyboardEventInit>): KeyboardEvent {
  const ev = new KeyboardEvent("keydown", { key: "a", code: "KeyA", bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(ev); });
  return ev;
}

function fireSelectAllShortcut(): CustomEvent<string> {
  const ev = new CustomEvent("desk-shortcut", { detail: "selectAll", cancelable: true });
  act(() => { window.dispatchEvent(ev); });
  return ev;
}

function fireCopy(target: EventTarget = document.activeElement ?? document.body): { prevented: boolean; text: string | null } {
  let text: string | null = null;
  const ev = new Event("copy", { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(ev, "clipboardData", {
    value: {
      setData: (type: string, value: string) => {
        if (type === "text/plain") text = value;
      },
    },
  });
  act(() => { target.dispatchEvent(ev); });
  return { prevented: ev.defaultPrevented, text };
}

describe("chat select-all shortcut rules (macOS vs Windows/Linux)", () => {
  it("matches Cmd+A everywhere on macOS, Ctrl+A only outside text fields on macOS, and Ctrl+A everywhere on Windows/Linux", () => {
    const cmdA = { metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, key: "a", code: "KeyA" };
    const ctrlA = { metaKey: false, ctrlKey: true, altKey: false, shiftKey: false, key: "a", code: "KeyA" };

    expect(isChatSelectAllKey(cmdA, false, true)).toBe(true);
    expect(isChatSelectAllKey(cmdA, true, true)).toBe(true);
    expect(isChatSelectAllKey(ctrlA, false, true)).toBe(true);
    expect(isChatSelectAllKey(ctrlA, true, true)).toBe(false);

    expect(isChatSelectAllKey(ctrlA, false, false)).toBe(true);
    expect(isChatSelectAllKey(ctrlA, true, false)).toBe(true);
    expect(isChatSelectAllKey(cmdA, false, false)).toBe(false);
    expect(isChatSelectAllKey(cmdA, true, false)).toBe(false);
  });

  it("formats the full conversation cleanly in order without button labels, line numbers, or hidden chrome", () => {
    const turns: Turn[] = [
      userTurn("u1", "Pierwsze pytanie", 1000),
      {
        ...agentTurn("a1", "", 2000),
        blocks: [
          { kind: "thinking", text: "ukryte myślenie" },
          { kind: "tool", id: "t1", name: "Bash", input: "ls", status: "ok", output: "123 raw line" },
          { kind: "text", text: "Pierwsza odpowiedź z kodem:\n```ts\nconst x = 1;\n```" },
        ],
      },
      userTurn("u2", "", 3000, ["/tmp/zrzut.png"]),
      agentTurn("a2", "Druga odpowiedź", 4000, { agent: "codex" }),
    ];
    const out = formatChatTranscript(turns, { userLabel: "Ty", agentLabel: "Claude" });
    expect(out).toBe(
      [
        "Ty:\nPierwsze pytanie",
        "Claude:\nPierwsza odpowiedź z kodem:\n```ts\nconst x = 1;\n```",
        "Ty:\n[zrzut.png]",
        "Codex:\nDruga odpowiedź",
      ].join("\n\n"),
    );
    expect(out).not.toContain("ukryte myślenie");
    expect(out).not.toContain("123 raw line");
    expect(out).not.toContain("Kopiuj");
  });
});

describe("chat select-all and copy inside mounted ChatPane", () => {
  it("selects all messages including offscreen/older turns and excludes sidebar and buttons, then copies full transcript", async () => {
    const turns: Turn[] = [];
    for (let i = 1; i <= INITIAL_VISIBLE_TURNS + 10; i++) {
      turns.push(i % 2 === 1 ? userTurn(`u${i}`, `Pytanie numer ${i}`, i * 1000) : agentTurn(`a${i}`, `Odpowiedź numer ${i}`, i * 1000));
    }
    const props = makeProps("chat-long", turns);
    await act(async () => {
      root.render(
        <div className="app-shell">
          <aside className="sidebar">Pasek boczny aplikacji</aside>
          <div className="dc-talk">
            <DcView template={template} logic={Component} props={props} tr={props.tr} />
          </div>
        </div>,
      );
    });

    // Before Select All, older turns above the 30-turn window are not mounted yet.
    expect(host.querySelector(".older-turns-btn")).not.toBeNull();
    expect(host.textContent).not.toContain("Pytanie numer 1\n");

    const history = host.querySelector<HTMLElement>(".history")!;
    act(() => history.focus());
    const ev = fireSelectAllShortcut();
    expect(ev.defaultPrevented).toBe(true);

    // Wait a tick for expanded older turns to finish mounting and selection to update.
    await act(async () => void (await Promise.resolve()));

    const turnsEl = host.querySelector<HTMLElement>(".turns")!;
    expect(turnsEl.dataset.allSelected).toBe("true");
    expect(host.querySelector(".older-turns-btn")).toBeNull();
    expect(turnsEl.textContent).toContain("Pytanie numer 1");

    const sel = window.getSelection()!;
    expect(sel.rangeCount).toBe(1);
    expect(turnsEl.contains(sel.getRangeAt(0).commonAncestorContainer)).toBe(true);
    expect(sel.toString()).not.toContain("Pasek boczny aplikacji");

    // Cmd+C copies ALL 40 messages in chronological order without button labels or chrome.
    const copied = fireCopy(history);
    expect(copied.prevented).toBe(true);
    expect(copied.text).toContain("Ty:\nPytanie numer 1");
    expect(copied.text).toContain("Claude:\nOdpowiedź numer 40");
    expect(copied.text).not.toContain("Pasek boczny");
    expect(copied.text).not.toContain("Kopiuj");
    expect(copied.text).not.toContain("Pokaż wcześniejsze wiadomości");
  });

  it("copies also the part that is still on the disk, without drawing it, and leaves a later copy alone", async () => {
    const all = Array.from({ length: 220 }, (_, i) => i % 2 ? agentTurn(`a${i}`, `Odpowiedź ${i}`, i) : userTurn(`u${i}`, `Pytanie ${i}`, i));
    const loaded = makeProps("c-disk", all.slice(180), { hasMoreHistory: true });
    let finish = (_: { turns: Turn[]; whole: boolean }) => {};
    loaded.loadWholeHistory = () => new Promise((resolve) => { finish = resolve; });
    const draw = (p: ChatPaneProps) => act(async () => root.render(<div className="dc-talk"><DcView template={template} logic={Component} props={p} tr={p.tr} /></div>));
    await draw(loaded);
    const history = host.querySelector<HTMLElement>(".history")!;
    const copyAll = () => { act(() => history.focus()); fireSelectAllShortcut(); return fireCopy(history).text!; };

    // At once what is loaded, then the whole of it.
    expect(copyAll()).toMatch(/^Ty:\nPytanie 180\n/);
    await draw({ ...loaded, thread: { ...loaded.thread, chat: { ...loaded.thread.chat, turns: all } } });
    expect(host.querySelector(".turns")!.textContent).not.toContain("Pytanie 178");
    await act(async () => finish({ turns: all, whole: true }));
    const text = vi.mocked(loaded.actions.copy!).mock.calls[0][0];
    expect(text.match(/^(Ty|Claude):$/gm)).toHaveLength(220);
    expect(text.startsWith("Ty:\nPytanie 0\n")).toBe(true);
    expect(loaded.toast).toHaveBeenLastCalledWith("Skopiowano całą rozmowę. Wiadomości: 220.");

    // The disk is away: the owner learns how much there is.
    await draw(loaded);
    copyAll();
    await act(async () => finish({ turns: all.slice(180), whole: false }));
    expect(loaded.actions.copy).toHaveBeenCalledOnce();
    expect(loaded.toast).toHaveBeenLastCalledWith("Skopiowano tylko część rozmowy. Wiadomości: 40. Wcześniejszych nie udało się wczytać.");

    // Something else copied meanwhile stays in the clipboard.
    copyAll();
    act(() => window.getSelection()!.removeAllRanges());
    fireCopy(document.body);
    await act(async () => finish({ turns: all, whole: true }));
    expect(loaded.actions.copy).toHaveBeenCalledOnce();
  });

  it("handles empty composer immediately and two-step selection when composer has text", async () => {
    const props = makeProps("seschat:p-1", [
      userTurn("u1", "Hej", 1000),
      agentTurn("a1", "Cześć!", 2000),
    ]);
    await act(async () => {
      root.render(
        <div className="dc-talk">
          <DcView template={template} logic={Component} props={props} tr={props.tr} />
        </div>,
      );
    });

    const field = host.querySelector<HTMLTextAreaElement>(".composer textarea")!;
    const turnsEl = host.querySelector<HTMLElement>(".turns")!;

    // Empty composer: Cmd+A selects the entire conversation at once.
    act(() => field.focus());
    fireSelectAllShortcut();
    expect(turnsEl.dataset.allSelected).toBe("true");
    expect(fireCopy().text).toBe("Ty:\nHej\n\nClaude:\nCześć!");

    // Click back into composer and type a draft: 1st Cmd+A selects draft, 2nd Cmd+A selects conversation.
    act(() => {
      field.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true }));
      field.focus();
      field.value = "Szkic wiadomości";
      field.setSelectionRange(16, 16);
    });
    expect(turnsEl.dataset.allSelected).toBeUndefined();

    // First press: selects draft inside textarea only.
    fireSelectAllShortcut();
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe("Szkic wiadomości".length);
    expect(turnsEl.dataset.allSelected).toBeUndefined();

    // Second press: draft is already fully selected -> selects entire conversation.
    fireSelectAllShortcut();
    expect(turnsEl.dataset.allSelected).toBe("true");
    expect(fireCopy().text).toBe("Ty:\nHej\n\nClaude:\nCześć!");
  });

  it("supports Ctrl+A outside text fields on macOS, preserves Ctrl+A line-start in composer on macOS, and uses Ctrl+A everywhere on Windows/Linux", async () => {
    const props = makeProps("bot:helper", [
      userTurn("u1", "Raport", 1000),
      agentTurn("a1", "Gotowy raport", 2000),
    ], { botName: "Analityk" });
    await act(async () => {
      root.render(
        <div className="dc-talk">
          <DcView template={template} logic={Component} props={props} tr={props.tr} />
        </div>,
      );
    });

    const field = host.querySelector<HTMLTextAreaElement>(".composer textarea")!;
    const history = host.querySelector<HTMLElement>(".history")!;
    const turnsEl = host.querySelector<HTMLElement>(".turns")!;

    // macOS: Ctrl+A inside textarea MUST NOT be intercepted (keeps system beginning-of-line).
    mockPlatform.mac = true;
    act(() => {
      field.focus();
      field.value = "linia tekstu";
      field.setSelectionRange(5, 5);
    });
    const macCtrlInField = fireKey(field, { ctrlKey: true, metaKey: false });
    expect(macCtrlInField.defaultPrevented).toBe(false);
    expect(turnsEl.dataset.allSelected).toBeUndefined();

    // macOS: Ctrl+A in conversation history (not a text field) DOES select the whole bot conversation.
    act(() => history.focus());
    const macCtrlInHistory = fireKey(history, { ctrlKey: true, metaKey: false });
    expect(macCtrlInHistory.defaultPrevented).toBe(true);
    expect(turnsEl.dataset.allSelected).toBe("true");
    expect(fireCopy(history).text).toBe("Ty:\nRaport\n\nAnalityk:\nGotowy raport");

    // Reset selection, switch to Windows/Linux: Ctrl+A works in composer (1st draft, 2nd conversation).
    mockPlatform.mac = false;
    act(() => {
      field.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true }));
      field.focus();
      field.setSelectionRange(5, 5);
    });
    const winFirst = fireKey(field, { ctrlKey: true, metaKey: false });
    expect(winFirst.defaultPrevented).toBe(true);
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe("linia tekstu".length);
    expect(turnsEl.dataset.allSelected).toBeUndefined();

    const winSecond = fireKey(field, { ctrlKey: true, metaKey: false });
    expect(winSecond.defaultPrevented).toBe(true);
    expect(turnsEl.dataset.allSelected).toBe("true");
  });

  it("selects only the focused chat tile when two tiles are side by side, and leaves terminals, file editors, and dialogs alone", async () => {
    const propsA = makeProps("seschat:tile-a", [
      userTurn("ua1", "Wiadomość z kafelka A", 1000),
      agentTurn("aa1", "Odpowiedź A", 2000),
    ]);
    const propsB = makeProps("seschat:tile-b", [
      userTurn("ub1", "Wiadomość z kafelka B", 1000),
      agentTurn("ab1", "Odpowiedź B", 2000),
    ]);
    await act(async () => {
      root.render(
        <div>
          <div className="dc-talk tile-a"><DcView template={template} logic={Component} props={propsA} tr={propsA.tr} /></div>
          <div className="dc-talk tile-b"><DcView template={template} logic={Component} props={propsB} tr={propsB.tr} /></div>
          <div className="xterm"><textarea className="xterm-helper-textarea" /></div>
          <textarea className="file-editor" defaultValue="const file = 1;" />
          <div role="dialog"><input className="dialog-input" defaultValue="Nazwa projektu" /></div>
        </div>,
      );
    });

    const turnsA = host.querySelector<HTMLElement>(".tile-a .turns")!;
    const turnsB = host.querySelector<HTMLElement>(".tile-b .turns")!;
    const historyB = host.querySelector<HTMLElement>(".tile-b .history")!;

    // Focus tile B -> Select All selects ONLY tile B.
    act(() => historyB.focus());
    fireSelectAllShortcut();
    expect(turnsB.dataset.allSelected).toBe("true");
    expect(turnsA.dataset.allSelected).toBeUndefined();
    const copiedB = fireCopy(historyB);
    expect(copiedB.text).toBe("Ty:\nWiadomość z kafelka B\n\nClaude:\nOdpowiedź B");
    expect(copiedB.text).not.toContain("kafelka A");

    // Focus terminal -> chat does NOT claim Cmd+A or Ctrl+A.
    const termInput = host.querySelector<HTMLTextAreaElement>(".xterm-helper-textarea")!;
    act(() => {
      termInput.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true }));
      termInput.focus();
    });
    expect(fireSelectAllShortcut().defaultPrevented).toBe(false);
    expect(fireKey(termInput, { ctrlKey: true, metaKey: false }).defaultPrevented).toBe(false);
    expect(turnsA.dataset.allSelected).toBeUndefined();
    expect(turnsB.dataset.allSelected).toBeUndefined();

    // Focus file editor -> chat does NOT claim it, defaultSelectAll selects editor text.
    const editor = host.querySelector<HTMLTextAreaElement>(".file-editor")!;
    act(() => {
      editor.focus();
      editor.setSelectionRange(0, 0);
    });
    expect(fireSelectAllShortcut().defaultPrevented).toBe(false);
    act(() => defaultSelectAll(editor));
    expect(editor.selectionStart).toBe(0);
    expect(editor.selectionEnd).toBe("const file = 1;".length);

    // Focus dialog input -> chat does NOT claim it, defaultSelectAll selects dialog input text.
    const dlgInput = host.querySelector<HTMLInputElement>(".dialog-input")!;
    act(() => {
      dlgInput.focus();
      dlgInput.setSelectionRange(0, 0);
    });
    expect(fireSelectAllShortcut().defaultPrevented).toBe(false);
    act(() => defaultSelectAll(dlgInput));
    expect(dlgInput.selectionStart).toBe(0);
    expect(dlgInput.selectionEnd).toBe("Nazwa projektu".length);
  });

  it("takes one press for one step: the draft, then the conversation, and only the field behind the lock", async () => {
    const props = makeProps("seschat:p-2", [userTurn("u1", "Hej", 1000), agentTurn("a1", "Cześć!", 2000)]);
    await act(async () => {
      root.render(<div className="dc-talk"><DcView template={template} logic={Component} props={props} tr={props.tr} /></div>);
    });
    const field = host.querySelector<HTMLTextAreaElement>(".composer textarea")!;
    const turnsEl = host.querySelector<HTMLElement>(".turns")!;
    const draft = () => act(() => {
      field.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true }));
      field.focus();
      field.value = "Szkic";
      field.setSelectionRange(5, 5);
    });
    const selected = () => [field.selectionStart, field.selectionEnd, turnsEl.dataset.allSelected];

    draft();
    act(() => selectAllPressed(false));
    expect(selected()).toEqual([0, 5, undefined]);
    act(() => selectAllPressed(false));
    expect(turnsEl.dataset.allSelected).toBe("true");

    draft();
    act(() => selectAllPressed(true));
    act(() => selectAllPressed(true));
    expect(selected()).toEqual([0, 5, undefined]);

    // Windows and Linux repeat a key that is held down.
    mockPlatform.mac = false;
    draft();
    fireKey(field, { ctrlKey: true });
    expect(fireKey(field, { ctrlKey: true, repeat: true }).defaultPrevented).toBe(true);
    expect(selected()).toEqual([0, 5, undefined]);
    fireKey(field, { ctrlKey: true });
    expect(turnsEl.dataset.allSelected).toBe("true");
  });

  it("leaves a frame inside the conversation to macOS", async () => {
    const props = makeProps("chat-frame", [userTurn("u1", "Hej", 1000), agentTurn("a1", "Cześć!", 2000)]);
    await act(async () => {
      root.render(<div className="dc-talk"><DcView template={template} logic={Component} props={props} tr={props.tr} /></div>);
    });
    const turnsEl = host.querySelector<HTMLElement>(".turns")!;
    const frame = turnsEl.appendChild(document.createElement("iframe"));
    const active = vi.spyOn(document, "activeElement", "get").mockReturnValue(frame);
    invoke.mockClear();
    act(() => selectAllPressed(false));
    active.mockRestore();
    frame.remove();
    expect(turnsEl.dataset.allSelected).toBeUndefined();
    expect(invoke.mock.calls).toEqual([["native_select_all"]]);
  });

  it("does not hijack normal copy when the user makes a partial manual selection", async () => {
    const props = makeProps("chat-partial", [
      userTurn("u1", "Pierwsza wiadomość", 1000),
      agentTurn("a1", "Druga wiadomość", 2000),
    ]);
    await act(async () => {
      root.render(
        <div className="dc-talk">
          <DcView template={template} logic={Component} props={props} tr={props.tr} />
        </div>,
      );
    });

    const bubble = host.querySelector<HTMLElement>(".bubble.say")!;
    act(() => {
      bubble.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true }));
      const sel = window.getSelection()!;
      const range = document.createRange();
      range.selectNodeContents(bubble);
      sel.removeAllRanges();
      sel.addRange(range);
    });

    const copied = fireCopy(bubble);
    expect(copied.prevented).toBe(false);
    expect(copied.text).toBeNull();
  });
});
