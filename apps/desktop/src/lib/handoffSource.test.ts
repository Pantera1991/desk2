import { describe, expect, it } from "vitest";
import { resolveHandoffSource, type HandoffSourceContext } from "./handoffSource";

const baseCtx: HandoffSourceContext = {
  sessions: [{ slug: "sklep-claude-1" }],
  hiddenSessions: [{ slug: "sklep-claude-hidden" }],
  slept: [{ slug: "sklep-claude-slept" }],
  looseThreadIds: ["chat-open-1"],
  looseRecordIds: ["chat-kept-2"],
};

describe("resolveHandoffSource (N-1)", () => {
  it("resolves a Sesje tile chat id (seschat: and legacy tile:) to that exact session", () => {
    expect(resolveHandoffSource("seschat:sklep-claude-1", baseCtx)).toEqual({
      kind: "session",
      slug: "sklep-claude-1",
    });
    expect(resolveHandoffSource("tile:sklep-claude-1", baseCtx)).toEqual({
      kind: "session",
      slug: "sklep-claude-1",
    });
  });

  it("resolves sleeping, hidden, and direct terminal session slugs", () => {
    expect(resolveHandoffSource("seschat:sklep-claude-slept", baseCtx)).toEqual({
      kind: "session",
      slug: "sklep-claude-slept",
    });
    expect(resolveHandoffSource("seschat:sklep-claude-hidden", baseCtx)).toEqual({
      kind: "hiddenSession",
      slug: "sklep-claude-hidden",
    });
    expect(resolveHandoffSource("sklep-claude-1", baseCtx)).toEqual({
      kind: "session",
      slug: "sklep-claude-1",
    });
  });

  it("resolves an open or kept loose conversation in Rozmowy to its exact id", () => {
    expect(resolveHandoffSource("chat-open-1", baseCtx)).toEqual({
      kind: "loose",
      id: "chat-open-1",
    });
    expect(resolveHandoffSource("chat-kept-2", baseCtx)).toEqual({
      kind: "loose",
      id: "chat-kept-2",
    });
  });

  it("returns null instead of opening an unrelated conversation when the source is gone", () => {
    expect(resolveHandoffSource("seschat:closed-session", baseCtx)).toBeNull();
    expect(resolveHandoffSource("chat-deleted", baseCtx)).toBeNull();
    expect(resolveHandoffSource("", baseCtx)).toBeNull();
    expect(resolveHandoffSource(null, baseCtx)).toBeNull();
  });
});
