import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushFileDrafts } from "@/lib/fileDrafts";
import { Component as Files } from "./files.logic";
import { Component as Sessions } from "./sessions.logic";

// Node has no frames: what waits for one runs at once.
globalThis.requestAnimationFrame = (run: FrameRequestCallback) => { run(0); return 0; };
globalThis.cancelAnimationFrame = () => {};
const disk = new Map<string, string>();
const actions = () => ({
  readProjectFile: vi.fn(async (...a: string[]) => {
    const rel = typeof a[1] === "string" ? a[1] : a[0];
    if (!disk.has(rel)) throw new Error("no file");
    return { absPath: `/p/${rel}`, text: disk.get(rel)! };
  }),
  listFiles: vi.fn(async () => [...disk.keys()]),
  recordRecent: vi.fn(), hideNativePreview: vi.fn(), closeNativePreview: vi.fn(),
});
const flat = (t?: string) => t?.replace(/\r\n/g, "\n");
/** Like `write_text` in preview.rs. */
const write = (rel: string, text: string, base?: string) => {
  if (base !== undefined && flat(disk.get(rel)) !== flat(base)) return false;
  disk.set(rel, text);
  return true;
};
const openFiles = async (projectPath = "/p") => {
  const toast = vi.fn();
  const view = new Files({
    isTauri: true, projectPath, projects: [], toast,
    actions: { ...actions(), saveProjectFile: vi.fn(async (rel: string, _abs: string, text: string, base?: string) => write(rel, text, base)) },
  }) as any;
  view.componentDidMount();
  await vi.waitFor(() => expect(view.state.fileLoading).toBe(false));
  return { view, toast };
};
const edit = (view: any, value: string) => view.renderVals().editText({ target: { value } });

beforeEach(() => {
  // What the test before still had to write.
  flushFileDrafts();
  localStorage.clear();
  vi.resetModules();
  disk.clear();
  disk.set("a.md", "one\r\ntwo\r\n");
  disk.set("b.md", "other");
});

