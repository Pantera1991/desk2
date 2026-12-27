// @vitest-environment happy-dom
import { beforeAll, describe, expect, it, vi } from "vitest";
import { makeTr } from "@/i18n/tpl";
import { emptyChat, type Turn } from "@/lib/chatModel";
import type { PickedAttachment } from "@/lib/chatStore";
import type { QueuedMessage } from "@/lib/messageQueue";
import { updateNote } from "@/lib/updateNote";
import { setPrefs } from "@/state/prefs";
import { Component, type ChatPaneProps } from "./chat.logic";

type Vals = { draft: string; attachments: { path: string }[]; send: () => void; typeDraft: (e: unknown) => void; composerKey: (e: unknown) => void };
const image = (path: string): PickedAttachment => ({ path, external: true, image: "aGVq" });
const waiting = (id: string, patch: Partial<QueuedMessage> = {}): QueuedMessage => ({ id, text: id, attachments: [], mode: "during", ...patch });

let n = 0;
function composer(sent: (string | [string, string[]])[] = [], queued: QueuedMessage[] = []) {
  let items = queued;
  const queue = {
    subscribe: () => () => {},
    list: () => items,
    release: vi.fn(async () => true),
    take: vi.fn((_: string, id: string) => {
      const item = items.find((m) => m.id === id);
      items = items.filter((m) => m !== item);
      return item;
    }),
  };
  const actions = {
    send: vi.fn(), enqueue: vi.fn(), interrupt: vi.fn(), answer: vi.fn(), configure: vi.fn(() => true), setFolder: vi.fn(),
    pickFiles: vi.fn(async () => []), openFolder: vi.fn(), workflow: vi.fn(), queue,
  } as unknown as ChatPaneProps["actions"];
  const chat = emptyChat();
  chat.turns = sent.map((m, at): Turn => ({ id: `u${at}`, role: "user", at, text: typeof m === "string" ? m : m[0], attachments: typeof m === "string" ? [] : m[1] }));
  const logic = new Component({
    thread: { meta: { id: `recall-${++n}`, title: "", modelIdx: 0, effort: 2, perm: "ask", cwd: "/p", projectPath: "/p", projectName: "p", started: true, createdAt: 0, tile: null, mirror: false }, chat },
    files: [], skills: [], mcp: [], projects: [], cleanDir: "/empty", branch: null, tile: true, actions, tr: makeTr("pl"), lang: "pl", toast: vi.fn(),
  });
  const vals = () => logic.renderVals() as unknown as Vals;
  const type = (value: string) => vals().typeDraft({ target: { value } });
  /** True: the key was for the composer, not for the cursor. */
  const key = (name: string, mods = {}) => {
    const e = { key: name, preventDefault: vi.fn(), ...mods };
    vals().composerKey(e);
    return e.preventDefault.mock.calls.length > 0;
  };
  return { logic, chat, actions, queue, vals, type, key, draft: () => vals().draft };
}

beforeAll(() => setPrefs({ lang: "pl" }));

describe("the arrow up in an empty message", () => {
  it("goes back through sent messages, and down to the empty field", () => {
    const c = composer(["pierwsza", "druga", "druga", "trzecia"]);
    for (const text of ["trzecia", "druga", "pierwsza", "pierwsza"]) {
      expect(c.key("ArrowUp")).toBe(true);
      expect(c.draft()).toBe(text);
    }
    for (const text of ["druga", "trzecia", ""]) {
      expect(c.key("ArrowDown")).toBe(true);
      expect(c.draft()).toBe(text);
    }
    expect(c.key("ArrowDown")).toBe(false);
  });

  it("sends the changed text as a new message and starts from the newest again", () => {
    const c = composer(["pierwsza", "druga"]);
    c.key("ArrowUp");
    c.key("ArrowUp");
    c.type("pierwsza, poprawiona");
    c.key("Enter");
    expect(c.actions.send).toHaveBeenCalledWith("pierwsza, poprawiona", []);
    expect(c.chat.turns).toHaveLength(2);
    c.key("ArrowUp");
    expect(c.draft()).toBe("druga");
  });

  it("belongs to the cursor once there is a text of one's own", () => {
    const c = composer(["pierwsza", "druga"]);
    c.type("szkic");
    expect(c.key("ArrowUp")).toBe(false);
    c.type("");
    c.key("ArrowUp");
    c.type("druga!");
    expect(c.key("ArrowUp")).toBe(false);
    expect(c.key("ArrowDown")).toBe(false);
    expect(c.draft()).toBe("druga!");
  });

  it("belongs to the cursor inside a recalled text", () => {
    const c = composer(["pierwsza", "a\nb"]);
    const field = document.createElement("textarea");
    (c.logic as unknown as { field: HTMLTextAreaElement }).field = field;
    c.key("ArrowUp");
    field.value = c.draft();
    field.setSelectionRange(2, 2);
    expect(c.key("ArrowUp")).toBe(false);
    field.setSelectionRange(3, 3);
    expect(c.key("ArrowUp")).toBe(true);
    expect(c.draft()).toBe("pierwsza");
  });

  it("leaves shortcuts, attachments and a conversation without messages alone", () => {
    const c = composer(["pierwsza"]);
    for (const mod of ["shiftKey", "metaKey", "ctrlKey", "altKey"]) expect(c.key("ArrowUp", { [mod]: true }), mod).toBe(false);
    c.logic.setState({ attachments: { [c.logic.props.thread.meta.id]: [image("/p/new.png")] } });
    expect(c.key("ArrowUp")).toBe(false);
    expect(composer().key("ArrowUp")).toBe(false);
  });

  it("skips what Desk wrote to the agent", () => {
    const c = composer(["moja", updateNote({ version: "2.1.0" })]);
    c.key("ArrowUp");
    expect(c.draft()).toBe("moja");
  });
});

