// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HistorySession, SessionInfo } from "@desk2/protocol";
import type { Block, ToolBlock } from "@/lib/chatModel";
import { ChatStore, type ChatBackend } from "@/lib/chatStore";
import { closedRecords, type ClosedRecord } from "@/lib/closedProjects";
import { forgetTileChat, KeptChats } from "@/lib/keptChats";
import { SCREEN_ROUTE } from "@/lib/nav";
import { tileChatId } from "@/lib/tileChat";
import { setPrefs } from "@/state/prefs";
import { AnswerParts } from "./AnswerParts";
import { RichMarkdown } from "./RichMarkdown";
import { SessionLinksProvider } from "./SessionLinksProvider";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const fake = vi.hoisted(() => ({
  navigate: vi.fn(),
  toast: vi.fn(),
  api: { listSessions: vi.fn(), sessionHistoryListing: vi.fn(), chatDir: vi.fn(), conversationTile: vi.fn(), sessionTranscript: vi.fn() },
  chats: {} as { store: ChatStore; kept: KeptChats },
  desk: {} as Record<string, any>,
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => fake.navigate }));
vi.mock("@/lib/api", () => ({ api: fake.api }));
vi.mock("@/state/chats", () => ({ useChats: () => fake.chats, useChatsCore: () => fake.chats }));
vi.mock("@/state/deskContext", () => ({ useDesk: () => fake.desk }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => fake.toast }));

const OPEN = "desk2-claude3-6281feec";
const HIDDEN = "desk2-codex1-11111111";
const SLEPT = "desk2-claude4-22222222";
const CLOSED = "desk2-claude5-33333333";
const UNKNOWN = "desk2-claude9-99999999";
const AT = 1_000;

const noop = async () => {};
const backend: ChatBackend = { start: noop, send: noop, interrupt: noop, answer: noop, close: noop };
const session = (slug: string, more: Partial<SessionInfo> = {}): SessionInfo => ({ slug, path: "/p/desk2", agent: "claude", instance: 3, born: 100, ...more });
const past = (id: string): HistorySession => ({ id, agent: "claude", account: "claude-default", path: "/p/desk2", title: "Z historii", last: null, model: null, branch: null, messages: 2, modifiedMs: 1, tile: null });
const keep = (slug: string, sessionId: string, title: string, createdAt = 100) =>
  localStorage.setItem(`desk2.loose.${tileChatId(slug)}`, JSON.stringify({ meta: { title, createdAt, tile: slug }, sessionId, usage: null, turns: [] }));

let host: HTMLDivElement;
let root: Root;
let outer: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  for (const record of closedRecords.list()) closedRecords.drop(record.id);
  setPrefs({ lang: "pl" });
  const store = new ChatStore(backend);
  fake.chats = { store, kept: new KeptChats(store, localStorage) };
  fake.desk = {
    sessions: [session(OPEN)],
    hiddenSessions: [session(HIDDEN, { agent: "codex", instance: 0, title: "Przegląd" })],
    layout: { titles: { [OPEN]: "Instalacja Desk Dev" }, slept: [{ slug: SLEPT, path: "/p/desk2", agent: "claude", instance: 3 }] },
    agents: [],
    setActiveSlug: vi.fn(), restoreSessionTiles: vi.fn(noop), openProjectSession: vi.fn(async () => "desk2-claude6-44444444"),
  };
  fake.api.listSessions.mockResolvedValue([session(OPEN), session(HIDDEN)]);
  fake.api.sessionHistoryListing.mockResolvedValue({ sessions: [past("c-closed")], botSessions: [] });
  fake.api.chatDir.mockResolvedValue("/tmp/desk-chat");
  fake.api.conversationTile.mockResolvedValue(null);
  fake.api.sessionTranscript.mockResolvedValue([]);
  outer = vi.fn();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const wait = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });
async function show(node: ReactNode, own?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      {/* A chat tile takes the focus back on a click. */}
      <div onClick={() => outer()}><SessionLinksProvider own={own}>{node}</SessionLinksProvider></div>
    </QueryClientProvider>,
  ));
  await wait();
}
const say = (text: string, own?: string) => show(<RichMarkdown text={text} />, own);
const links = () => [...host.querySelectorAll<HTMLButtonElement>(".chat-session-link")];
const link = (slug: string) => links().find((el) => el.textContent === slug)!;
const click = async (el: Element) => { await act(async () => el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))); await wait(); };

describe("a session named in an answer", () => {
  it("is a button with the title of the session, in plain text and in code", async () => {
    await say(`Zleciłem (${OPEN}) i \`${HIDDEN}\`, a ${UNKNOWN} nie znam.`);
    expect(links().map((el) => [el.textContent, el.title, el.type])).toEqual([
      [OPEN, "Instalacja Desk Dev", "button"],
      [HIDDEN, "Przegląd", "button"],
    ]);
    expect(host.querySelector("code")?.contains(link(HIDDEN))).toBe(true);
    expect(host.textContent).toContain(`a ${UNKNOWN} nie znam.`);
  });

  it("stays text in a block of code and in a link", async () => {
    await say(`\`\`\`sh\ndesk open ${OPEN}\n\`\`\`\n\n    ${OPEN}\n\n[${OPEN}](https://example.com)\n\nstate/${OPEN}.json`);
    expect(links()).toEqual([]);
  });

  it("is not a link in the chat of that very session", async () => {
    await say(`Tu ${OPEN}, obok ${HIDDEN}.`, OPEN);
    expect(links().map((el) => el.textContent)).toEqual([HIDDEN]);
  });

  it("stays text outside the chat", async () => {
    await act(async () => root.render(<RichMarkdown text={`sesja \`${OPEN}\``} />));
    expect(links()).toEqual([]);
    expect(host.textContent).toContain(OPEN);
  });

  it("opens the session like the tree does, and the tile around does not take the click", async () => {
    await say(`${OPEN} ${HIDDEN}`);
    await click(link(OPEN));
    expect(fake.desk.setActiveSlug).toHaveBeenCalledWith(OPEN);
    expect(fake.navigate).toHaveBeenCalledWith({ to: SCREEN_ROUTE.sesje });
    await click(link(HIDDEN));
    expect(fake.desk.restoreSessionTiles).toHaveBeenCalledWith([HIDDEN]);
    expect(outer).not.toHaveBeenCalled();
  });

  it("ignores mouseup click after drag-selecting text, while plain click and keyboard still open", async () => {
    await say(OPEN);
    const btn = link(OPEN);
    const fakeSel = { isCollapsed: false, toString: () => OPEN.slice(0, 5) } as Selection;
    const spy = vi.spyOn(window, "getSelection").mockReturnValue(fakeSel);
    try {
      // Mouse drag release (detail === 1) with selected text must not switch session.
      await act(async () => btn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })));
      await wait();
      expect(fake.desk.setActiveSlug).not.toHaveBeenCalled();

      // Keyboard activation (Enter/Space fires click with detail === 0) still opens.
      await act(async () => btn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 })));
      await wait();
      expect(fake.desk.setActiveSlug).toHaveBeenCalledWith(OPEN);

      // Plain mouse click with collapsed selection opens as usual.
      fake.desk.setActiveSlug.mockClear();
      spy.mockReturnValue({ isCollapsed: true, toString: () => "" } as Selection);
      await act(async () => btn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })));
      await wait();
      expect(fake.desk.setActiveSlug).toHaveBeenCalledWith(OPEN);
    } finally {
      spy.mockRestore();
    }
  });

  it("opens a sleeping session without waking it, and keeps it selected via stillActive", async () => {
    const { stillActive } = await import("@/lib/cloud");
    await say(SLEPT);
    await click(link(SLEPT));
    expect(fake.desk.setActiveSlug).toHaveBeenCalledWith(SLEPT);
    expect(fake.desk.openProjectSession).not.toHaveBeenCalled();
    expect(fake.toast).not.toHaveBeenCalled();
    expect(stillActive(SLEPT, fake.desk.sessions, fake.desk.layout.slept)).toBe(SLEPT);
  });

  it("leaves a sleeping session of a hidden project as plain text instead of a dead link", async () => {
    keep(SLEPT, "c-closed", "Uśpiona z ukrytego");
    fake.desk.layout = {
      titles: {},
      hiddenProjects: ["/p/desk2"],
      slept: [{ slug: SLEPT, path: "/p/desk2", agent: "claude", instance: 3 }],
    };
    await say(SLEPT);
    expect(links()).toEqual([]);
    expect(host.textContent).toContain(SLEPT);
  });
});

