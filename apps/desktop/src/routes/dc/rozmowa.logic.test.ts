import { afterEach, describe, expect, it, vi } from "vitest";
import { Component, type RozmowaProps } from "./rozmowa.logic";

function makeProps(over: Partial<RozmowaProps> = {}): RozmowaProps {
  return {
    threads: [],
    activeId: "",
    rows: [],
    saved: [],
    actions: {
      newChat: vi.fn(),
      newTempChat: vi.fn(),
      keepTemp: vi.fn(),
      openHandoff: vi.fn(),
      pick: vi.fn(),
      closeTab: vi.fn(),
      open: vi.fn(),
      remove: vi.fn(),
      save: vi.fn(),
      openSaved: vi.fn(),
      renameSaved: vi.fn(),
      removeSaved: vi.fn(),
      pinActive: vi.fn(),
      isPinned: false,
      resumeInTile: vi.fn(),
      canResume: false,
    },
    tr: (t) => t,
    toast: vi.fn(),
    ...over,
  };
}

function keyEv(over: Partial<KeyboardEvent>): KeyboardEvent {
  return {
    key: "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    defaultPrevented: false,
    isComposing: false,
    preventDefault: vi.fn(),
    ...over,
  } as unknown as KeyboardEvent;
}

describe("rozmowa.logic shortcut registry integration", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses the shared chat binding instead of hardcoded Cmd+R", () => {
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    const newChat = vi.fn();
    const base = makeProps({ keys: { chat: "⌘⌥N" } });
    base.actions.newChat = newChat;
    const c = new Component(base);
    const vals = c.renderVals() as {
      chatKey: string;
      keys: (e: KeyboardEvent) => void;
    };

    expect(vals.chatKey).toBe("⌘⌥N");

    vals.keys(keyEv({ metaKey: true, key: "r" }));
    expect(newChat).not.toHaveBeenCalled();

    vals.keys(keyEv({ metaKey: true, altKey: true, key: "˜", code: "KeyN" }));
    expect(newChat).toHaveBeenCalledTimes(1);
  });

  it("still matches default Cmd+R when chat is not overridden", () => {
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    const newChat = vi.fn();
    const base = makeProps({ keys: {} });
    base.actions.newChat = newChat;
    const c = new Component(base);
    const vals = c.renderVals() as {
      chatKey: string;
      keys: (e: KeyboardEvent) => void;
    };

    expect(vals.chatKey).toBe("⌘R");
    vals.keys(keyEv({ metaKey: true, key: "r" }));
    expect(newChat).toHaveBeenCalledTimes(1);
  });
});

