import { describe, expect, it } from "vitest";
import type { Bot, Layout, SessionInfo } from "@desk2/protocol";
import {
  applyCopyValue,
  applyEditDetails,
  applyGroup,
  applyHandToBot,
  applyMute,
  applyPin,
  applyRemoveProject,
  applySleep,
  applyStatus,
  applyUnread,
  toWake,
  withoutSlept,
  contextMenuItems,
  isDestructiveAction,
  notificationsAllowed,
  type ContextTarget,
} from "./contextMenu";

const layout = (over: Partial<Layout> = {}): Layout =>
  ({
    version: 2,
    lanes: [[]],
    autostart: ["/p/crm"],
    extraFolders: ["/p/crm"],
    notifications: true,
    colors: {},
    agents: [],
    projectsDir: null,
    runs: {},
    cards: {},
    autoLayout: true,
    widths: [],
    heights: {},
    sizes: {},
    modes: {},
    tabs: {},
    theme: "desk",
    browser: "auto",
    fontSize: 12,
    minimized: [],
    titles: {},
    saved: {},
    dropdown: false,
    dropdownHeight: 50,
    dropdownAutohide: true,
    dropdownHotkey: "",
    dropdownAnimation: 0,
    keys: {},
    tmuxMenu: false,
    winPlace: true,
    dropPath: true,
    language: "pl",
    promptAi: { enabled: false, url: "", model: "" },
    mcpEnabled: true,
    mcpDailyLimit: 50,
    ...over,
  }) as Layout;

const session = (slug: string, path = "/p/crm"): SessionInfo => ({ slug, path, agent: "claude", instance: 0 });

const projectTarget = (over: Partial<ContextTarget> = {}): ContextTarget => ({
  kind: "project",
  id: "/p/crm",
  path: "/p/crm",
  projectPath: "/p/crm",
  name: "crm",
  branch: "main",
  live: true,
  slept: false,
  ...over,
});

const sessionTarget = (over: Partial<ContextTarget> = {}): ContextTarget => ({
  kind: "session",
  id: "crm-claude-0",
  path: "/p/crm",
  projectPath: "/p/crm",
  name: "Claude Code",
  slug: "crm-claude-0",
  sessionId: "sess-1",
  branch: "feat/menu",
  live: true,
  slept: false,
  ...over,
});

const bot = (id: string, projectPath: string): Bot =>
  ({
    id,
    name: id,
    prompt: "",
    avatar: "",
    host: "local",
    agent: "claude",
    projectPath,
    triggers: [],
    permissions: { mode: "ask", allowedTools: [] },
    replies: [],
    dailyLimit: null,
    paused: false,
    createdMs: 0,
  }) as Bot;

const ids = (items: ReturnType<typeof contextMenuItems>) =>
  items.flatMap((item) => {
    if (item.kind === "separator") return [];
    if (item.kind === "submenu") {
      return [item.submenu, ...item.children.flatMap((child) => (child.kind === "action" ? [child.id] : []))];
    }
    return [item.id];
  });

describe("context menu visibility", () => {
  it("shows the owner entries for a live project and hides ones that do not apply", () => {
    const items = contextMenuItems(projectTarget(), layout(), [bot("fix", "/p/crm")]);
    expect(ids(items)).toEqual([
      "sleep",
      "unread",
      "mute",
      "remove",
      "edit",
      "pin",
      "status",
      "todo",
      "doing",
      "review",
      "done",
      "handToBot",
      "fix",
      "newWindow",
      "openIn",
      "openFinder",
      "openEditor",
      "openTerminal",
      "copy",
      "copyPath",
      "copyBranch",
      "group",
      "groupNew",
    ]);
    expect(ids(items)).not.toContain("copySessionId");
    expect(ids(items)).not.toContain("wake");
    expect(items.every((item) => item.kind === "separator" || item.disabled !== true)).toBe(true);
  });

  it("offers a session only what is about the session", () => {
    const grouped = layout({ projectGroups: [{ id: "g1", name: "Sklep" }] });
    const items = ids(contextMenuItems(sessionTarget(), grouped, []));
    expect(items).toContain("close");
    for (const id of ["remove", "group", "groupNew", "g1"]) expect(items).not.toContain(id);
    expect(ids(contextMenuItems(sessionTarget({ live: false, slept: true }), grouped, []))).toContain("close");
    expect(ids(contextMenuItems(projectTarget(), grouped, []))).not.toContain("close");
  });

  it("closes the browser beside the sessions, only while it is open", () => {
    expect(ids(contextMenuItems(sessionTarget(), layout(), [], true))[0]).toBe("closeBrowser");
    expect(ids(contextMenuItems(sessionTarget(), layout(), []))).not.toContain("closeBrowser");
    expect(isDestructiveAction("closeBrowser")).toBe(false);
  });

  it("hides sleep when nothing is live, hides bots when none match, and shows session copy", () => {
    const slept = contextMenuItems(sessionTarget({ live: false, slept: true }), layout({ slept: [{ slug: "crm-claude-0", path: "/p/crm", agent: "claude", instance: 0 }] }), []);
    expect(ids(slept)).toContain("wake");
    expect(ids(slept)).not.toContain("sleep");
    expect(ids(slept)).not.toContain("handToBot");
    expect(ids(slept)).toContain("copySessionId");
  });

  it("hides the current status and the current group instead of disabling them", () => {
    const items = contextMenuItems(
      projectTarget(),
      layout({
        statuses: { "/p/crm": "doing" },
        projectGroups: [{ id: "g1", name: "Sklep" }],
        projectGroupOf: { "/p/crm": "g1" },
        pinned: ["/p/crm"],
        unread: ["/p/crm"],
        muted: ["/p/crm"],
      }),
      [],
    );
    expect(ids(items)).toContain("unpin");
    expect(ids(items)).toContain("read");
    expect(ids(items)).toContain("unmute");
    expect(ids(items)).not.toContain("doing");
    expect(ids(items)).toContain("groupRemove");
    expect(ids(items)).not.toContain("pin");
  });
});