describe("a closed session", () => {
  it("opens its conversation from the history", async () => {
    keep(CLOSED, "c-closed", "Zadanie od sesji głównej: Instalacja");
    await say(`Zrobiła to ${CLOSED}.`);
    expect(link(CLOSED).title).toBe("Instalacja · zamknięta, otworzy się z historii");
    await click(link(CLOSED));
    expect(fake.desk.openProjectSession).toHaveBeenCalledWith("/p/desk2", "claude", { view: "chat", account: "claude-default" });
  });

  it("is known too when the person closed it", async () => {
    closedRecords.put({
      id: "r1", at: 900, kind: "session", name: "x", path: "/p/desk2", layout: {},
      sessions: [{ info: session(CLOSED, { sessionId: "c-closed" }), title: "Po mojemu", manager: false, view: "term", children: [], chat: null, queue: [] }],
    } satisfies ClosedRecord);
    await say(CLOSED);
    expect(link(CLOSED).title).toBe("Po mojemu · zamknięta, otworzy się z historii");
  });

  it("says in English what a click does", async () => {
    setPrefs({ lang: "en" });
    keep(CLOSED, "c-closed", "Install");
    await say(CLOSED);
    expect(link(CLOSED).title).toBe("Install · closed, opens from the history");
  });

  it("stays text when the history does not have its conversation", async () => {
    keep(CLOSED, "c-gone", "Instalacja");
    await say(CLOSED);
    expect(links()).toEqual([]);
    expect(host.textContent).toContain(CLOSED);
  });

  it("is not replaced by a later session that got its slug", async () => {
    fake.desk.sessions = [session(OPEN, { born: AT + 1 })];
    await show(<AnswerParts chatId="c" turnId="a1" at={AT} blocks={[{ kind: "text", text: OPEN }]} view="normal" root="/p" running={false} />);
    expect(links()).toEqual([]);
  });

  it("keeps an older mention pointing to history when a newer session with the same slug sleeps", async () => {
    keep(CLOSED, "c-closed", "Stara", 100);
    forgetTileChat(CLOSED);
    fake.desk.layout = {
      titles: {},
      slept: [{ slug: CLOSED, path: "/p/desk2", agent: "claude", instance: 3, born: AT + 1 }],
    };
    await show(<AnswerParts chatId="c" turnId="a1" at={AT} blocks={[{ kind: "text", text: CLOSED }]} view="normal" root="/p" running={false} />);
    expect(link(CLOSED).title).toBe("Stara · zamknięta, otworzy się z historii");
    // A newer answer written after the slept session was born links to the sleeping session.
    await show(<AnswerParts chatId="c" turnId="a2" at={AT + 50} blocks={[{ kind: "text", text: CLOSED }]} view="normal" root="/p" running={false} />);
    expect(link(CLOSED).title).not.toContain("zamknięta");
  });

  it("does not blindly link a dated mention to a legacy slept session without born", async () => {
    fake.desk.layout = {
      titles: { [SLEPT]: "Ze starego układu" },
      slept: [{ slug: SLEPT, path: "/p/desk2", agent: "claude", instance: 3 }],
    };
    await show(<AnswerParts chatId="c" turnId="a1" at={AT} blocks={[{ kind: "text", text: SLEPT }]} view="normal" root="/p" running={false} />);
    expect(links()).toEqual([]);
  });

  it("is still found after a later session took its slug and its chat", async () => {
    keep(CLOSED, "c-closed", "Instalacja");
    forgetTileChat(CLOSED);
    keep(CLOSED, "c-new", "Nowe zadanie", AT + 1);
    fake.desk.sessions = [session(CLOSED, { born: AT + 1 })];
    await show(<AnswerParts chatId="c" turnId="a1" at={AT} blocks={[{ kind: "text", text: CLOSED }]} view="normal" root="/p" running={false} />);
    expect(link(CLOSED).title).toBe("Instalacja · zamknięta, otworzy się z historii");
  });

  it("asks for the history only when a closed session is named", async () => {
    await say(`${OPEN} ${UNKNOWN}`);
    expect(fake.api.sessionHistoryListing).not.toHaveBeenCalled();
  });

  it("is not looked for when the session still runs but is off the list", async () => {
    keep(CLOSED, "c-closed", "Instalacja");
    const client = new QueryClient();
    client.setQueryData(["sessions"], [session(CLOSED)]);
    await act(async () => root.render(<QueryClientProvider client={client}><SessionLinksProvider><RichMarkdown text={CLOSED} /></SessionLinksProvider></QueryClientProvider>));
    await wait();
    expect(links()).toEqual([]);
  });
});

