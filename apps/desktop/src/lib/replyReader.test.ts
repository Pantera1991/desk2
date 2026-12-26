import { describe, expect, it } from "vitest";
import { ReplyReader } from "./replyReader";
import { LiveReply, type LookItem } from "./screenLive";

const whole = '{"actions":[{"type":"click","id":1},{"type":"type","text":"a, ] } \\" b"}],"done":true,"say":"Gotowe."}';
const read = (text: string) => {
  const r = new ReplyReader("actions");
  r.end(text);
  return r;
};

describe("ReplyReader", () => {
  it.each([whole, ` \n${whole}\n `, "```json\n" + whole + "\n```", "```\n" + whole + "\n```"])("reads the same letter by letter as at once: %#", (text) => {
    const slow = new ReplyReader("actions");
    const seen: number[] = [];
    for (let i = 1; i <= text.length; i++) {
      slow.feed(text.slice(0, i));
      expect(slow.broken).toBe(false);
      seen.push(slow.items.length);
    }
    slow.end(text);
    expect(slow.items).toEqual(JSON.parse(whole).actions);
    expect({ ...slow.fields }).toEqual({ done: true, say: "Gotowe." });
    expect(slow.order).toEqual(["actions", "done", "say"]);
    expect(slow.broken).toBe(false);
    // The first one was there long before the end.
    expect(seen.indexOf(1)).toBeLessThan(text.length - 40);
  });

  it("does not hand over a thing before what follows it tells that it is whole", () => {
    const r = new ReplyReader("actions");
    r.feed('{"actions":[{"type":"key","key":"return"}');
    expect(r.items).toEqual([]);
    r.feed('{"actions":[{"type":"key","key":"return"},');
    expect(r.items).toHaveLength(1);
  });

  it.each([
    ["prose before", `Oto plan: ${whole}`],
    ["prose after", `${whole} Mam nadzieję`],
    ["two objects", `${whole}${whole}`],
    ["the same name twice", '{"actions":[],"done":true,"done":false}'],
    ["a list", "[1,2]"],
    ["cut short", whole.slice(0, -5)],
    ["cut in the list", '{"actions":[{"type":"click","id":1},'],
    ["a comma too many", '{"actions":[{"type":"click","id":1},],"done":true}'],
    ["two things without a comma", '{"actions":[{"type":"click","id":1} {"type":"click","id":2}]}'],
    ["single quotes", "{'actions':[]}"],
    ["an open fence", "```json\n" + whole],
  ])("is broken by %s", (_, text) => expect(read(text).broken).toBe(true));

  it("is broken when what it has read changes afterwards, and stays so", () => {
    const r = new ReplyReader("actions");
    r.feed('{"actions":[{"type":"click","id":1},');
    r.feed('{"actions":[{"type":"click","id":2},{"type":"click","id":3},');
    expect(r.broken).toBe(true);
    expect(r.items).toHaveLength(1);
    r.end(whole);
    expect(r.items).toHaveLength(1);
  });

  it("a name such as __proto__ is only a name", () => {
    const r = read('{"__proto__":{"done":true},"actions":[]}');
    expect(r.fields.done).toBeUndefined();
  });
});

describe("LiveReply", () => {
  const screen = { width: 1000, height: 500, screenWidth: 1000, screenHeight: 500 };
  const list: LookItem[] = [
    { role: "button", name: "Zapisz", state: "", x: 10, y: 10, w: 40, h: 20 },
    { role: "field", name: "Temat", state: "empty", x: 10, y: 50, w: 200, h: 20 },
  ];
  const reply = (actions: unknown[], rest: object = { done: true, say: "" }) => {
    const r = new LiveReply(screen, list);
    r.end(JSON.stringify({ actions, ...rest }));
    return r;
  };

  it("hands over steps by name, by number and as they were before", () => {
    const r = reply([{ type: "click", on: "Dodaj" }, { type: "click", id: 1 }, { type: "key", key: "return" }]);
    expect(r.steps.map((s) => [s.action.type, s.named?.name, s.item?.name])).toEqual([["click", "Dodaj", undefined], ["click", undefined, "Zapisz"], ["key", undefined, undefined]]);
    expect(r.done).toBe(true);
  });
  it("a text for a field is a click into it and the text", () => {
    const r = reply([{ type: "type", on: "Temat", text: "Obiad" }]);
    expect(r.steps.map((s) => s.action.type)).toEqual(["click", "type"]);
    expect(r.steps[0].named).toEqual({ name: "Temat", role: "field" });
  });
  it.each([
    [{ type: "click", on: "" }, /on is empty/],
    [{ type: "click", on: "Zapisz\nUsuń" }, /control characters/],
    [{ type: "click", on: 5 }, /must be text/],
    [{ type: "click", on: "Zapisz", kind: "window" }, /unknown kind/],
    [{ type: "click", id: 7 }, /no element 7/],
    [{ type: "type", on: "Temat", text: "a\nb" }, /control characters/],
    [{ type: "run", command: "ls" }, /unknown action/],
  ])("refuses %j, and everything after it", (bad, why) => {
    const r = reply([{ type: "click", id: 1 }, bad, { type: "click", id: 1 }]);
    expect(r.rejected[0]).toMatch(why);
    expect(r.steps).toHaveLength(1);
    expect(r.spoiled).toBe(true);
    expect(r.done).toBe(false);
  });
  it("names count only when a list went to the agent", () => {
    const r = new LiveReply(screen);
    r.end('{"actions":[{"type":"click","on":"Zapisz"}],"done":true}');
    expect(r.rejected).toHaveLength(1);
  });
  it("tells what was said before the plan from what was said after it", () => {
    expect(reply([], { say: "Już." }).saidFirst).toBe(false);
    const r = new LiveReply(screen, list);
    r.feed('{"say":"Otwieram","actions":[');
    expect([r.say, r.saidFirst]).toEqual(["Otwieram", true]);
  });
});