describe("the arrow up with messages that wait", () => {
  it("takes the newest one out of the queue", async () => {
    const c = composer(["wysłana"], [waiting("q1"), waiting("q2"), waiting("zapisana", { mode: "later" }), waiting("obok", { mode: "now", state: "running" })]);
    expect(c.key("ArrowUp")).toBe(true);
    await vi.waitFor(() => expect(c.draft()).toBe("q2"));
    expect(c.queue.list().map((m) => m.id)).toEqual(["q1", "zapisana", "obok"]);
    // It exists only in the field now, so another arrow must not replace it.
    expect(c.key("ArrowUp")).toBe(false);
    expect(c.draft()).toBe("q2");
  });

  it("changed with the pencil puts the cursor in the field, at its end", async () => {
    const c = composer([], [waiting("popraw koszyk")]);
    const field = document.body.appendChild(document.createElement("textarea"));
    (c.logic as unknown as { field: HTMLTextAreaElement }).field = field;
    c.type("już napisane");
    (c.vals() as unknown as { queueBar: { props: { onEdit: (m: QueuedMessage) => void } } }).queueBar.props.onEdit(waiting("popraw koszyk"));
    field.value = c.draft();
    expect(field.value).toBe("popraw koszyk\njuż napisane");
    expect(document.activeElement).toBe(field);
    field.setSelectionRange(0, 0);
    await vi.waitFor(() => expect([field.selectionStart, field.selectionEnd]).toEqual([13, 13]));
    field.remove();
  });

  it("does not take one the agent has just read", async () => {
    const c = composer(["wysłana"], [waiting("q1", { state: "sent" })]);
    c.queue.release.mockResolvedValue(false);
    c.key("ArrowUp");
    await vi.waitFor(() => expect(c.queue.release).toHaveBeenCalled());
    await Promise.resolve();
    expect(c.queue.take).not.toHaveBeenCalled();
    expect(c.draft()).toBe("");
  });
});

describe("attachments of a recalled message", () => {
  it("come back with the image that was sent", () => {
    const c = composer();
    const id = c.logic.props.thread.meta.id;
    c.logic.setState({ drafts: { [id]: "Popraw [Obraz #1]" }, attachments: { [id]: [image("/p/sent.png")] } });
    c.vals().send();
    c.chat.turns = [{ id: "u1", role: "user", at: 1, text: "Popraw [Obraz #1]", attachments: ["/p/sent.png"] }];
    c.key("ArrowUp");
    c.vals().send();
    expect(vi.mocked(c.actions.send).mock.calls[1]).toEqual(["Popraw [Obraz #1]", [image("/p/sent.png")]]);
    c.key("ArrowUp");
    c.key("ArrowDown");
    expect(c.vals().attachments).toEqual([]);
  });

  it("come back as files when Desk no longer has the image", () => {
    const c = composer([["Popraw [Obraz #1] teraz", ["/p/old.png", "/s/live/live-3.png", "obraz-1-1.png"]]]);
    c.key("ArrowUp");
    c.vals().send();
    expect(c.actions.send).toHaveBeenCalledWith("Popraw teraz", [{ path: "/p/old.png", external: true, image: null }]);
  });

  it("keeps arrow navigation working for an image-only message after restart or cache eviction", () => {
    const c = composer(["wcześniejsza", ["[Obraz #1]", ["/p/evicted.png"]]]);
    expect(c.key("ArrowUp")).toBe(true);
    expect(c.draft()).toBe("");
    expect(c.vals().attachments.map((a) => a.path)).toEqual(["/p/evicted.png"]);
    expect(c.key("ArrowUp")).toBe(true);
    expect(c.draft()).toBe("wcześniejsza");
    expect(c.key("ArrowDown")).toBe(true);
    expect(c.draft()).toBe("");
    expect(c.vals().attachments.map((a) => a.path)).toEqual(["/p/evicted.png"]);
    expect(c.key("ArrowDown")).toBe(true);
    expect(c.draft()).toBe("");
    expect(c.vals().attachments).toEqual([]);
  });
});
