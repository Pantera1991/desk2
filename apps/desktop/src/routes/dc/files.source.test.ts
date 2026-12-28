import { describe, expect, it, vi } from "vitest";
import { Component } from "./files.logic";
import template from "./files.tpl.html?raw";

describe("project HTML source", () => {
  it("switches from preview to source, saves the edit, and returns to preview", async () => {
    const readProjectFile = vi.fn().mockResolvedValue({ absPath: "/fixture/site/index.html", text: "<h1>Before</h1>" });
    const saveProjectFile = vi.fn().mockResolvedValue(undefined);
    const view = new Component({ isTauri: true, projectPath: "/fixture/site", actions: { readProjectFile, saveProjectFile } });

    await view.openFile("index.html", undefined);
    expect(view.renderVals()).toMatchObject({ nativeFile: true, editable: true, editing: false });
    expect(readProjectFile).not.toHaveBeenCalled();

    await view.renderVals().toggleEdit();
    expect(readProjectFile).toHaveBeenCalledWith("index.html", true);
    expect(view.renderVals()).toMatchObject({ nativeFile: false, editing: true, source: "<h1>Before</h1>" });
    view.renderVals().editText({ target: { value: "<h1>After</h1>" } });
    await view.saveCurrent();
    expect(saveProjectFile).toHaveBeenCalledWith("index.html", "/fixture/site/index.html", "<h1>After</h1>", "<h1>Before</h1>");

    await view.renderVals().toggleEdit();
    expect(view.renderVals()).toMatchObject({ nativeFile: true, editing: false });
  });

  it("shows the localhost:5173 live dot only when port 5173 is listening", () => {
    const off = new Component({ isTauri: true, projectPath: "/fixture/site", listeningPorts: [] });
    expect(off.renderVals().webPortLive).toBe(false);

    const other = new Component({ isTauri: true, projectPath: "/fixture/site", listeningPorts: [3000, 8080] });
    expect(other.renderVals().webPortLive).toBe(false);

    const live = new Component({ isTauri: true, projectPath: "/fixture/site", listeningPorts: [3000, 5173] });
    expect(live.renderVals().webPortLive).toBe(true);

    expect(template).toContain('<sc-if value="{{webPortLive}}" hint-placeholder-val="{{false}}"><span class="dot dot--emerald live-dot"></span></sc-if>');
  });
});
