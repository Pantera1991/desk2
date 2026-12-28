import { describe, expect, it, vi } from "vitest";
import type { ChatEvent } from "@desk2/protocol";
import { ChatStore, type ChatBackend, type CreateOptions } from "./chatStore";
import type { ChatRouteOptions, RouteDecision } from "./chatChoices";

const LIMIT = "You've hit your 5-hour limit · resets 6pm (Europe/Warsaw)";
const MINUTE = 60_000;
type Place = Pick<RouteDecision, "agent" | "accountId" | "model">;
const MAIN: Place = { agent: "claude", accountId: "claude-default", model: "sonnet" };
const SECOND: Place = { agent: "claude", accountId: "firma2", model: "sonnet" };
const AGY: Place = { agent: "agy", accountId: "agy-default", model: "gemini-4-neon" };

/** A Desk with these places in the order of Auto. `spent`: what the core knows to be used up. */
function desk(places: Place[], options: Partial<CreateOptions> = {}) {
  let now = 1_000_000;
  const spent = new Set<string>();
  const starts: string[] = [];
  const resolveAuto = vi.fn(async (_prompt: string, { excluded = [] }: ChatRouteOptions): Promise<RouteDecision> => {
    const free = places.find((p) => !spent.has(p.accountId) && !excluded.includes(`account:${p.accountId}`) && !excluded.includes(p.agent));
    if (!free) throw new Error("Auto: Brak dostępnego agenta: claude: konto claude-default, limit 5h wyczerpany do 23.12 18:00");
    return { ...free, effort: "", reason: "reguła", skipped: [] };
  });
  const limited = vi.fn(async (_agent: string, account: string) => (spent.has(account || "claude-default") ? "limit 5h" : null));
  const backend: ChatBackend = {
    start: vi.fn(async (...args: Parameters<ChatBackend["start"]>) => {
      starts.push(`${args[7]?.provider ?? args[1]}/${args[7]?.account ?? ""}/${args[3]}`);
      return undefined;
    }),
    send: vi.fn(async () => {}), interrupt: vi.fn(async () => {}), answer: vi.fn(async () => {}), close: vi.fn(async () => {}),
    resolveAuto, limited,
  };
  const store = new ChatStore(backend, () => now);
  const open = (id: string, more: Partial<CreateOptions> = {}) =>
    store.create({ id, cwd: "/p", projectPath: "/p", projectName: "p", perm: "yolo", ...options, ...more });
  const say = (id: string, ...events: Record<string, unknown>[]) => {
    for (const e of events) store.handleEvent({ chatId: id, ...e } as ChatEvent);
    store.flush();
  };
  const hitLimit = (id: string) => say(id, { type: "turn_start" }, { type: "text_delta", text: LIMIT }, { type: "error", message: LIMIT }, { type: "turn_end", sessionId: "s", interrupted: false });
  const answer = (id: string, text = "Gotowe") => say(id, { type: "turn_start" }, { type: "text_delta", text }, { type: "turn_end", sessionId: "s", interrupted: false });
  return { store, open, say, hitLimit, answer, starts, spent, resolveAuto, limited, backend, wait: (ms: number) => { now += ms; } };
}
const started = (starts: string[], n: number) => vi.waitFor(() => expect(starts).toHaveLength(n));
const settled = (store: ChatStore, id: string) => vi.waitFor(() => expect(store.get(id)!.chat.busy).toBe(false));