describe("the list of conversations", () => {
  const row = (over: Partial<RozmowaProps["rows"][number]>): RozmowaProps["rows"][number] => ({
    id: "c1", title: "Plan urlopu", projectName: "", sessionId: "s1", at: 1, open: false, temporary: false, time: "12:00", group: "today", status: "", unread: false, ...over,
  });
  interface Shown { id: string; title: string; temporary: boolean; canSave: boolean; canRemove: boolean; status: string; stateText: string; icon: string; unread: boolean; showDot: boolean; pick: () => void; save: () => void; remove: () => void }
  interface LiveItem { isLive: true; id: string; open: boolean; count: number; holds: boolean; hasUnreadClosed: boolean; unreadText: string; toggle: () => void; kids: { id: string; title: string; meta: string; more: boolean; unread: boolean; active: boolean }[] }
  interface Vals {
    waiting: Shown[];
    hasWaiting: boolean;
    waitingCount: number;
    groups: { label: string; rows: Shown[]; items: (Shown | LiveItem)[] }[];
    saved: { status: string; stateText: string; unread: boolean; showDot: boolean }[];
    hasSaved: boolean;
    noList: boolean;
    noConversations: boolean;
    noResults: boolean;
    foundText: string;
    search: (e: { target: { value: string } }) => void;
    clearSearch: () => void;
  }
  const vals = (c: Component) => {
    const v = c.renderVals() as unknown as Vals;
    return { ...v, list: v.groups.flatMap((g) => g.rows) };
  };

  it("says when a conversation wakes by itself", () => {
    const at = new Date();
    at.setHours(20, 5, 0, 0);
    const [shown] = vals(new Component(makeProps({ rows: [row({ status: "wakes", wakesAt: at.getTime() })] }))).list;
    expect([shown.status, shown.stateText, !!shown.icon]).toEqual(["wakes", "obudzi się o 20:05", true]);
  });

  it("puts the conversations under their days, newest first, without empty days or empty Saved", () => {
    const rows = [row({ id: "a", title: "A", at: 4 }), row({ id: "b", title: "B", sessionId: "s2", at: 3 }), row({ id: "c", title: "C", sessionId: "s3", group: "week", at: 2 }), row({ id: "d", title: "D", sessionId: "s4", group: "older", at: 1 })];
    const v = vals(new Component(makeProps({ rows })));
    expect(v.groups.map((g) => [g.label, g.rows.map((r) => r.title)])).toEqual([["Dzisiaj", ["A", "B"]], ["Ostatnie 7 dni", ["C"]], ["Starsze", ["D"]]]);
    expect(v.hasSaved).toBe(false);
    expect(vals(new Component(makeProps({ rows: [row({ group: "yesterday" })] }))).groups.map((g) => g.label)).toEqual(["Wczoraj"]);
    const none = vals(new Component(makeProps()));
    expect([none.groups, none.noList, none.noConversations, none.noResults]).toEqual([[], true, true, false]);
  });

  it("drops a day that the search or the saved list empties, and searches inside preview", () => {
    const rows = [row({ preview: "Paragon bez NIP nie wystarczy" }), row({ id: "c2", title: "Faktura", sessionId: "s2", group: "older" })];
    const c = new Component(makeProps({ rows }));
    vals(c).search({ target: { value: "faktura" } });
    expect(vals(c).groups.map((g) => g.label)).toEqual(["Starsze"]);
    expect(vals(c).foundText).toBe("Znaleziono 1 rozmowę");
    vals(c).search({ target: { value: "paragon" } });
    expect(vals(c).groups.map((g) => g.label)).toEqual(["Dzisiaj"]);
    vals(c).search({ target: { value: "rower" } });
    expect([vals(c).noResults, vals(c).noConversations]).toEqual([true, false]);
    expect(vals(new Component(makeProps({ rows, saved: [{ id: "s2", name: "Faktura", description: "" }] }))).groups.map((g) => g.label)).toEqual(["Dzisiaj"]);
  });

  it("moves waiting conversations to the top section, keeps unread dot without finished status, and counts waiting", () => {
    const rows = [
      row({ id: "c1", status: "working", at: 5 }),
      row({ id: "c2", sessionId: "s2", status: "waiting", unread: true, now: "Nadpisać plik?", at: 4 }),
      row({ id: "c3", sessionId: "s3", status: "error", at: 3 }),
      row({ id: "c4", sessionId: "s4", status: "", unread: true, at: 2 }),
      row({ id: "c5", sessionId: "s5", at: 1 }),
    ];
    const v = vals(new Component(makeProps({ rows })));
    expect(v.hasWaiting).toBe(true);
    expect(v.waitingCount).toBe(1);
    expect(v.waiting.map((r) => [r.id, r.status, r.stateText])).toEqual([["c2", "waiting", "czeka na Ciebie"]]);
    expect(v.list.map((r) => [r.id, r.status, r.unread, r.showDot])).toEqual([
      ["c1", "working", false, false],
      ["c3", "error", false, false],
      ["c4", "", true, true],
      ["c5", "", false, false],
    ]);
    const { saved, hasSaved } = vals(new Component(makeProps({ rows, saved: [{ id: "s4", name: "Urlop", description: "" }, { id: "gone", name: "Stara", description: "" }] })));
    expect(hasSaved).toBe(true);
    expect(saved.map((p) => [p.status, p.unread, p.showDot])).toEqual([["", true, true], ["", false, false]]);
  });

  it("groups same-day Ekran na żywo conversations into a foldable branch and searches their commands", () => {
    const rows = [
      row({ id: "l1", title: "Ekran na żywo", screenLive: true, liveCommand: "Otwórz Brave i znajdź lot", liveDurationMs: 360_000, liveActions: 14, at: 300, dayKey: "2026-12-29", clockTime: "17:52", unread: true }),
      row({ id: "l2", title: "Ekran na żywo", screenLive: true, liveCommand: "", liveDurationMs: 4_000, liveActions: 0, at: 200, dayKey: "2026-12-29", clockTime: "15:42" }),
      row({ id: "l3", title: "Ekran na żywo", screenLive: true, at: 100, dayKey: "2026-12-29", clockTime: "15:40" }),
    ];
    const c = new Component(makeProps({ rows, activeId: "l1" }));
    const first = vals(c);
    const live = first.groups[0].items[0] as LiveItem;
    expect(live.isLive).toBe(true);
    expect([live.open, live.count, live.holds, live.hasUnreadClosed, live.unreadText]).toEqual([false, 3, true, true, "1 nowa"]);
    live.toggle();
    const opened = vals(c).groups[0].items[0] as LiveItem;
    expect(opened.open).toBe(true);
    expect(opened.kids.map((k) => [k.title, k.meta, k.more])).toEqual([
      ["Otwórz Brave i znajdź lot", "17:52 · 6 min · 14 czynności", true],
      ["Bez polecenia", "15:42 · zakończona od razu", true],
      ["Bez polecenia", "15:40", false],
    ]);
    vals(c).search({ target: { value: "brave" } });
    const filtered = vals(c).groups[0].items[0] as LiveItem;
    expect(filtered.open).toBe(true);
    expect(filtered.kids.map((k) => k.id)).toEqual(["l1"]);
    expect(vals(c).foundText).toBe("Znaleziono 1 rozmowę");
  });

  it("shows open and closed conversations and opens, saves or removes the one that was clicked", () => {
    const props = makeProps({ rows: [row({ id: "c2", title: "", sessionId: null, open: true, at: 2 }), row({ at: 1 })], activeId: "c2" });
    const { list } = vals(new Component(props));
    expect(list.map((r) => [r.title, r.canSave, r.canRemove])).toEqual([["Nowa rozmowa", false, true], ["Plan urlopu", true, true]]);
    list[1].pick();
    list[1].save();
    list[1].remove();
    for (const fn of [props.actions.open, props.actions.save, props.actions.remove]) expect(fn).toHaveBeenCalledWith("c1");
  });

  it("shows a saved conversation only under its saved name", () => {
    const c = new Component(makeProps({ rows: [row({}), row({ id: "c2", title: "Inna", sessionId: "s2" })], saved: [{ id: "s1", name: "Urlop", description: "" }] }));
    expect(vals(c).list.map((r) => r.title)).toEqual(["Inna"]);
  });

  it("does not offer to delete a conversation that belongs to the terminal", () => {
    const c = new Component(makeProps({ rows: [row({ id: "session:s1" })] }));
    expect(vals(c).list[0].canRemove).toBe(false);
  });

  it("marks a temporary conversation and keeps it out of search", () => {
    const c = new Component(makeProps({ rows: [row({ title: "sekretny pomysł", temporary: true, open: true })] }));
    expect(vals(c).list).toMatchObject([{ title: "sekretny pomysł", temporary: true, canSave: false, canRemove: false }]);
    vals(c).search({ target: { value: "sekretny" } });
    expect(vals(c).list).toHaveLength(0);
  });
});
