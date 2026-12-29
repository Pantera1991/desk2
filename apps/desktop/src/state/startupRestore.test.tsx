// @vitest-environment happy-dom
// While Desk brings the sessions back after a start, nobody can throw away one that is still to come.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RestoredSession, SessionInfo } from "@desk2/protocol";

const lock = vi.hoisted(() => ({ say: (_: boolean) => {} }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, fn: (ev: { payload: boolean }) => void) => {
    if (name === "desk-lock") lock.say = (payload) => fn({ payload });
    return () => {};
  }),
}));
vi.mock("@/lib/api", async (original) => ({ ...await original<typeof import("@/lib/api")>(), isTauriRuntime: () => true }));

import { api } from "@/lib/api";
import { DeskProvider, useDesk } from "./deskContext";

const saved = (slug: string): RestoredSession => ({ slug, path: `/p/${slug}`, agent: "claude", instance: 0, account: "", resume: null, savedAt: 1, preview: "" }) as RestoredSession;
/** Each resume waits here until the test lets it end. */
let resumes: { slug: string; done: () => void; fail: () => void }[];
let live: SessionInfo[];
let root: Root;
let desk: ReturnType<typeof useDesk>;
const Probe = () => { desk = useDesk(); return null; };
const waits = (slug: string) => vi.waitFor(() => expect(resumes.at(-1)?.slug).toBe(slug));

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  resumes = [];
  live = [];
  const layout = { version: 1, lanes: [[]], autostart: [], extraFolders: [], hiddenProjects: [], hiddenSessionSlugs: [], slept: [], titles: {}, runs: {}, keys: {} };
  vi.spyOn(api, "bootstrap").mockResolvedValue({ home: "/h", sessions: [], states: [], layout, persistent: false, tmuxMissing: false } as never);
  for (const list of ["listProjects", "listAgents", "accountsList", "tileInfo"] as const) vi.spyOn(api, list).mockResolvedValue([] as never);
  vi.spyOn(api, "isLocked").mockResolvedValue(false);
  vi.spyOn(api, "onSessionOpened").mockResolvedValue(() => {});
  vi.spyOn(api, "onSessionClosed").mockResolvedValue(() => {});
  vi.spyOn(api, "listSessions").mockImplementation(async () => [...live]);
  vi.spyOn(api, "restorePending").mockResolvedValue(["one", "two"].map(saved));
  vi.spyOn(api, "restoreResume").mockImplementation((slug) => new Promise((ok, no) => {
    resumes.push({ slug, done: () => { live.push({ slug, path: `/p/${slug}`, agent: "claude", instance: 0 }); ok(slug); }, fail: () => no("no folder") });
  }));
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><DeskProvider><Probe /></DeskProvider></QueryClientProvider>));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
});

it("offers to discard only what could not be brought back, and only after it has tried all", async () => {
  await act(() => waits("one"));
  expect(desk.startupRestoring).toBe(true);
  expect(desk.restored).toEqual([]);
  await act(async () => { resumes[0].fail(); await waits("two"); });
  expect(desk.restored).toEqual([]);
  await act(async () => { resumes[1].done(); });
  await act(() => vi.waitFor(() => expect(desk.startupRestoring).toBe(false)));
  expect(desk.restored.map((r) => r.slug)).toEqual(["one"]);
});

it("a Desk locked and unlocked while a session comes back still finishes", async () => {
  await act(() => waits("one"));
  await act(async () => lock.say(true));
  await act(async () => lock.say(false));
  await act(async () => { resumes[0].done(); await waits("two"); });
  await act(async () => { resumes[1].done(); });
  await act(() => vi.waitFor(() => expect(desk.startupRestoring).toBe(false)));
  expect(desk.restored).toEqual([]);
  expect(resumes.map((r) => r.slug)).toEqual(["one", "two"]);
});