describe("Auto after a limit", () => {
  it("goes on to the next free account and then to the next agent", async () => {
    const d = desk([MAIN, SECOND, AGY], { autoModel: true });
    const id = d.open("c");
    await d.store.send(id, "zapisz rutynę");
    d.hitLimit(id);
    await started(d.starts, 2);
    d.hitLimit(id);
    await started(d.starts, 3);
    d.answer(id);
    expect(d.starts).toEqual(["claude/claude-default/sonnet", "claude/firma2/sonnet", "agy/agy-default/gemini-4-neon"]);
    expect(d.store.get(id)!.chat.error).toBeNull();
  });

  it("takes an account again once its limit is back, in the same conversation and without a restart", async () => {
    const d = desk([MAIN, AGY], { autoModel: true });
    const id = d.open("c");
    await d.store.send(id, "pierwsze");
    d.spent.add("claude-default");
    d.hitLimit(id);
    await started(d.starts, 2);
    d.answer(id);

    d.wait(60 * MINUTE);
    await d.store.send(id, "drugie");
    d.answer(id);
    expect(d.starts, "the limit still holds: nothing is moved").toHaveLength(2);

    d.spent.clear();
    await d.store.send(id, "trzecie");
    expect(d.starts.at(-1)).toBe("claude/claude-default/sonnet");
    expect(vi.mocked(d.backend.send).mock.calls.at(-1)![1], "the new agent hears what was said").toContain("Assistant: Gotowe");
  });

  it("does not ask an account that has just refused", async () => {
    const d = desk([MAIN, AGY], { autoModel: true });
    const id = d.open("c");
    await d.store.send(id, "pierwsze");
    d.hitLimit(id); // the core has not heard of the limit
    await started(d.starts, 2);
    d.answer(id);
    d.wait(4 * MINUTE);
    await d.store.send(id, "drugie");
    expect(d.starts).toHaveLength(2);
    d.answer(id);
    d.wait(MINUTE); // from now on only the core decides, which has asked the account by then
    await d.store.send(id, "trzecie");
    expect(d.starts.at(-1)).toBe("claude/claude-default/sonnet");
  });

  it("leaves an account out from its refusal, not from the last time somebody asked", async () => {
    const d = desk([MAIN, AGY], { autoModel: true });
    const [a, b, c] = ["a", "b", "c"].map((id) => d.open(id));
    await d.store.send(b, "pierwsze");
    d.answer(b);
    await d.store.send(a, "pierwsze");
    d.hitLimit(a);
    await started(d.starts, 3);
    d.wait(4 * MINUTE);
    await d.store.send(b, "drugie"); // moved away because of the refusal in `a`
    expect(d.starts.at(-1)).toMatch(/^agy/);
    d.wait(2 * MINUTE);
    await d.store.send(c, "pierwsze");
    expect(d.starts.at(-1)).toMatch(/^claude/);
  });

  it("does not shut out the second account of an agent because another conversation used up the first", async () => {
    const d = desk([MAIN, SECOND, AGY], { autoFailover: true, modelIdx: 0 });
    for (const id of ["bot:a", "bot:b"]) {
      d.open(id);
      await d.store.send(id, "zadzwoń do mnie");
      const before = d.starts.length;
      d.hitLimit(id);
      await started(d.starts, before + 1);
      expect(d.starts.at(-1), id).toBe("claude/firma2/sonnet");
      d.answer(id);
    }
  });
});

describe("a choice of the person", () => {
  const manual = { autoFailover: true, modelIdx: 0, selectedModel: { agent: "claude" as const, id: "opus", name: "Opus 5.6", efforts: ["low"], effort: "low" } };

  it("comes back to a bot when its limit is back", async () => {
    const d = desk([MAIN, AGY], manual);
    const id = d.open("bot:a", { account: "claude-default" });
    await d.store.send(id, "pierwsze");
    d.spent.add("claude-default");
    d.hitLimit(id);
    await started(d.starts, 2);
    d.answer(id);
    d.wait(60 * MINUTE);
    d.spent.clear();
    await d.store.send(id, "drugie");
    expect(d.starts).toEqual(["claude/claude-default/opus", "agy/agy-default/gemini-4-neon", "claude/claude-default/opus"]);
    expect(d.store.get(id)!.meta).toMatchObject({ selectedModel: { id: "opus" }, account: "claude-default", autoDecision: undefined });
  });

  it("keeps its session when the limit stopped it halfway and it was never moved", async () => {
    const d = desk([MAIN, AGY], manual);
    const id = d.open("bot:a", { account: "claude-default" });
    await d.store.send(id, "popraw testy");
    d.say(id, { type: "turn_start" }, { type: "tool_call", id: "t1", name: "Bash", summary: "ls" }, { type: "error", message: LIMIT }, { type: "turn_end", sessionId: "praca", interrupted: false });
    d.wait(60 * MINUTE);
    await d.store.send(id, "dalej");
    expect(d.store.get(id)!.chat.sessionId).toBe("praca");
    expect(d.starts).toHaveLength(1);
    expect(d.backend.close).not.toHaveBeenCalled();
  });

  it("made after the switch stays, also when the limit is back", async () => {
    const d = desk([MAIN, AGY], manual);
    const id = d.open("bot:a", { account: "claude-default" });
    await d.store.send(id, "pierwsze");
    d.hitLimit(id);
    await started(d.starts, 2);
    d.answer(id);
    await d.store.configure(id, { selectedModel: { agent: "gemini", program: "agy", id: "carbon", name: "Gemini Carbon", efforts: [], effort: null }, autoModel: false });
    d.wait(60 * MINUTE);
    await d.store.send(id, "drugie");
    expect(d.starts.at(-1)).toBe("agy/agy-default/carbon");
    expect(d.store.get(id)!.meta.selectedModel!.id).toBe("carbon");
  });

  it("is not replaced at a limit when nothing is set to switch", async () => {
    const d = desk([MAIN, SECOND, AGY], { modelIdx: 0 });
    const id = d.open("c");
    await d.store.send(id, "pierwsze");
    d.hitLimit(id);
    await Promise.resolve();
    expect(d.resolveAuto).not.toHaveBeenCalled();
    expect(d.starts).toHaveLength(1);
  });
});