describe("a tool row about sessions", () => {
  const tool = (name: string, input: string, output = ""): ToolBlock => ({ kind: "tool", id: name + input, name: `mcp__desk__${name}`, input, status: "ok", output });
  const opened = tool("open_session", '{"task":"zainstaluj"}', `{"slug":"${OPEN}","withoutAsking":true}`);
  const rows = (blocks: Block[], view: "normal" | "full" = "normal") =>
    show(<AnswerParts chatId="c" turnId="a1" at={AT} blocks={blocks} view={view} root="/p" running={false} />);

  it("links the name in the closed row, which still opens and closes", async () => {
    await rows([opened]);
    const over = () => host.querySelector<HTMLButtonElement>(".cx-over")!;
    expect(host.querySelector(".kw-trail-head")?.textContent).toBe(`Otworzył podsesję bez pytania: ${OPEN}`);
    expect(over().getAttribute("aria-label")).toBe(`Otworzył podsesję bez pytania: ${OPEN}`);
    // A button inside a button could not be clicked or reached with the keyboard.
    expect(links()[0].parentElement?.closest("button")).toBeNull();
    await click(links()[0]);
    expect(fake.desk.setActiveSlug).toHaveBeenCalledWith(OPEN);
    expect(over().getAttribute("aria-expanded")).toBe("false");
    await click(over());
    expect(over().getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector(".kw-steps .chat-session-link")?.textContent).toBe(OPEN);
  });

  it("links the name in every step of the full view", async () => {
    await rows([opened, tool("send_task", `{"slug":"${HIDDEN}","task":"x"}`), tool("close_session", `{"slug":"${UNKNOWN}"}`)], "full");
    expect(links().map((el) => el.textContent)).toEqual([OPEN, HIDDEN]);
    expect(links().every((el) => !el.parentElement?.closest("button"))).toBe(true);
  });

  it("leaves a row about something else as it was", async () => {
    await rows([{ kind: "tool", id: "s", name: "Grep", input: `{"pattern":"${OPEN}"}`, status: "ok" }]);
    expect(links()).toEqual([]);
    expect(host.querySelector(".cx-over")).toBeNull();
  });

  it("links the other session of a message", async () => {
    await rows([{ kind: "peer", from: OPEN, address: "x", text: "Gotowe." }]);
    expect(links().map((el) => el.textContent)).toEqual([OPEN]);
    expect(links()[0].parentElement?.closest("button")).toBeNull();
  });
});