describe("an edit that is not saved (M-42)", () => {
  it("waits in Files through another screen and another project, and says that it is not saved", async () => {
    const first = await openFiles("/files-1");
    await first.view.openFile("a.md", true);
    edit(first.view, "one\ntwo\nmine\n");
    first.view.componentWillUnmount();

    const again = await openFiles("/files-1");
    expect(again.view.renderVals()).toMatchObject({ path: "a.md", editing: true, source: "one\ntwo\nmine\n", editState: "Niezapisane zmiany" });
    expect(again.view.renderVals().tabs).toMatchObject([{ path: "a.md", dirty: true }]);

    const other = await openFiles("/files-2");
    expect(other.view.renderVals().tabs).toEqual([]);

    await again.view.saveCurrent();
    expect(disk.get("a.md")).toBe("one\ntwo\nmine\n");
    again.view.componentWillUnmount();
    expect((await openFiles("/files-1")).view.renderVals().tabs).toEqual([]);
  });

  it("asks when its tab is closed", async () => {
    const { view } = await openFiles("/files-3");
    await view.openFile("a.md", true);
    edit(view, "mine");
    view.renderVals().tabs[0].close();
    expect(view.renderVals()).toMatchObject({ closing: true, path: "a.md" });
    view.renderVals().closeNot();
    expect(view.renderVals()).toMatchObject({ closing: false, source: "mine" });

    view.renderVals().tabs[0].close();
    view.renderVals().closeDiscarded();
    expect(view.renderVals().tabs).toEqual([]);
    await view.openFile("a.md", true);
    expect(view.renderVals().source).toBe("one\r\ntwo\r\n");

    edit(view, "mine");
    view.renderVals().tabs[0].close();
    view.renderVals().closeSaved();
    await vi.waitFor(() => expect(view.renderVals().tabs).toEqual([]));
    expect(disk.get("a.md")).toBe("mine");
    // Nothing to ask about.
    await view.openFile("b.md", true);
    view.renderVals().tabs[0].close();
    expect(view.renderVals().tabs).toEqual([]);
  });

  it("does not overwrite in silence a file that changed on the disk", async () => {
    const { view, toast } = await openFiles("/files-4");
    await view.openFile("a.md", true);
    edit(view, "mine");
    disk.set("a.md", "an agent wrote this");
    await view.saveCurrent();
    expect(disk.get("a.md")).toBe("an agent wrote this");
    expect(toast).toHaveBeenLastCalledWith("Nie zapisano: a.md zmienił się na dysku.");
    expect(view.renderVals()).toMatchObject({ changedOnDisk: true, source: "mine" });
    view.componentWillUnmount();

    const again = await openFiles("/files-4");
    expect(again.view.renderVals()).toMatchObject({ changedOnDisk: true, source: "mine" });
    again.view.renderVals().saveMine();
    await vi.waitFor(() => expect(disk.get("a.md")).toBe("mine"));
    await vi.waitFor(() => expect(again.view.renderVals().changedOnDisk).toBe(false));
  });

  it("keeps the text of a file that is gone", async () => {
    const { view } = await openFiles("/files-5");
    await view.openFile("a.md", true);
    edit(view, "mine");
    view.componentWillUnmount();
    disk.delete("a.md");
    expect((await openFiles("/files-5")).view.renderVals()).toMatchObject({ editing: true, source: "mine", hasFileError: true });
  });

  it("waits in the file panel beside a chat through another file and another session", async () => {
    const open = () => new Sessions({
      actions: { ...actions(), saveProjectFile: vi.fn(async (_p: string, rel: string, _abs: string, text: string, base?: string) => write(rel, text, base)) },
      toast: vi.fn(), layout: {}, activeSlug: null, model: { projects: [], sessions: [] },
    }) as any;
    const view = open();
    await view.loadPreviewFile("/panel", "a.md");
    view.renderVals().togglePvEdit();
    view.renderVals().typePvDraft({ target: { value: "mine" } });
    await view.loadPreviewFile("/panel", "b.md");
    expect(view.renderVals()).toMatchObject({ pvEditMode: false, pvUnsaved: false });
    await view.loadPreviewFiles("/panel-2", "md");
    expect(view.renderVals().pvUnsaved).toBe(false);
    view.componentWillUnmount();

    const again = open();
    await again.loadPreviewFiles("/panel", "md");
    expect(again.renderVals()).toMatchObject({ pvFileName: "a.md", pvEditMode: true, pvDraft: "mine", pvUnsaved: true, pvChanged: false });
    disk.set("a.md", "an agent wrote this");
    await again.savePreviewFile();
    expect(disk.get("a.md")).toBe("an agent wrote this");
    expect(again.renderVals()).toMatchObject({ pvChanged: true, pvDraft: "mine" });

    again.renderVals().discardPv();
    await vi.waitFor(() => expect(again.state.pvText).toBe("an agent wrote this"));
    expect(again.renderVals()).toMatchObject({ pvUnsaved: false, pvEditMode: false });
  });
});

describe("the drafts of files", () => {
  it("come back after Desk starts again, without files with keys", async () => {
    const before = await import("@/lib/fileDrafts");
    before.keepFileDraft("/p", "a.md", "mine", "base");
    before.keepFileDraft("/p", "app/.env.local", "KEY=1", "KEY=");
    const secrets = [".git-credentials", "config\\.env", "prod.env", "infra/prod.tfvars", "certs/server.key.bak", "keys/id_ed25519_work", "service-account-prod.json",
      "credentials.json", "secrets/app.yml", "auth.json", ".aws/config", "vault.kdbx"];
    for (const rel of secrets) before.keepFileDraft("/p", rel, "KEY=1", "KEY=");
    before.flushFileDrafts();
    for (const rel of secrets) expect(before.fileDraft("/p", rel), rel).toMatchObject({ kept: false });
    // One written before its name was known as secret goes away.
    localStorage.setItem("desk.fileDraft.v1:/p\0old.pem", JSON.stringify({ project: "/p", rel: "old.pem", source: "KEY", base: "", at: 1 }));
    expect(before.fileDraft("/p", "app/.env.local")).toMatchObject({ source: "KEY=1", kept: false });
    expect(JSON.stringify({ ...localStorage })).not.toContain("KEY=1");
    vi.resetModules();
    const after = await import("@/lib/fileDrafts");
    expect(after.fileDraftsIn("/p")).toMatchObject([{ rel: "a.md", source: "mine", base: "base", kept: true }]);
    expect(JSON.stringify({ ...localStorage })).not.toContain("KEY");
    after.keepFileDraft("/p", "a.md", "base\r\n", "base\n");
    after.flushFileDrafts();
    expect(localStorage.length).toBe(0);
  });
});