describe("context menu actions", () => {
  it("sleep records live sessions and lists the slugs to stop", () => {
    const next = applySleep(layout(), projectTarget(), [{ ...session("crm-claude-0"), sessionId: "sess-1" }, session("other", "/p/shop")]);
    expect(next.kill).toEqual(["crm-claude-0"]);
    expect(next.layout.slept).toEqual([{ slug: "crm-claude-0", path: "/p/crm", agent: "claude", instance: 0, account: null, sessionId: "sess-1" }]);
    expect(next.layout.autostart).toEqual(["/p/crm"]);
    // Only Claude and Codex can go on with a named conversation.
    const gemini = applySleep(layout(), projectTarget(), [{ ...session("crm-gemini-0"), agent: "gemini", sessionId: "sess-2" }]);
    expect(gemini.layout.slept![0].sessionId).toBeNull();
    // Preserves `born` so older chat mentions do not re-target to a newer sleeping session.
    const timed = applySleep(layout(), sessionTarget(), [{ ...session("crm-claude-0"), born: 123_456 }]);
    expect(timed.layout.slept![0].born).toBe(123_456);
    // Empty string account from shell sessions is stored as null so waking succeeds (M-7).
    const shell = applySleep(layout(), sessionTarget({ slug: "crm-shell-0" }), [{ ...session("crm-shell-0"), agent: "shell", account: "" }]);
    expect(shell.layout.slept![0].account).toBeNull();
  });

  it("a run that sleeps keeps its command", () => {
    const run = { ...session("crm-run"), agent: "run", instance: 2 };
    const next = applySleep(layout({ runs: { "run#2:/p/crm": "pnpm dev" } }), sessionTarget({ slug: "crm-run" }), [run]);
    expect(next.layout.slept![0]).toMatchObject({ slug: "crm-run", command: "pnpm dev" });
  });

  it("wake is about the slept sessions of the target, and takes off the list only those that are open again", () => {
    const slept = applySleep(layout(), projectTarget(), [session("crm-claude-0"), session("crm-claude-1")]).layout;
    expect(toWake(slept, projectTarget({ live: false, slept: true })).map((s) => s.slug)).toEqual(["crm-claude-0", "crm-claude-1"]);
    expect(toWake(slept, sessionTarget({ live: false, slept: true }))).toEqual([{ slug: "crm-claude-0", path: "/p/crm", agent: "claude", instance: 0, account: null, sessionId: null }]);
    expect(withoutSlept(slept, ["crm-claude-0"]).slept!.map((s) => s.slug)).toEqual(["crm-claude-1"]);
  });

  it("marks a target unread and read again", () => {
    const unread = applyUnread(layout(), projectTarget(), true);
    expect(unread.unread).toEqual(["/p/crm"]);
    expect(applyUnread(unread, projectTarget(), false).unread).toEqual([]);
  });

  it("mutes notifications for the target and its project", () => {
    const muted = applyMute(layout(), sessionTarget(), true);
    expect(muted.muted).toEqual(["crm-claude-0"]);
    expect(notificationsAllowed(muted, "crm-claude-0", "/p/crm")).toBe(false);
    expect(notificationsAllowed(muted, "other", "/p/crm")).toBe(true);
    expect(notificationsAllowed(layout({ notifications: false }), "crm-claude-0", "/p/crm")).toBe(false);
    expect(notificationsAllowed(layout(), "crm-claude-0", "/p/crm")).toBe(true);
    expect(applyMute(muted, sessionTarget(), false).muted).toEqual([]);
    const projectMuted = applyMute(layout(), projectTarget(), true);
    expect(projectMuted.muted).toEqual(["/p/crm"]);
    expect(notificationsAllowed(projectMuted, "crm-claude-0", "/p/crm")).toBe(false);
    expect(applyMute(projectMuted, sessionTarget(), false).muted).toEqual([]);
  });

  it("removes a project from Desk without touching the folder on disk", () => {
    const next = applyRemoveProject(
      layout({
        extraFolders: ["/p/crm", "/p/shop"],
        autostart: ["/p/crm", "/p/shop"],
        pinned: ["/p/crm"],
        unread: ["/p/crm"],
        muted: ["/p/crm"],
        statuses: { "/p/crm": "doing" },
        projectGroupOf: { "/p/crm": "g1" },
        titles: { "/p/crm": "Pierwsza sesja", "project:/p/crm": "CRM" },
      }),
      "/p/crm",
      [session("crm-claude-0"), session("shop", "/p/shop")],
    );
    expect(next.kill).toEqual(["crm-claude-0"]);
    expect(next.layout.hiddenProjects).toEqual(["/p/crm"]);
    expect(next.layout.extraFolders).toEqual(["/p/shop"]);
    expect(next.layout.autostart).toEqual(["/p/shop"]);
    expect(next.layout.pinned).toEqual([]);
    expect(next.layout.titles).toEqual({});
  });

  it("edits the stored title and color", () => {
    const before = layout({ titles: { "/p/crm": "Pierwsza sesja" } });
    const next = applyEditDetails(before, { kind: "project", id: "/p/crm" }, "Kasa", 3);
    expect(next.titles).toEqual({ "/p/crm": "Pierwsza sesja", "project:/p/crm": "Kasa" });
    expect(applyEditDetails(next, { kind: "project", id: "/p/crm" }, "crm", 3).titles).toEqual(before.titles);
    expect(applyEditDetails(before, { kind: "session", id: "crm-claude-0" }, "Kasa", 3).titles["crm-claude-0"]).toBe("Kasa");
    expect(next.colors["/p/crm"]).toBe(3);
    expect(applyEditDetails(next, { kind: "project", id: "/p/crm" }, "Biuro", null).colors).toEqual({ "/p/crm": 3 });
  });

  it("keeps an own color and an icon apart from the list, and forgets them with the project", () => {
    const crm = { kind: "project", id: "/p/crm" } as const;
    const own = applyEditDetails(layout({ colors: { "/p/crm": 3 } }), crm, "crm", "#12AB34", "rocket");
    // Older versions of Desk read only numbers here.
    expect(own.colors).toEqual({ "/p/crm": 3 });
    expect(own.projectColors).toEqual({ "/p/crm": "#12AB34" });
    expect(own.projectIcons).toEqual({ "/p/crm": "rocket" });
    expect(applyEditDetails(own, crm, "Kasa", null)).toMatchObject({ projectColors: own.projectColors, projectIcons: own.projectIcons });
    expect(applyEditDetails(own, crm, "crm", "")).toMatchObject({ colors: { "/p/crm": 3 }, projectColors: {} });
    const back = applyEditDetails(own, crm, "crm", 5, null);
    expect(back).toMatchObject({ colors: { "/p/crm": 5 }, projectColors: {}, projectIcons: {} });
    expect(applyRemoveProject(own, "/p/crm", []).layout).toMatchObject({ colors: {}, projectColors: {}, projectIcons: {} });
  });

  it("pins and unpins a target", () => {
    const pinned = applyPin(layout(), "/p/crm", true);
    expect(pinned.pinned).toEqual(["/p/crm"]);
    expect(applyPin(pinned, "/p/crm", false).pinned).toEqual([]);
  });

  it("moves a target to a status and can clear it", () => {
    const moved = applyStatus(layout(), "/p/crm", "review");
    expect(moved.statuses).toEqual({ "/p/crm": "review" });
    expect(applyStatus(moved, "/p/crm", null).statuses).toEqual({});
  });

  it("hands a project only to a bot of that project", () => {
    expect(applyHandToBot([bot("fix", "/p/crm"), bot("other", "/p/shop")], "/p/crm", "fix")).toEqual({ botId: "fix" });
    expect(() => applyHandToBot([bot("other", "/p/shop")], "/p/crm", "other")).toThrow(/projekt/i);
  });

  it("builds copy values for path, branch and session id", () => {
    expect(applyCopyValue(sessionTarget(), "path")).toBe("/p/crm");
    expect(applyCopyValue(sessionTarget(), "branch")).toBe("feat/menu");
    expect(applyCopyValue(sessionTarget(), "sessionId")).toBe("sess-1");
    expect(applyCopyValue(projectTarget({ branch: null }), "branch")).toBeNull();
  });

  it("creates a project group, moves a project into it and removes it", () => {
    const created = applyGroup(layout(), "/p/crm", { type: "new", name: "Sklep" });
    expect(created.projectGroups).toEqual([{ id: "sklep", name: "Sklep" }]);
    expect(created.projectGroupOf).toEqual({ "/p/crm": "sklep" });
    const moved = applyGroup(
      { ...created, projectGroups: [...(created.projectGroups ?? []), { id: "ops", name: "Ops" }] },
      "/p/crm",
      { type: "move", groupId: "ops" },
    );
    expect(moved.projectGroupOf).toEqual({ "/p/crm": "ops" });
    expect(applyGroup(moved, "/p/crm", { type: "remove" }).projectGroupOf).toEqual({});
  });

  it("asks once only for removing a project", () => {
    expect(isDestructiveAction("remove")).toBe(true);
    expect(isDestructiveAction("sleep")).toBe(false);
    expect(isDestructiveAction("mute")).toBe(false);
  });
});