describe("Auto that cannot switch", () => {
  it("says why and what to do when nobody is free", async () => {
    const d = desk([MAIN], { autoModel: true });
    const id = d.open("c");
    await d.store.send(id, "zadzwoń do mnie");
    d.hitLimit(id);
    await settled(d.store, id);
    const { error, turns } = d.store.get(id)!.chat;
    expect(error).toMatch(/^Auto nie ma teraz wolnego modelu\. /);
    expect(error).toContain("limit 5h wyczerpany do 23.12 18:00");
    expect(error).toContain("Wybierz model ręcznie albo wyślij wiadomość jeszcze raz");
    expect(error).not.toMatch(/Error:|Auto: /);
    expect(turns.at(-1)).toMatchObject({ role: "user", text: "zadzwoń do mnie" });
  });

  it("says that work already begun is not repeated, and the next message goes elsewhere", async () => {
    const d = desk([MAIN, AGY], { autoModel: true });
    const id = d.open("c");
    await d.store.send(id, "popraw testy");
    d.say(id, { type: "turn_start" }, { type: "tool_call", id: "t1", name: "Bash", summary: "ls" }, { type: "error", message: LIMIT }, { type: "turn_end", sessionId: "s", interrupted: false });
    const last = d.store.get(id)!.chat.turns.at(-1)!;
    expect(last.role === "agent" && last.error).toContain(LIMIT);
    expect(last.role === "agent" && last.error).toContain("Napisz „dalej”");
    expect(d.starts).toHaveLength(1);
    await d.store.send(id, "dalej");
    expect(d.starts.at(-1)).toBe("agy/agy-default/gemini-4-neon");
  });

  it("says so when one account after another refuses", async () => {
    const many = Array.from({ length: 7 }, (_, i): Place => ({ agent: "claude", accountId: `k${i}`, model: "sonnet" }));
    const d = desk(many, { autoModel: true });
    const id = d.open("c");
    await d.store.send(id, "cześć");
    for (let n = 1; n <= 4; n++) { d.hitLimit(id); await started(d.starts, n + 1); }
    d.hitLimit(id);
    const last = d.store.get(id)!.chat.turns.at(-1)!;
    expect(d.starts).toHaveLength(5);
    expect(last.role === "agent" && last.error).toContain("Wybierz model ręcznie");
  });
});

