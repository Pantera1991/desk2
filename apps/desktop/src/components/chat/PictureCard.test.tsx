// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Artifact } from "@desk2/protocol";
import { answerParts } from "@/lib/answerParts";
import { api } from "@/lib/api";
import type { AgentTurn, ToolBlock } from "@/lib/chatModel";
import { phoneTurns } from "@/phone/phoneChat";
import { setPrefs } from "@/state/prefs";
import { AnswerParts } from "./AnswerParts";
import { ChatCardProvider, useChatCardEnv } from "./cards/ChatCardContext";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tr = (text: string) => text;
const ANSWER = '{"picture":"p1","version":1,"name":"Czerwony latawiec","shape":"4:3","from":"Google (Antigravity)","leftInChat":4,"next":"x"}';
const step = (more: Partial<ToolBlock> = {}): ToolBlock =>
  ({ kind: "tool", id: "t", name: "mcp__desk__make_picture", input: '{"description":"Latawiec","shape":"4:3"}', status: "ok", output: ANSWER, ...more });
const parts = (block: ToolBlock, running = false) => answerParts([block], { view: "normal", root: "/p", running, tr });
const artifact = { id: "p1", name: "Czerwony latawiec", project: "/p", kind: "other", versions: [], trashed: null } as unknown as Artifact;

describe("the step that makes a picture", () => {
  it("is a picture in the answer, whichever agent asked for it", () => {
    const made = { kind: "picture", shape: "4:3", drawing: false, picture: { id: "p1", version: 1, name: "Czerwony latawiec", from: "Google (Antigravity)", left: 4 } };
    expect(parts(step())).toMatchObject([made]);
    // Codex calls the tool from a script and wraps the answer in other JSON.
    const codex = step({ name: "exec", input: 'await tools.mcp__desk__make_picture({description:"x", shape: "4:3"})', output: `Output:\n${JSON.stringify([{ type: "text", text: ANSWER }])}` });
    expect(parts(codex)).toMatchObject([made]);
    expect(parts(step({ name: "exec", input: "ls" }))[0].kind).not.toBe("picture");
  });

  it("tells that it is drawn, that it was stopped, and why there is none", () => {
    const running = step({ status: "running", output: undefined });
    expect(parts(running, true)).toMatchObject([{ kind: "picture", shape: "4:3", drawing: true, picture: null }]);
    expect(parts(running)).toMatchObject([{ drawing: false, said: "Przerwano rysowanie obrazka." }]);
    expect(parts(step({ status: "error", output: "Error: Limit Google się skończył.\nDraw a card." }))).toMatchObject([{ said: "Limit Google się skończył." }]);
  });

  it("goes to the phone in the same three states", () => {
    const sent = (block: ToolBlock, running = false) => {
      const turn: AgentTurn = { id: "a", role: "agent", blocks: [block], running, interrupted: false, at: 1, endedAt: 2, error: null };
      return phoneTurns([turn], tr)[0].blocks;
    };
    expect(sent(step())).toEqual([{ kind: "picture", state: "made", shape: "4:3", id: "p1", name: "Czerwony latawiec", from: "Google (Antigravity)", left: 4 }]);
    expect(sent(step({ status: "running", output: undefined }), true)).toEqual([{ kind: "picture", state: "drawing", shape: "4:3" }]);
    expect(sent(step({ status: "error", output: "Nie.\nx" }))).toEqual([{ kind: "picture", state: "failed", shape: "4:3", text: "Nie." }]);
  });
});

describe("the picture in a conversation", () => {
  let host: HTMLDivElement;
  let root: Root;
  const send = vi.fn();
  const view = vi.spyOn(api, "pictureView");
  const save = vi.spyOn(api, "pictureSave");
  const text = () => host.textContent ?? "";
  const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === name || b.textContent === name);
  const click = (name: string) => act(async () => { button(name)!.click(); });

  function Chat({ block, running, folder }: { block: ToolBlock; running: boolean; folder: string }) {
    const env = useChatCardEnv();
    return <ChatCardProvider value={{ ...env, sendMessage: send }}><AnswerParts chatId="c" turnId="a" blocks={[block]} view="normal" root={folder} running={running} /></ChatCardProvider>;
  }
  let client: QueryClient;
  const draw = (block: ToolBlock, running = false, folder = "/p") =>
    act(async () => root.render(<QueryClientProvider client={client}><Chat block={block} running={running} folder={folder} /></QueryClientProvider>));
  const until = (check: () => void) => vi.waitFor(async () => { await act(async () => {}); check(); });

  beforeEach(() => {
    setPrefs({ lang: "pl" });
    client = new QueryClient();
    vi.spyOn(api, "artifactList").mockResolvedValue([artifact]);
    view.mockReset().mockResolvedValue("data:image/jpeg;base64,AAAA");
    save.mockReset().mockResolvedValue("obrazki/latawiec.png");
    send.mockReset();
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("has its place before it is there, so nothing moves when it comes", async () => {
    await draw(step({ status: "running", output: undefined }), true);
    expect(text()).toContain("Rysuje obrazek");
    const place = () => (host.querySelector(".cx-picture-box") as HTMLElement).style.getPropertyValue("--cx-ratio");
    const before = place();
    expect(Number(before)).toBeCloseTo(4 / 3);
    await draw(step());
    expect(place()).toBe(before);
    await until(() => expect(host.querySelector("img")?.getAttribute("src")).toBe("data:image/jpeg;base64,AAAA"));
    expect(host.querySelector("img")?.alt).toBe("Czerwony latawiec");
    expect(text()).toContain("Google (Antigravity)");
  });

  it("is saved in the project once, and another is asked for in words", async () => {
    await draw(step());
    await until(() => expect(button("Zapisz w projekcie")).toBeDefined());
    await click("Zapisz w projekcie");
    expect(save).toHaveBeenCalledExactlyOnceWith("p1", 1, "/p");
    expect(text()).toContain("Zapisano: obrazki/latawiec.png");
    expect(button("Zapisz w projekcie")).toBeUndefined();
    await click("Zrób inny");
    expect(send).toHaveBeenCalledExactlyOnceWith("Zrób inny obrazek zamiast „Czerwony latawiec”.");
  });

  it("says what went wrong and offers only what can be done", async () => {
    save.mockRejectedValue("Brak miejsca na dysku.");
    await draw(step({ output: ANSWER.replace('"leftInChat":4', '"leftInChat":0') }));
    await until(() => expect(button("Zapisz w projekcie")).toBeDefined());
    expect(button("Zrób inny")!.disabled).toBe(true);
    await click("Zapisz w projekcie");
    expect(text()).toContain("Brak miejsca na dysku.");
    expect(button("Zapisz w projekcie")).toBeDefined();
    view.mockRejectedValue("gone");
    // Outside a project there is nowhere to save it; this version was deleted.
    await draw(step({ output: ANSWER.replace('"version":1', '"version":2') }), false, "");
    await until(() => expect(text()).toContain("Tego obrazka nie ma już w Desku."));
    expect(button("Zapisz w projekcie")).toBeUndefined();
    await draw(step({ status: "error", output: "Limit Google się skończył.\nDraw a card." }));
    expect(text()).toBe("Limit Google się skończył.");
  });
});
