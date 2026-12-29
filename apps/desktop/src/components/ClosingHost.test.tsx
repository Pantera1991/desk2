// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Layout, SessionInfo } from "@desk2/protocol";
import { api } from "@/lib/api";
import { ChatStore, type ChatBackend } from "@/lib/chatStore";
import { ChildReports, isReport, SETTLE_MS } from "@/lib/childReports";
import { askClose, clearClose, restoreClosed, type CloseRequest } from "@/lib/closing";
import { isQuietFocus } from "@/lib/quietFocus";
import { ClosedRecords, closedRecords } from "@/lib/closedProjects";
import { setHistoryBackendForTest, type ChatHistoryBackend, type StoredConversation } from "@/lib/chatHistory";
import { forgetTileChat, KeptChats } from "@/lib/keptChats";
import { MessageQueue } from "@/lib/messageQueue";
import { tileChatId } from "@/lib/tileChat";
import { whileMoving } from "@/lib/wakeSlept";
import { setPrefs } from "@/state/prefs";

const fake = vi.hoisted(() => ({ desk: {} as Record<string, any>, chats: {} as Record<string, any>, toast: vi.fn() }));
vi.mock("@/state/deskContext", () => ({ useDesk: () => fake.desk }));
vi.mock("@/state/chats", () => ({ useQuietChats: () => fake.chats }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => fake.toast }));

import { ClosingHost } from "./ClosingHost";

const LEAD = "11111111-1111-4111-8111-111111111111";
const session = (slug: string, more: Partial<SessionInfo> = {}): SessionInfo => ({ slug, path: "/p/crm", agent: "claude", instance: 0, ...more });
const backend = () => ({
  start: vi.fn(async () => {}), send: vi.fn(async () => {}), interrupt: vi.fn(async () => {}), answer: vi.fn(async () => {}), close: vi.fn(async (_id: string) => {}),
}) satisfies ChatBackend;

let root: Root;
let host: HTMLDivElement;
let before: HTMLButtonElement;
let agents: ReturnType<typeof backend>;
let live: SessionInfo[];
let onRestored: ReturnType<typeof vi.fn>;
let stops: (() => void)[] = [];

