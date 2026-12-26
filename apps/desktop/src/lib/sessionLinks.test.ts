import { describe, expect, it } from "vitest";
import type { SessionInfo } from "@desk2/protocol";
import type { ClosedRecord } from "./closedProjects";
import { chatStart, closedHolders, sessionTarget, splitSlugs } from "./sessionLinks";

const SLUG = "desk2-claude3-6281feec";
const found = (text: string) => splitSlugs(text).flatMap((part) => (part.slug ? [part.text] : []));

describe("slugs in a text", () => {
  it("cuts them out and keeps the rest as it was", () => {
    expect(splitSlugs(`Zleciłem sesji (${SLUG}, Opus).`)).toEqual([
      { slug: false, text: "Zleciłem sesji (" }, { slug: true, text: SLUG }, { slug: false, text: ", Opus)." },
    ]);
  });

  it("takes the slug of a first terminal, one with an account and two in a row", () => {
    expect(found("desk2-c37ce245, crm-claude2-work-0a1b2c3d desk2-codex1-ffffffff.")).toEqual(["desk2-c37ce245", "crm-claude2-work-0a1b2c3d", "desk2-codex1-ffffffff"]);
  });

  it.each([
    `/Users/a/state/${SLUG}`,
    `${SLUG}/plik`,
    `C:\\state\\${SLUG}`,
    `${SLUG}.json`,
    `.${SLUG}`,
    `x${SLUG}0`,
    `${SLUG}-old`,
    `Ź${SLUG}`,
    "22c3c322-7423-45f8-bd65-47dbbdf8bca7",
    "desk2-claude3",
    "DESK2-6281FEEC",
  ])("leaves %s alone", (text) => {
    expect(found(text)).toEqual([]);
  });
});

describe("where the mention of a session leads", () => {
  const open = { since: 100, title: "Nowa" };
  const older = { since: 10, title: "Stara", conversation: "c-old" };
  const newer = { since: 50, title: "Średnia", conversation: "c-mid" };

  it("leads to the open session of that slug", () => {
    expect(sessionTarget(200, open, [older])).toEqual({ kind: "open", title: "Nowa" });
  });

  it("does not take a later session with a used slug for the one that was meant", () => {
    expect(sessionTarget(60, open, [older, newer])).toEqual({ kind: "closed", title: "Średnia", conversation: "c-mid" });
    expect(sessionTarget(20, open, [newer, older])).toEqual({ kind: "closed", title: "Stara", conversation: "c-old" });
    expect(sessionTarget(20, open, [newer])).toBeNull();
  });

  it("leads nowhere when nothing is known", () => {
    expect(sessionTarget(200, null, [])).toBeNull();
  });
});

describe("what is kept of a closed session", () => {
  const chat = (sessionId: string | null, createdAt: number, first?: number, title = "") =>
    JSON.stringify({ meta: { title, createdAt }, sessionId, turns: first ? [{ at: first }] : [] });
  const info = (more: Partial<SessionInfo> = {}): SessionInfo => ({ slug: SLUG, path: "/p", agent: "claude", instance: 3, born: 500, ...more });
  const record = (session: Partial<ClosedRecord["sessions"][number]>): ClosedRecord => ({
    id: "r", at: 900, kind: "session", name: "x", path: "/p", layout: {},
    sessions: [{ info: info(), title: "Instalacja", manager: false, view: "chat", children: [], chat: chat("c1", 500), queue: [], ...session }],
  });

  it("is in the records of what the person closed, also for a terminal", () => {
    expect(closedHolders(SLUG, [record({})], null)).toEqual([{ since: 500, title: "Instalacja", conversation: "c1" }]);
    expect(closedHolders(SLUG, [record({ chat: null, info: info({ sessionId: "c2" }) })], null)).toEqual([{ since: 500, title: "Instalacja", conversation: "c2" }]);
    expect(closedHolders("desk2-c37ce245", [record({})], null)).toEqual([]);
    expect(closedHolders(SLUG, [record({ chat: null })], null)).toEqual([]);
  });

  it("is in the chat Desk kept of a session an agent closed, without the words every task starts with", () => {
    expect(closedHolders(SLUG, [], chat("c3", 800, 700, "Zadanie od sesji głównej: Instalacja"))).toEqual([{ since: 700, title: "Instalacja", conversation: "c3" }]);
    expect(closedHolders(SLUG, [], chat(null, 800))).toEqual([]);
    expect(closedHolders(SLUG, [], "{")).toEqual([]);
  });

  it("gives a title to none when the record has only the name of the agent", () => {
    expect(closedHolders(SLUG, [record({ title: "Claude Code #4" })], null)[0]?.title).toBe("");
  });

  it("knows since when a conversation goes on", () => {
    expect(chatStart(chat("c", 800, 700))).toBe(700);
    expect(chatStart(chat("c", 800))).toBe(800);
    expect(chatStart(null)).toBeUndefined();
  });

  it("keeps the user's custom title from closedRecords over pastTiles for the same conversation", () => {
    const holders = closedHolders(
      SLUG,
      [record({ info: info({ born: 400 }), title: "Własny tytuł", chat: chat("c1", 500, 600, "Surowy tytuł") })],
      null,
      [{ slug: SLUG, conversation: "c1", title: "Surowy tytuł", since: 500 }],
    );
    expect(holders).toEqual([{ conversation: "c1", title: "Własny tytuł", since: 400 }]);
    expect(sessionTarget(700, null, holders)).toEqual({ kind: "closed", title: "Własny tytuł", conversation: "c1" });
  });
});
