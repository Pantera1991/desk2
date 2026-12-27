// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sessionTileViews } from "./chatUi";
import { keepDraft, readDraft, registerComposer } from "./composerDrafts";
import { putInPrompt } from "./sessionPrompt";
import { tileChatId } from "./tileChat";

describe("M-30: text for a session lands where its person writes", () => {
  const paste = vi.fn(async (_slug: string, _text: string) => {});
  const claude = (slug: string) => ({ slug, agent: "claude" });
  beforeEach(() => { localStorage.clear(); paste.mockReset(); });

  it("goes to the message field of a chat, also when the chat is not on the screen", async () => {
    sessionTileViews.set("a", "chat");
    keepDraft(tileChatId("a"), { text: "Sprawdź to:", attachments: [] });
    await putInPrompt(claude("a"), "a.ts:4", {}, paste);
    expect(readDraft(tileChatId("a")).text).toBe("Sprawdź to:\n\na.ts:4");
    expect(paste).not.toHaveBeenCalled();
  });

  it("is given to the open composer, which would write over the saved draft", async () => {
    sessionTileViews.set("b", "chat");
    let field = "piszę";
    const off = registerComposer(tileChatId("b"), (edit) => { field = edit(field); });
    await putInPrompt(claude("b"), "@a.ts ", {}, paste, " ");
    expect(field).toBe("piszę @a.ts ");
    off();
    await putInPrompt(claude("b"), "x", {}, paste);
    expect(field).toBe("piszę @a.ts ");
  });

  it("goes to the terminal only when the session shows it", async () => {
    sessionTileViews.set("c", "term");
    await putInPrompt(claude("c"), "a.ts:4", {}, paste);
    expect(paste).toHaveBeenCalledWith("c", "a.ts:4");
    expect(readDraft(tileChatId("c")).text).toBe("");
  });

  it("fails when the text did not get there", async () => {
    sessionTileViews.set("d", "chat");
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => { throw new Error("quota"); } });
    await expect(putInPrompt(claude("d"), "a.ts:4", {}, paste)).rejects.toThrow();
    vi.unstubAllGlobals();
  });
});
