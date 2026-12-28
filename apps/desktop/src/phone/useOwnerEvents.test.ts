// @vitest-environment happy-dom
import { defaultParseSearch as parseSearch } from "@tanstack/react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { takeLoose } from "@/lib/keptChats";
import { takeBot } from "@/lib/showBot";
import { onScreenChange, visibleChats, visibleTerminals, watchVisibleTerminal } from "@/lib/visibleChats";

const openArtifact = vi.hoisted(() => vi.fn());
vi.mock("@/routes/artifacts/artifactData", () => ({ openArtifact }));
import { openChat } from "./useOwnerEvents";

describe("a click on a system notification", () => {
  beforeEach(() => { window.location.hash = "#/settings"; openArtifact.mockClear(); });
  const show = vi.fn();

  it("opens the conversation it is about", () => {
    openChat("app-1", show);
    expect(show).toHaveBeenCalledWith("app-1");
    openChat("talk:c-9", show);
    expect([window.location.hash, takeLoose()]).toEqual(["#/rozmowa", "c-9"]);
    openChat("bot:b:1", show);
    expect([window.location.hash, takeBot()]).toEqual(["#/bots", { id: "b:1", runId: undefined }]);
    openChat("flow:", show);
    expect(window.location.hash).toBe("#/workflow");
    for (const chat of ["disk:d1", "guardian:", "restart:1735300000000", "update:2.0.17"]) {
      window.location.hash = "#/settings";
      openChat(chat, show);
      expect(window.location.hash).toBe("#/sessions");
    }
    expect(show).toHaveBeenCalledTimes(1);
  });

  it("opens the conversation directly from a restart notice ('Zobacz wynik', M-25)", () => {
    openChat("restart:sklep-claude-0", show);
    expect(show).toHaveBeenCalledWith("sklep-claude-0");
    openChat("restart:talk:c-42", show);
    expect([window.location.hash, takeLoose()]).toEqual(["#/rozmowa", "c-42"]);
    openChat("restart:bot:b-7", show);
    expect([window.location.hash, takeBot()]).toEqual(["#/bots", { id: "b-7", runId: undefined }]);
  });

  it("passes the run of an internal notice to its bot conversation", () => {
    openChat("bot:bot-1", show, "run-42");
    expect([window.location.hash, takeBot()]).toEqual(["#/bots", { id: "bot-1", runId: "run-42" }]);
  });

  it("opens the very workflow it is about, whatever its name", () => {
    const session = vi.fn();
    for (const flow of ["nightly-errors", "123"]) {
      openChat(`flow:/projects/my shop&co\n${flow}\nrun-1`, session);
      const [path, search] = window.location.hash.slice(1).split("?");
      expect([path, parseSearch(search)]).toEqual(["/workflow", { flow, project: "/projects/my shop&co" }]);
    }
    expect(session).not.toHaveBeenCalled();
  });

  it("opens a mockup beside a conversation", () => {
    openChat("mockup:m1", show);
    expect([window.location.hash, openArtifact.mock.calls]).toEqual(["#/sessions", [["m1"]]]);
    window.location.hash = "#/rozmowa";
    openChat("mockup:m1", show);
    expect(window.location.hash).toBe("#/rozmowa");
  });
});

it("a terminal on screen counts as seen, and still has the card with its question", () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  const change = vi.fn();
  const off = onScreenChange(change);
  const leave = watchVisibleTerminal(document.createElement("div"), "app-1");
  expect([[...visibleTerminals()], [...visibleChats()]]).toEqual([["app-1"], []]);
  leave();
  expect([visibleTerminals().size, change.mock.calls.length]).toEqual([0, 2]);
  off();
});
