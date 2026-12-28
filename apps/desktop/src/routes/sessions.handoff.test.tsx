// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { takeLoose } from "@/lib/keptChats";
import { setPrefs } from "@/state/prefs";
import { SessionsView } from "./sessions";

const desk = vi.hoisted(() => ({}) as Record<string, any>);
const navigate = vi.hoisted(() => vi.fn());
const chatsMock = vi.hoisted(() => ({
  threads: [] as any[],
  looseRecords: [] as any[],
}));

vi.mock("@/state/deskContext", () => ({ useDesk: () => desk }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));
vi.mock("@/state/chats", () => {
  const store = { get: () => ({ chat: { turns: [] } }), create: vi.fn(), close: vi.fn() };
  const useQuietChats = () => ({
    store,
    threads: chatsMock.threads,
    kept: {
      open: () => true,
      carry: () => () => {},
      tileNames: () => new Map(),
      loose: () => chatsMock.looseRecords,
    },
  });
  return { useChats: useQuietChats, useQuietChats, useChatThread: () => undefined };
});
vi.mock("./flow/flowData", async (load) => ({ ...(await load<object>()), useFlowRuns: () => ({ data: [] }) }));
vi.mock("@/lib/programStatus", () => ({ useProgramStatuses: () => ({}) }));
vi.mock("@/components/file-panel/FilePanel", () => ({ FilePanelLayout: ({ children }: any) => children }));
vi.mock("@/components/chat/ChatPane", () => ({ ChatPane: ({ threadId }: any) => <textarea data-composer={threadId} /> }));
vi.mock("@/components/TerminalTile", () => ({ TerminalTile: ({ session }: any) => <textarea data-term={session.slug} /> }));

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const render = async () => {
  await act(async () => root.render(<QueryClientProvider client={client}><SessionsView /></QueryClientProvider>));
  await settle();
};

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  sessionStorage.clear();
  navigate.mockReset();
  chatsMock.threads = [];
  chatsMock.looseRecords = [];
  takeLoose();
  setPrefs({ lang: "pl" });
  const boot = await api.bootstrap();
  const session = (slug: string) => ({ slug, path: "/work/sklep", agent: "claude", instance: 0, view: "chat" });
  Object.assign(desk, {
    home: "/p",
    layout: { ...boot.layout, keys: {}, lanes: [[]], slept: [], hiddenProjects: [], unread: [] },
    projects: [{ path: "/work/sklep", name: "sklep", lastActiveMs: 0, isGit: true, worktreeOf: null, claudeSessions: 0 }],
    missingFolders: new Map(),
    hiddenSessions: [],
    states: [],
    branches: new Map(),
    dirtyCounts: new Map(),
    sessions: [session("source-sess"), session("handoff-sess"), session("other-sess")],
    accounts: [],
    agents: [{ id: "claude", installed: true }],
    accountSwitchSlug: null,
    accountAsk: null,
    activeSlug: "source-sess",
    setActiveSlug: vi.fn((slug: string) => { desk.activeSlug = slug; }),
    setAccountSwitchSlug: vi.fn(),
    openProjectSession: vi.fn(async () => ""),
    restoreSessionTiles: vi.fn(async () => {}),
    killSession: vi.fn(),
    updateLayout: vi.fn(async () => {}),
    paletteOpen: false,
    setPaletteOpen: vi.fn(),
    runOpen: false,
    setRunOpen: vi.fn(),
    newProjectOpen: false,
    setNewProjectOpen: vi.fn(),
    setNewProjectName: vi.fn(),
    setWorkflowFocus: vi.fn(),
    locked: false,
    sessionPreviewRequested: false,
    setSessionPreviewRequested: vi.fn(),
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await act(async () => root.unmount());
  host.remove();
});

describe("SessionsView handoff banner (N-1)", () => {
  it("opens the exact source session tile when handoff came from a session chat and hides banner on session switch", async () => {
    vi.spyOn(api, "handoffForSession").mockResolvedValue({
      slug: "handoff-sess",
      projectPath: "/work/sklep",
      projectName: "sklep",
      fromChat: "seschat:source-sess",
      title: "Plan wdrożenia",
    });

    await render();
    await act(async () => {
      window.dispatchEvent(new CustomEvent("desk2:focus-session", { detail: { slug: "handoff-sess" } }));
    });
    await render();

    expect(host.textContent).toContain("Z rozmowy · Plan wdrożenia");
    const btn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Rozmowa");
    expect(btn).toBeTruthy();

    await act(async () => { btn!.click(); });
    await render();

    expect(desk.setActiveSlug).toHaveBeenLastCalledWith("source-sess");
    expect(navigate).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("Z rozmowy · Plan wdrożenia");
  });

  it("opens the exact Rozmowy conversation via showLoose when handoff came from a loose chat", async () => {
    chatsMock.looseRecords = [{ id: "chat-abc", title: "Luźny pomysł" }];
    vi.spyOn(api, "handoffForSession").mockResolvedValue({
      slug: "handoff-sess",
      projectPath: "/work/sklep",
      projectName: "sklep",
      fromChat: "chat-abc",
      title: "Luźny pomysł",
    });

    await render();
    await act(async () => {
      window.dispatchEvent(new CustomEvent("desk2:focus-session", { detail: { slug: "handoff-sess" } }));
    });
    await render();

    const btn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Rozmowa");
    expect(btn).toBeTruthy();

    await act(async () => { btn!.click(); });
    await render();

    expect(takeLoose()).toBe("chat-abc");
    expect(navigate).toHaveBeenCalledWith({ to: "/rozmowa" });
  });

  it("omits the button and states clearly when the source conversation no longer exists, and disappears on session switch", async () => {
    vi.spyOn(api, "handoffForSession").mockResolvedValue({
      slug: "handoff-sess",
      projectPath: "/work/sklep",
      projectName: "sklep",
      fromChat: "seschat:deleted-sess",
      title: "Zamknięta",
    });

    await render();
    await act(async () => {
      window.dispatchEvent(new CustomEvent("desk2:focus-session", { detail: { slug: "handoff-sess" } }));
    });
    await render();

    expect(host.textContent).toContain("Z rozmowy · Zamknięta");
    expect(host.textContent).toContain("nie ma już źródłowej rozmowy");
    const btn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Rozmowa");
    expect(btn).toBeUndefined();

    // Switching to another session clears the banner.
    desk.activeSlug = "other-sess";
    await render();
    expect(host.textContent).not.toContain("Z rozmowy · Zamknięta");
  });
});