describe("automatic limit switching when autoSwitchAccounts is enabled", () => {
  const LIMIT_5H = "You've hit your 5-hour limit · resets 4:10pm (Europe/Warsaw)";
  const OPUS = { agent: "claude" as const, id: "opus", name: "Opus 5.6", efforts: ["low", "high"], effort: "high" };

  function makeAutoSwitchDesk(opts: { sameAccounts?: string[]; nextPlaces?: Place[]; carryResult?: boolean } = {}) {
    let now = 2_000_000;
    const starts: { id: string; agent: string; model: string | null; effort: string | null; resume: string | null; account?: string; provider?: string }[] = [];
    const sends: { id: string; text: string }[] = [];
    const nextAccount = vi.fn(async (agent: string, _model: string, excluded: string[]) => {
      if (agent !== "claude") return null;
      return (opts.sameAccounts ?? []).find((acc) => !excluded.includes(`account:${acc}`)) ?? null;
    });
    const resolveAuto = vi.fn(async (_prompt: string, { excluded = [] }: ChatRouteOptions): Promise<RouteDecision> => {
      const free = (opts.nextPlaces ?? []).find((p) => !excluded.includes(`account:${p.accountId}`) && !excluded.includes(p.agent));
      if (!free) throw new Error("Auto: Brak dostępnego agenta: claude: limit 5h wyczerpany do 27.12 16:10");
      return { ...free, effort: "", reason: "reguła zapasowa", skipped: [] };
    });
    const carry = vi.fn(async () => opts.carryResult ?? true);
    const backend: ChatBackend = {
      start: vi.fn(async (id, agent, _cwd, model, effort, _perm, resume, extra) => {
        starts.push({ id, agent, model, effort, resume, account: extra?.account, provider: extra?.provider });
        return undefined;
      }),
      send: vi.fn(async (id, text) => { sends.push({ id, text }); }),
      interrupt: vi.fn(async () => {}),
      answer: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      nextAccount,
      resolveAuto,
      carry,
    };
    const store = new ChatStore(backend, () => now);
    store.setAutoSwitch(true);
    const say = (id: string, ...events: Record<string, unknown>[]) => {
      for (const e of events) store.handleEvent({ chatId: id, ...e } as ChatEvent);
      store.flush();
    };
    return { store, backend, starts, sends, nextAccount, resolveAuto, carry, say };
  }

  it("switches to another free account of the same agent on immediate 5-hour limit, keeping model & effort and never double-sending", async () => {
    const d = makeAutoSwitchDesk({ sameAccounts: ["claude-default", "claude-firma2"], nextPlaces: [AGY] });
    const id = d.store.create({ id: "c1", cwd: "/p", projectPath: "/p", projectName: "p", perm: "yolo", account: "claude-default", selectedModel: OPUS });
    await d.store.send(id, "Napraw wybór profilu");
    d.say(id, { type: "turn_start" }, { type: "text_delta", text: LIMIT_5H }, { type: "error", message: LIMIT_5H }, { type: "turn_end", sessionId: "s1", interrupted: false });
    await vi.waitFor(() => expect(d.starts).toHaveLength(2));
    d.say(id, { type: "turn_start" }, { type: "text_delta", text: "Gotowe na Firma 2." }, { type: "turn_end", sessionId: "s2", interrupted: false });

    expect(d.starts[0]).toMatchObject({ agent: "claude", model: "opus", effort: "high", account: "claude-default" });
    expect(d.starts[1]).toMatchObject({ agent: "claude", model: "opus", effort: "high", account: "claude-firma2" });
    expect(d.resolveAuto).not.toHaveBeenCalled();
    expect(d.store.get(id)!.chat.turns.filter((t) => t.role === "user")).toHaveLength(1);
    expect(d.sends.map((s) => s.text)).toEqual(["Napraw wybór profilu", "Napraw wybór profilu"]);
    expect(d.store.get(id)!.meta).toMatchObject({ account: "claude-firma2", selectedModel: { id: "opus", effort: "high" } });
    expect(d.store.get(id)!.chat.error).toBeNull();
  });

  it("sends the note of a message again with it, or the next account would do the work of a swarm alone", async () => {
    const d = makeAutoSwitchDesk({ sameAccounts: ["claude-default", "claude-firma2"] });
    const id = d.store.create({ id: "c1", cwd: "/p", projectPath: "/p", projectName: "p", perm: "yolo", account: "claude-default", selectedModel: OPUS });
    await d.store.send(id, "Zrób to", [], false, "NOTATKA");
    d.say(id, { type: "turn_start" }, { type: "error", message: LIMIT_5H }, { type: "turn_end", sessionId: "s1", interrupted: false });
    await vi.waitFor(() => expect(d.sends).toHaveLength(2));
    expect(d.sends.every((s) => s.text.includes("NOTATKA") && s.text.endsWith("Zrób to"))).toBe(true);
  });

  it("continues interrupted mid-work Kierownik sub-session (open_session tile chat) on another free account via carry without re-sending the original task", async () => {
    const d = makeAutoSwitchDesk({ sameAccounts: ["claude-default", "claude-firma2"], nextPlaces: [AGY], carryResult: true });
    const id = "seschat:biuro-3d-opus";
    d.store.create({ id, tile: "biuro-3d-opus", mirror: false, cwd: "/p", projectPath: "/p", projectName: "p", perm: "yolo", account: "claude-default", selectedModel: OPUS });

    const switchingSeen: boolean[] = [];
    d.store.subscribe(() => {
      if (d.store.isAutoSwitching(id)) switchingSeen.push(true);
    });

    await d.store.send(id, "Zbuduj biuro 3D i zatwierdź commitem");
    d.say(
      id,
      { type: "turn_start" },
      { type: "tool_call", id: "t1", name: "Bash", summary: "pnpm test" },
      { type: "tool_result", id: "t1", ok: true, output: "ok" },
      { type: "text_delta", text: LIMIT_5H },
      { type: "error", message: LIMIT_5H },
      { type: "turn_end", sessionId: "sess-biuro", interrupted: false },
    );
    await vi.waitFor(() => expect(d.sends).toHaveLength(2));
    d.say(id, { type: "turn_start" }, { type: "text_delta", text: "Dokończono na Firma 2." }, { type: "turn_end", sessionId: "sess-biuro", interrupted: false });

    expect(switchingSeen.length).toBeGreaterThan(0);
    expect(d.store.isAutoSwitching(id)).toBe(false);
    expect(d.carry).toHaveBeenCalledWith("/p", "claude-default", "claude-firma2", "sess-biuro");
    expect(d.starts[1]).toMatchObject({ agent: "claude", model: "opus", effort: "high", resume: "sess-biuro", account: "claude-firma2" });
    // Original task was NOT double-sent: the second send is the continuation note.
    expect(d.sends[0].text).toBe("Zbuduj biuro 3D i zatwierdź commitem");
    expect(d.sends[1].text).toContain("Limit poprzedniego konta się skończył");
    expect(d.sends[1].text).not.toContain("Zbuduj biuro 3D i zatwierdź commitem");
    expect(d.store.get(id)!.chat.error).toBeNull();
  });

  it("falls back to another model/agent with full conversation carryover when no account of the current agent has room", async () => {
    const d = makeAutoSwitchDesk({ sameAccounts: [], nextPlaces: [AGY] });
    const id = "seschat:roj-silnik";
    d.store.create({ id, tile: "roj-silnik", mirror: false, cwd: "/p", projectPath: "/p", projectName: "p", perm: "yolo", account: "claude-default", selectedModel: OPUS });

    await d.store.send(id, "Napisz silnik roju i testy");
    d.say(
      id,
      { type: "turn_start" },
      { type: "tool_call", id: "t1", name: "Edit", input: '{"file_path":"engine.ts"}' },
      { type: "tool_result", id: "t1", ok: true, output: "edited" },
      { type: "error", message: LIMIT_5H },
      { type: "turn_end", sessionId: "sess-roj", interrupted: false },
    );
    await vi.waitFor(() => expect(d.sends).toHaveLength(2));
    d.say(id, { type: "turn_start" }, { type: "text_delta", text: "Silnik dokończony w Antigravity." }, { type: "turn_end", sessionId: "agy-1", interrupted: false });

    expect(d.nextAccount).toHaveBeenCalledWith("claude", "opus", ["account:claude-default"]);
    expect(d.resolveAuto).toHaveBeenCalledWith("Napisz silnik roju i testy", expect.objectContaining({ excluded: ["account:claude-default"] }));
    expect(d.starts[1]).toMatchObject({ agent: "gemini", provider: "agy", model: "gemini-4-neon", resume: null, account: "agy-default" });
    // Full conversation carryover is included alongside the continuation note, without repeating the task as a second user prompt.
    expect(d.sends[1].text).toContain("Napisz silnik roju i testy");
    expect(d.sends[1].text).toContain("Limit poprzedniego konta się skończył");
    expect(d.store.get(id)!.chat.error).toBeNull();
  });

  it("explains briefly why it could not switch when no account/model is free or when a permission request is pending", async () => {
    // 1. Nobody is free -> drops unsent continuation note and explains concisely why + what to do.
    const d1 = makeAutoSwitchDesk({ sameAccounts: [], nextPlaces: [] });
    const id1 = d1.store.create({ id: "c-none", cwd: "/p", projectPath: "/p", projectName: "p", perm: "yolo", account: "claude-default", selectedModel: OPUS });
    await d1.store.send(id1, "Zrób migrację");
    d1.say(
      id1,
      { type: "turn_start" },
      { type: "tool_call", id: "t1", name: "Bash", summary: "ls" },
      { type: "error", message: LIMIT_5H },
      { type: "turn_end", sessionId: "s1", interrupted: false },
    );
    await settled(d1.store, id1);
    const err1 = d1.store.get(id1)!.chat.error ?? "";
    expect(err1).toContain("Nie udało się automatycznie przełączyć konta ani modelu");
    expect(err1).toContain("limit 5h wyczerpany");
    expect(err1).toContain("Wybierz konto lub model ręcznie");
    expect(d1.store.get(id1)!.chat.turns.filter((t) => t.role === "user")).toHaveLength(1);

    // 2. Pending permission request -> refuses to auto-continue so nothing is auto-approved or repeated.
    const d2 = makeAutoSwitchDesk({ sameAccounts: ["claude-default", "claude-firma2"], nextPlaces: [AGY] });
    const id2 = d2.store.create({ id: "c-ask", cwd: "/p", projectPath: "/p", projectName: "p", perm: "ask", account: "claude-default", selectedModel: OPUS });
    await d2.store.send(id2, "Usuń stare pliki");
    d2.say(
      id2,
      { type: "turn_start" },
      { type: "permission_request", id: "p1", tool: "Bash", summary: "rm -rf old" },
      { type: "error", message: LIMIT_5H },
      { type: "turn_end", sessionId: "s2", interrupted: false },
    );
    expect(d2.starts).toHaveLength(1);
    expect(d2.store.get(id2)!.chat.error).toContain("oczekiwania na Twoją decyzję");
  });

  it("carries Claude transcript and clears stale limit error on manual account switch of a headless tile chat and Gemini CLI ACP thread", async () => {
    const d = makeAutoSwitchDesk({ carryResult: true });
    const id = "seschat:kto-zjada-limit";
    d.store.setAutoSwitch(false);
    d.store.create({ id, tile: "kto-zjada-limit", mirror: false, cwd: "/p", projectPath: "/p", projectName: "p", perm: "yolo", account: "claude-default", selectedModel: OPUS });
    await d.store.send(id, "Sprawdź zużycie");
    d.say(id, { type: "turn_start" }, { type: "error", message: LIMIT_5H }, { type: "turn_end", sessionId: "sess-kto", interrupted: false });
    expect(d.store.get(id)!.chat.error).toBe(LIMIT_5H);

    // Manual account-only switch keeps model, effort, turns, clears stale limit error, and carries Claude transcript.
    expect(d.store.configure(id, { account: "claude-firma2" })).toBe(true);
    expect(d.store.get(id)!.meta).toMatchObject({ account: "claude-firma2", selectedModel: OPUS });
    expect(d.store.get(id)!.chat.error).toBeNull();
    expect(d.store.get(id)!.chat.turns).toHaveLength(2);
    await d.store.send(id, "Kontynuuj");
    expect(d.carry).toHaveBeenCalledWith("/p", "claude-default", "claude-firma2", "sess-kto");
    expect(d.starts.at(-1)).toMatchObject({ agent: "claude", model: "opus", effort: "high", resume: "sess-kto", account: "claude-firma2" });

    // Gemini CLI ACP thread also accepts manual account change without rejecting ACP keys.
    const gemId = d.store.create({
      id: "gem-1", tile: "gem", tileAgent: "gemini", mirror: false, cwd: "/p", projectPath: "/p", projectName: "p", perm: "ask",
      account: "gemini-default", selectedModel: { agent: "gemini", program: "gemini", id: "gemini-2.5-pro", name: "Gemini 2.5 Pro", efforts: [], effort: null },
    });
    expect(d.store.configure(gemId, { account: "gemini-firma2" })).toBe(true);
    expect(d.store.get(gemId)!.meta.account).toBe("gemini-firma2");
  });
});