/** A window of Desk: new stores over the same storage are a restart. */
const startDesk = () => {
  stops.forEach((stop) => stop());
  agents = backend();
  const store = new ChatStore(agents);
  const kept = new KeptChats(store, localStorage);
  const queue = new MessageQueue(store, agents, localStorage);
  stops = [kept.connect(), queue.connect()];
  fake.chats = { store, kept, queue };
};
const draw = () => act(async () => root.render(<QueryClientProvider client={new QueryClient()}><ClosingHost locked={false} onRestored={onRestored} /></QueryClientProvider>));
const settle = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
const ask = async (req: CloseRequest) => { await act(async () => askClose(req)); await settle(); };
const dialog = () => host.querySelector<HTMLElement>("[role='alertdialog']");
const button = (name: string) => [...dialog()!.querySelectorAll("button")].find((b) => b.textContent === name)!;
const click = async (name: string) => { await act(async () => button(name).click()); await settle(); };
const key = (init: KeyboardEventInit) => act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })));
const chat = (slug: string, more = {}, busy = false) => {
  const { store } = fake.chats;
  store.create({ id: tileChatId(slug), tile: slug, cwd: "/p/crm", projectPath: "/p/crm", projectName: "crm", mirror: false, title: `Temat ${slug}`, sessionId: slug === "lead" ? LEAD : null, turns: [{ id: `u-${slug}`, role: "user", text: "Zrób to", attachments: [], at: 1 }], ...more });
  if (busy) return store.send(tileChatId(slug), "Pracuj");
};
/** The store takes events once per frame. */
const emit = (slug: string, e: Record<string, unknown>) => {
  fake.chats.store.handleEvent({ chatId: tileChatId(slug), ...e });
  fake.chats.store.flush();
};
const PROJECT = { kind: "project", path: "/p/crm", name: "crm" } as const;

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setPrefs({ lang: "pl" });
  localStorage.clear();
  for (const r of closedRecords.list()) closedRecords.drop(r.id);
  fake.toast.mockClear();
  onRestored = vi.fn();
  live = [session("lead", { sessionId: "22222222-2222-4222-8222-222222222222", account: "claude-work" }), session("kid", { instance: 1, parent: "lead", depth: 1, path: "/p/crm-wt" }), session("idle", { instance: 2 }), session("shop", { path: "/p/shop" })];
  startDesk();
  vi.spyOn(api, "listSessions").mockImplementation(async () => [...live]);
  vi.spyOn(api, "reopenSession").mockImplementation(async (s, depth) => {
    live.push({ ...(s as SessionInfo), depth, parent: undefined });
    return s.slug;
  });
  vi.spyOn(api, "placeSession").mockImplementation(async (slug, parent, depth) => {
    live = live.map((s) => (s.slug === slug ? { ...s, parent: parent?.slug, depth } : s));
  });
  vi.spyOn(api, "conversationTile").mockResolvedValue(null);
  const layout = { titles: { idle: "Porządki" }, colors: {}, runs: {}, lanes: [["/p/crm"]], autostart: [], extraFolders: [], sessionOrder: ["lead", "kid", "idle"], slept: [] } as unknown as Layout;
  fake.desk = {
    layout,
    projects: [{ path: "/p/crm", name: "crm", worktreeOf: null }, { path: "/p/crm-wt", name: "crm-wt", worktreeOf: "/p/crm" }, { path: "/p/shop", name: "shop", worktreeOf: null }],
    get sessions() { return live; }, hiddenSessions: [], states: [], activeSlug: "kid",
    killSession: vi.fn(async (slug: string) => { live = live.filter((s) => s.slug !== slug); if (!fake.desk.layout.slept.some((s: SessionInfo) => s.slug === slug)) forgetTileChat(slug); }),
    setActiveSlug: vi.fn((slug: string | null) => { fake.desk.activeSlug = slug; }),
    hideSessions: vi.fn(async () => {}),
    restoreSessionTiles: vi.fn(async () => {}),
    updateLayout: vi.fn(async (patch: any) => { fake.desk.layout = { ...fake.desk.layout, ...(typeof patch === "function" ? patch(fake.desk.layout) : patch) }; }),
  };
  before = document.createElement("button");
  host = document.createElement("div");
  document.body.append(before, host);
  root = createRoot(host);
  await draw();
});
afterEach(async () => {
  await act(async () => clearClose());
  await act(async () => root.unmount());
  stops.forEach((stop) => stop());
  stops = [];
  host.remove();
  before.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the question before closing", () => {
  it("closes only the missing worktree and keeps its conversation", async () => {
    await act(async () => { await chat("kid"); });
    await ask({ kind: "project", worktree: true, path: "/p/crm-wt", name: "topic" });
    expect(button("Zakończ i usuń z listy")).toBeUndefined();
    await click("Zakończ sesje");
    expect(fake.desk.killSession.mock.calls).toEqual([["kid"]]);
    expect(closedRecords.list()[0].sessions[0].chat).toContain("Temat kid");
  });

  it("tells how many sessions there are, which work, whose Manager is among them and what waits unsent", async () => {
    await act(async () => { chat("lead", { managerMode: true }); await chat("kid", {}, true); });
    fake.chats.queue.add(tileChatId("kid"), "Jeszcze to", [], "after");
    before.focus();
    await ask(PROJECT);
    const text = dialog()!.textContent;
    expect(text).toContain("Zamknąć projekt crm?");
    expect(text).toContain("Sesje w projekcie: 3.");
    expect(text).toContain("Teraz pracują: Temat kid.");
    expect(text).toContain("Kierownik „Temat lead”. Jego otwarte podsesje: 1.");
    expect(text).toContain("Niewysłane wiadomości w kolejce: 1.");
    expect([...dialog()!.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Anuluj", "Schowaj projekt", "Uśpij", "Zakończ i usuń z listy", "Zakończ sesje"]);
    expect(fake.desk.killSession).not.toHaveBeenCalled();
  });

  it("starts at „Zakończ”, so that Enter ends, keeps the focus inside, closes with Esc and gives the focus back", async () => {
    before.focus();
    await ask(PROJECT);
    const box = dialog()!;
    expect(box.getAttribute("aria-modal")).toBe("true");
    for (const by of ["aria-labelledby", "aria-describedby"]) expect(document.getElementById(box.getAttribute(by)!)!.textContent).toBeTruthy();
    expect(document.activeElement).toBe(button("Zakończ sesje"));
    await key({ key: "Tab" });
    expect(document.activeElement).toBe(button("Anuluj"));
    await key({ key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(button("Zakończ sesje"));
    await key({ key: "Escape" });
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(before);
    expect(fake.desk.killSession).not.toHaveBeenCalled();
    expect(closedRecords.list()).toEqual([]);
  });

  it("closes a plain idle session at once, and asks about one that works", async () => {
    await act(async () => { await chat("kid", {}, true); });
    await ask({ kind: "session", slug: "idle" });
    expect(dialog()).toBeNull();
    expect(fake.desk.killSession.mock.calls).toEqual([["idle"]]);
    expect(fake.toast).toHaveBeenLastCalledWith("Zakończono sesję Porządki.", "Cofnij", expect.any(Function));
    await ask({ kind: "session", slug: "kid" });
    expect(dialog()!.textContent).toContain("Ta sesja teraz pracuje.");
    expect(document.activeElement).toBe(button("Zakończ sesję"));
  });

  it("starts at „Anuluj” when the project would go off the list", async () => {
    await ask({ ...PROJECT, remove: true });
    expect(document.activeElement).toBe(button("Anuluj"));
  });

  it("asks about the project when its last session is closed", async () => {
    await ask({ kind: "session", slug: "shop" });
    expect(dialog()!.textContent).toContain("Zamknąć projekt shop?");
    expect(dialog()!.textContent).toContain("Usunąć też projekt z listy?");
    await click("Zakończ sesje");
    expect(live.map((s) => s.slug)).not.toContain("shop");
    expect(fake.desk.layout.hiddenProjects ?? []).toEqual([]);
  });

  it("ends the last session and takes the project off the list in one step", async () => {
    await ask({ kind: "session", slug: "shop" });
    await click("Zakończ i usuń z listy");
    expect(dialog()).toBeNull();
    expect(live.map((s) => s.slug)).not.toContain("shop");
    expect(fake.desk.layout.hiddenProjects).toEqual(["/p/shop"]);
  });

  it("asks once more when removing would also take what the question did not name", async () => {
    fake.desk.layout.slept = [{ slug: "old", path: "/p/shop", agent: "claude", instance: 3 }];
    await ask({ kind: "project", path: "/p/shop", name: "shop" });
    await click("Zakończ i usuń z listy");
    expect(fake.desk.killSession).not.toHaveBeenCalled();
    expect(dialog()!.textContent).toContain("Usunąć projekt shop z Deska?");
    expect(dialog()!.textContent).toContain("Uśpione sesje: 1.");
    expect(document.activeElement).toBe(button("Anuluj"));
    await click("Zakończ i usuń");
    expect(fake.desk.layout.hiddenProjects).toEqual(["/p/shop"]);
  });

  it("undoes removal of an empty project and keeps its closed sessions available", async () => {
    const shop = { kind: "project", path: "/p/shop", name: "shop" } as const;
    fake.desk.layout.autostart = [shop.path];
    await ask(shop);
    await click("Zakończ sesje");
    const previous = closedRecords.list()[0];
    expect(previous.sessions.map((s) => s.info.slug)).toEqual(["shop"]);
    fake.desk.killSession.mockClear();

    await ask({ ...shop, remove: true });
    expect(dialog()).toBeNull();
    expect(fake.desk.layout.hiddenProjects).toEqual([shop.path]);
    expect(fake.desk.layout.autostart).toEqual([]);
    expect(fake.desk.killSession).not.toHaveBeenCalled();
    const [, label, undo] = fake.toast.mock.calls.at(-1)!;
    expect(label).toBe("Cofnij");
    await act(async () => undo());
    await settle();
    expect(fake.desk.layout.hiddenProjects).toEqual([]);
    expect(fake.desk.layout.autostart).toEqual([shop.path]);
    expect(closedRecords.list()).toEqual([previous]);
    expect(api.reopenSession).not.toHaveBeenCalled();

    await act(async () => restoreClosed(previous.id));
    await settle();
    expect(live.map((s) => s.slug)).toContain("shop");
  });

  it("hides a project without ending anything, and shows it again", async () => {
    await ask(PROJECT);
    await click("Schowaj projekt");
    expect(fake.desk.hideSessions).toHaveBeenCalledWith(["lead", "kid", "idle"]);
    expect(fake.desk.killSession).not.toHaveBeenCalled();
    fake.desk.hiddenSessions = live.filter((s) => s.slug !== "shop");
    await draw();
    await act(async () => fake.toast.mock.calls.at(-1)![2]());
    await settle();
    expect(fake.desk.restoreSessionTiles).toHaveBeenCalledWith(["kid", "lead", "idle"]);
    // „Cofnij” selects one of them without scrolling the screen to it.
    expect(isQuietFocus("kid")).toBe(true);
    expect(api.reopenSession).not.toHaveBeenCalled();
    expect(closedRecords.list()).toEqual([]);
  });

  it("says it in English", async () => {
    setPrefs({ lang: "en" });
    await ask(PROJECT);
    expect(dialog()!.textContent).toContain("Close project crm?");
    expect(button("Hide project")).toBeTruthy();
  });

  it("does not take a session for closed when it could not be ended", async () => {
    fake.desk.killSession.mockImplementationOnce(async () => { throw new Error("tmux"); });
    await ask(PROJECT);
    await click("Zakończ sesje");
    expect(fake.toast.mock.calls.at(-1)![0]).toContain("Nie udało się zakończyć");
    expect(closedRecords.list()[0].sessions).toHaveLength(2);
  });
});

describe("closing sessions that sleep", () => {
  const item = { slug: "nap", path: "/p/crm", agent: "claude", instance: 7, sessionId: "33333333-3333-4333-8333-333333333333" };
  const slept = () => fake.desk.layout.slept.map((s: SessionInfo) => s.slug);
  const lastToast = () => fake.toast.mock.calls.at(-1)!;
  beforeEach(async () => {
    await act(async () => { chat("nap", { sessionId: "44444444-4444-4444-8444-444444444444" }); });
    await act(async () => { await fake.chats.store.close(tileChatId("nap")); });
    fake.desk.layout = { ...fake.desk.layout, slept: [item], titles: { nap: "Drzemka" }, sessionOrder: ["nap", "lead"], pinned: ["nap"] };
    await draw();
  });

  it("closes one without waking it, and brings it back asleep with its chat and what waited", async () => {
    fake.chats.queue.add(tileChatId("nap"), "Na potem", [], "after");
    const chatBefore = fake.chats.kept.pack("nap");
    expect(chatBefore).toContain("Temat nap");
    await ask({ kind: "session", slug: "nap" });
    await click("Zakończ sesję");
    expect(slept()).toEqual([]);
    expect(fake.desk.killSession).not.toHaveBeenCalled();
    expect(fake.chats.kept.pack("nap")).toBeNull();
    expect(lastToast()[0]).toBe("Zakończono sesję Drzemka.");
    startDesk();
    await draw();
    await act(async () => restoreClosed());
    await settle();
    expect(fake.desk.layout.slept).toEqual([item]);
    expect(fake.desk.layout.pinned).toEqual(["nap"]);
    expect(JSON.parse(fake.chats.kept.pack("nap"))).toEqual(JSON.parse(chatBefore));
    expect(JSON.stringify(fake.chats.queue.waiting(tileChatId("nap"), "44444444-4444-4444-8444-444444444444"))).toContain("Na potem");
    expect(api.reopenSession).not.toHaveBeenCalled();
    expect(closedRecords.list()).toEqual([]);
  });

  it("⌘⇧Q asks, says that it sleeps and offers neither to hide it nor to put it to sleep", async () => {
    await ask({ kind: "session", slug: "nap", ask: true });
    expect(dialog()!.textContent).toContain("Zakończyć sesję Drzemka?");
    expect(dialog()!.textContent).toContain("Ta sesja jest uśpiona.");
    expect([...dialog()!.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Anuluj", "Zakończ sesję"]);
  });

  it("closes a project and a worktree whose sessions all sleep, after saying so", async () => {
    fake.desk.layout = { ...fake.desk.layout, slept: [{ ...item, path: "/p/shop" }, { ...item, slug: "wt", path: "/p/crm-wt" }] };
    live = [];
    await draw();
    await ask({ kind: "project", path: "/p/shop", name: "shop" });
    expect(dialog()!.textContent).toContain("Uśpione sesje: 1.");
    await click("Zakończ sesje");
    expect(slept()).toEqual(["wt"]);
    await draw();
    await ask({ kind: "project", worktree: true, path: "/p/crm-wt", name: "topic" });
    await click("Zakończ sesje");
    expect(slept()).toEqual([]);
  });

  it("closing the only session that is awake leaves the sleeping ones of the project alone", async () => {
    fake.desk.layout = { ...fake.desk.layout, slept: [{ ...item, path: "/p/shop" }] };
    await draw();
    await ask({ kind: "session", slug: "shop", ask: true });
    await click("Zakończ sesję");
    expect(slept()).toEqual(["nap"]);
    expect(live.map((s) => s.slug)).not.toContain("shop");
  });

  it("says why when it cannot close: the list was not saved, it is on its way, or it is gone", async () => {
    fake.desk.updateLayout.mockImplementationOnce(async () => { throw new Error("dysk"); });
    await ask({ kind: "session", slug: "nap", ask: true });
    await click("Zakończ sesję");
    expect(lastToast()[0]).toContain("dysk");
    expect(slept()).toEqual(["nap"]);
    expect(fake.chats.kept.pack("nap")).toContain("Temat nap");
    expect(closedRecords.list()).toEqual([]);
    await whileMoving(["nap"], async () => {
      await ask({ kind: "session", slug: "nap", ask: true });
      await click("Zakończ sesję");
    });
    expect(lastToast()[0]).toContain("właśnie zasypia albo się budzi");
    expect(slept()).toEqual(["nap"]);
    await ask({ kind: "session", slug: "gone" });
    expect(lastToast()[0]).toContain("Nie ma już czego zamknąć");
  });

  it("does not take the place of a new session with its slug when it comes back", async () => {
    await ask({ kind: "session", slug: "nap", ask: true });
    await click("Zakończ sesję");
    live.push(session("nap", { instance: 7 }));
    await draw();
    await act(async () => restoreClosed());
    await settle();
    expect(slept()).toEqual([]);
    expect(lastToast()[0]).toContain("Jej miejsce zajęła nowa sesja.");
    expect(closedRecords.list()[0].slept![0].chat).toContain("Temat nap");
  });
});

describe("putting to sleep", () => {
  const slept = () => fake.desk.layout.slept.map((s: SessionInfo) => s.slug);

  it("⌘Q puts one session to sleep without a question, also one that works, and keeps the conversation of its first answer", async () => {
    const KID = "33333333-3333-4333-8333-333333333333";
    vi.spyOn(api, "tileConversations").mockResolvedValue({ kid: KID });
    await act(async () => { await chat("kid", {}, true); });
    await ask({ kind: "session", slug: "kid", sleep: true });
    expect(dialog()).toBeNull();
    expect(fake.desk.killSession.mock.calls).toEqual([["kid"]]);
    expect(slept()).toEqual(["kid"]);
    expect(fake.toast.mock.calls.at(-1)![0]).toContain("Uśpiono sesję Temat kid.");
    expect(JSON.parse(fake.chats.kept.pack("kid")!)).toMatchObject({ sessionId: KID, meta: { title: "Temat kid" } });
    // It is not closed, so there is nothing to bring back.
    expect(closedRecords.list()).toEqual([]);
  });

  it("puts the last session of a project to sleep without asking about the project", async () => {
    await ask({ kind: "session", slug: "shop", sleep: true });
    expect(dialog()).toBeNull();
    expect(slept()).toEqual(["shop"]);
  });

  it("does nothing with a session that sleeps already", async () => {
    await ask({ kind: "session", slug: "gone", sleep: true });
    expect(fake.desk.killSession).not.toHaveBeenCalled();
    expect(fake.desk.updateLayout).not.toHaveBeenCalled();
  });

  it("the window of ⌘⇧Q offers it for a session", async () => {
    await ask({ kind: "session", slug: "idle", ask: true });
    expect([...dialog()!.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Anuluj", "Schowaj sesję", "Uśpij", "Zakończ sesję"]);
    await click("Uśpij");
    expect(dialog()).toBeNull();
    expect(slept()).toEqual(["idle"]);
  });

  it("the window puts all sessions of a project to sleep, but not when the project leaves the list", async () => {
    await ask({ ...PROJECT, remove: true });
    expect(button("Uśpij")).toBeUndefined();
    await click("Anuluj");
    await ask(PROJECT);
    await click("Uśpij");
    expect(slept()).toEqual(["lead", "kid", "idle"]);
    expect(live.map((s) => s.slug)).toEqual(["shop"]);
    expect(fake.toast.mock.calls.at(-1)![0]).toContain("Uśpiono sesje projektu crm: 3.");
  });

  it("does not take a session for sleeping when it could not be ended", async () => {
    fake.desk.killSession.mockImplementationOnce(async () => { throw new Error("tmux"); });
    await ask({ kind: "session", slug: "idle", sleep: true });
    expect(slept()).toEqual([]);
    expect(fake.toast.mock.calls.at(-1)![0]).toBe("Nie udało się uśpić: Porządki. Error: tmux");
  });

  it("finishes sleeping the Manager before ending its child sessions", async () => {
    await act(async () => { chat("lead", { managerMode: true }); chat("kid"); });
    const order: string[] = [];
    let releaseLead!: () => void;
    const leadDone = new Promise<void>((r) => { releaseLead = r; });
    fake.desk.killSession.mockImplementation(async (slug: string) => {
      order.push(`start:${slug}`);
      if (slug === "lead") await leadDone;
      live = live.filter((s) => s.slug !== slug);
      order.push(`done:${slug}`);
    });
    await ask(PROJECT);
    await act(async () => button("Uśpij").click());
    await settle();
    expect(order).toEqual(["start:lead"]);
    releaseLead();
    await settle();
    expect(order.indexOf("done:lead")).toBeLessThan(order.indexOf("start:kid"));
    expect(order.indexOf("done:lead")).toBeLessThan(order.indexOf("start:idle"));
    expect(slept()).toEqual(["lead", "kid", "idle"]);
  });

  it("kills an orphan chat tile before closing the frontend chat store so backend cleanup succeeds", async () => {
    live = [session("orphan-chat", { orphan: true })];
    await draw();
    await act(async () => { await chat("orphan-chat", {}, true); });
    const events: string[] = [];
    agents.close.mockImplementation(async (id: string) => { events.push(`chat_close:${id}`); });
    fake.desk.killSession.mockImplementation(async (slug: string) => {
      // Mirrors close_tile_session: backend chat must still be present when kill_session runs for an orphan tile.
      if (events.includes(`chat_close:${tileChatId(slug)}`)) throw new Error("no session");
      events.push(`kill:${slug}`);
      live = live.filter((s) => s.slug !== slug);
    });
    await ask({ kind: "session", slug: "orphan-chat", sleep: true });
    expect(events).toEqual(["kill:orphan-chat", `chat_close:${tileChatId("orphan-chat")}`]);
    expect(slept()).toEqual(["orphan-chat"]);
    expect(fake.toast.mock.calls.at(-1)![0]).toContain("Uśpiono sesję");
  });
});

describe("bringing a project back", () => {
  it("opens all of it after a restart: the conversation, crown, model, account, queue and the tree, and the Manager still hears from its sessions", async () => {
    vi.useFakeTimers();
    const model = { agent: "claude" as const, id: "claude-opus-5-6", name: "Opus 5.6", efforts: ["low", "high"], effort: "high" };
    localStorage.setItem("desk.chat-queue", JSON.stringify({ [LEAD]: [{ id: "q1", text: "Potem sprawdź testy", attachments: [], mode: "later" }] }));
    await act(async () => { chat("lead", { managerMode: true, selectedModel: model, effort: 2, account: "claude-work" }); chat("kid"); });
    await ask(PROJECT);
    await click("Zakończ sesje");
    expect(live.map((s) => s.slug)).toEqual(["shop"]);
    // Every agent of a chat ends, not only the terminals.
    expect(fake.chats.store.getSnapshot()).toEqual([]);

    startDesk();
    // What the module read when Desk started is what is on the disk.
    expect(new ClosedRecords(localStorage).list()).toHaveLength(1);
    await draw();
    await act(async () => restoreClosed());
    await settle();

    expect(live.map((s) => s.slug).toSorted()).toEqual(["idle", "kid", "lead", "shop"]);
    expect(live.find((s) => s.slug === "kid")).toMatchObject({ parent: "lead", depth: 1, path: "/p/crm-wt" });
    expect(live.find((s) => s.slug === "lead")).toMatchObject({ account: "claude-work" });
    const { store, queue } = fake.chats as { store: ChatStore; queue: MessageQueue };
    const lead = store.get(tileChatId("lead"))!;
    expect(lead.meta).toMatchObject({ managerMode: true, selectedModel: model, effort: 2, account: "claude-work", title: "Temat lead", tile: "lead" });
    expect(lead.chat).toMatchObject({ sessionId: LEAD, turns: [{ role: "user", text: "Zrób to" }] });
    expect(queue.list(tileChatId("lead")).map((m) => m.text)).toEqual(["Potem sprawdź testy"]);
    expect(fake.desk.layout.sessionOrder).toEqual(["lead", "kid", "idle"]);
    expect(fake.desk.restoreSessionTiles).toHaveBeenCalledWith(["kid", "lead", "idle"]);
    expect(onRestored).toHaveBeenCalled();
    expect(closedRecords.list()).toEqual([]);

    // The child ends its next turn: its Manager gets the message.
    const reports = new ChildReports(store, queue, async () => "");
    const off = reports.connect();
    reports.desk(live, []);
    const add = vi.spyOn(queue, "add");
    await act(async () => {
      await store.send(tileChatId("kid"), "Dalej");
      emit("kid", { type: "text_delta", text: "Gotowe" });
      emit("kid", { type: "turn_end", sessionId: null, interrupted: false });
      await vi.advanceTimersByTimeAsync(SETTLE_MS + 10);
    });
    expect(add).toHaveBeenCalledWith(tileChatId("lead"), expect.stringContaining("- kid: skończyła"), [], "after");
    expect(isReport(add.mock.calls[0][1])).toBe(true);
    off();
  });

  it("goes on with the conversation of a session closed in its first answer", async () => {
    const KID = "33333333-3333-4333-8333-333333333333";
    vi.spyOn(api, "tileConversations").mockResolvedValue({ kid: KID, lead: "44444444-4444-4444-8444-444444444444" });
    await act(async () => { chat("lead"); await chat("kid", {}, true); });
    fake.chats.queue.add(tileChatId("kid"), "Potem testy", [], "after");
    await ask(PROJECT);
    await click("Zakończ sesje");
    await act(async () => fake.toast.mock.calls.at(-1)![2]());
    await settle();
    const { store, queue } = fake.chats as { store: ChatStore; queue: MessageQueue };
    expect(store.get(tileChatId("kid"))!.chat.sessionId).toBe(KID);
    expect(queue.list(tileChatId("kid")).map((m) => m.text)).toEqual(["Potem testy"]);
    // What the window knew already stays.
    expect(store.get(tileChatId("lead"))!.chat.sessionId).toBe(LEAD);
  });

  it("keeps what could not be opened for another try", async () => {
    await ask(PROJECT);
    await click("Zakończ sesje");
    vi.mocked(api.reopenSession).mockRejectedValueOnce(new Error("brak folderu"));
    await act(async () => fake.toast.mock.calls.at(-1)![2]());
    await settle();
    expect(fake.toast.mock.calls.at(-1)![0]).toBe("Nie udało się przywrócić: Claude Code. brak folderu");
    expect(closedRecords.list()[0].sessions.map((s) => s.info.slug)).toEqual(["lead"]);
    await act(async () => restoreClosed());
    await settle();
    expect(live).toHaveLength(4);
    expect(closedRecords.list()).toEqual([]);
  });

  it("says when there is nothing to bring back", async () => {
    await act(async () => restoreClosed());
    await settle();
    expect(fake.toast).toHaveBeenLastCalledWith("Nie ma czego przywrócić.");
  });

  it("counts a running owner shell command as work in progress and asks before closing the session", async () => {
    const id = tileChatId("idle");
    await act(async () => {
      chat("idle");
      fake.chats.store.handleEvent({ chatId: id, type: "shell_start", id: "sh-1", command: "sleep 60", cwd: "/p/crm" });
      fake.chats.store.flush();
    });
    await ask({ kind: "session", slug: "idle" });
    expect(dialog()!.textContent).toContain("Ta sesja teraz pracuje.");
    expect(live.some((s) => s.slug === "idle")).toBe(true);
    await click("Zakończ sesję");
    expect(fake.desk.killSession.mock.calls).toEqual([["idle"]]);
  });
});

describe("a conversation in files", () => {
  /** Waits for a number of turns of the event loop: an order without a clock. */
  const turns = async (n: number) => {
    for (let i = 0; i < n; i++) await new Promise<void>((done) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); done(); }; c.port2.postMessage(0); });
  };
  /** One operation at a time, as in `chat_history.rs`; writing a long conversation takes longer than ending its session. */
  const slowFiles = () => {
    const files = new Map<string, StoredConversation>();
    let line: Promise<unknown> = Promise.resolve();
    const inLine = <T,>(steps: number, work: () => T): Promise<T> => {
      const run = line.then(() => turns(steps)).then(work);
      line = run.catch(() => {});
      return run;
    };
    const entry = (r: StoredConversation) => ({ ...r, at: 1, turnCount: r.turns.length, byteSize: 1 });
    let failing = false;
    let refused = 0;
    const files_: ChatHistoryBackend = {
      list: async () => [],
      read: (id) => inLine(1, () => {
        const r = files.get(id);
        return r ? { ...structuredClone(r), startOffset: 0, totalTurns: r.turns.length, hasMore: false, hasMoreInTranscript: false, recoveredComplete: true } : null;
      }),
      write: (r) => inLine(40, () => { files.set(r.id, structuredClone(r)); return entry(r); }),
      patchMeta: async () => null,
      copy: (from, to, kind, patch) => inLine(1, () => {
        if (failing) { refused++; throw new Error("no room"); }
        const r = files.get(from);
        if (!r) return null;
        const made = { ...structuredClone(r), id: to, kind, ...(patch?.meta && { meta: patch.meta }) };
        files.set(to, made);
        return entry(made);
      }),
      delete: (id) => inLine(1, () => files.delete(id)),
      stats: async () => null,
    };
    return { files, backend: files_, refused: () => refused, fail: (on: boolean) => { failing = on; } };
  };
  const until = (check: () => void) => act(async () => { await vi.waitFor(check, { timeout: 5000 }); });
  const texts = () => fake.chats.store.get(tileChatId("idle"))?.chat.turns.map((t: { text: string }) => t.text);

  it.each([["", false], [" when no copy of its file can be made", true]])("comes back whole after closing%s", async (_, broken) => {
    const disk = slowFiles();
    setHistoryBackendForTest(disk.backend);
    try {
      startDesk();
      await draw();
      await act(async () => chat("idle", { sessionId: LEAD }));
      const kill = fake.desk.killSession;
      fake.desk.killSession = async (slug: string) => { await turns(10); return kill(slug); };
      disk.fail(broken);
      await ask({ kind: "session", slug: "idle" });
      if (dialog()) await click("Zakończ sesję");
      await until(() => expect(live.some((s) => s.slug === "idle")).toBe(false));
      await until(() => expect(disk.files.has(tileChatId("idle"))).toBe(false));
      disk.fail(false);
      await act(async () => restoreClosed());
      await until(() => expect(texts()).toEqual(["Zrób to"]));
      await until(() => expect(disk.files.get(tileChatId("idle"))?.turns).toHaveLength(1));
    } finally { setHistoryBackendForTest(undefined); }
  });

  it("keeps the closed copy when it could not be put back", async () => {
    const disk = slowFiles();
    setHistoryBackendForTest(disk.backend);
    try {
      startDesk();
      await draw();
      await act(async () => chat("idle", { sessionId: LEAD }));
      await ask({ kind: "session", slug: "idle" });
      await until(() => expect([...disk.files.keys()].filter((id) => id.startsWith("closed:"))).toHaveLength(1));
      await until(() => expect(live.some((s) => s.slug === "idle")).toBe(false));
      disk.fail(true);
      await act(async () => restoreClosed());
      await until(() => expect(disk.refused()).toBeGreaterThan(0));
      await act(async () => turns(20));
      expect([...disk.files.keys()].filter((id) => id.startsWith("closed:"))).toHaveLength(1);
      expect(closedRecords.list()).toHaveLength(1);
    } finally { setHistoryBackendForTest(undefined); }
  });
});
