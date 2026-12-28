// @vitest-environment happy-dom
import { swarmDemoRun, swarmDemoView, type FlowMain, type FlowRun, type SwarmDemoSize } from "@desk2/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ navigate: vi.fn(), toast: vi.fn(), setActiveSlug: vi.fn(), openProjectSession: vi.fn(async () => "nowy-czat"), sessions: [] as { slug: string }[], accounts: [] as unknown[], agents: [] as { id: string; installed: boolean }[], usage: [] as unknown[], approvals: [] as unknown[], tmuxMissing: false }));

vi.mock("@/lib/api", () => ({
  isTauriRuntime: () => false,
  api: {
    flowRun: vi.fn(async () => "run-nowy"),
    flowApply: vi.fn(async () => {}),
    flowPause: vi.fn(async () => {}),
    flowResume: vi.fn(async () => {}),
    flowStop: vi.fn(async () => {}),
    flowStopSession: vi.fn(async () => {}),
    flowResumeSession: vi.fn(async () => {}),
    flowSay: vi.fn(async () => {}),
    flowAnswer: vi.fn(async () => {}),
    flowMerge: vi.fn(async () => {}),
    flowUnmerge: vi.fn(async () => {}),
    flowFix: vi.fn(async () => {}),
    flowDiff: vi.fn(async () => "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-stara\n+<img src=x onerror=alert(1)>\n"),
    flowPeek: vi.fn(async () => "$ pnpm test\n 7 z 7 przechodzi"),
    flowApprovals: vi.fn(async () => mocks.approvals),
    flowApprove: vi.fn(async () => {}),
    flowEdit: vi.fn(async () => "kino-autor"),
    listSessions: vi.fn(async () => mocks.sessions),
    accountsUsage: vi.fn(async () => mocks.usage),
  },
}));
vi.mock("@/state/deskContext", () => ({
  useDesk: () => ({ accounts: mocks.accounts, agents: mocks.agents, sessions: mocks.sessions, hiddenSessions: [], tmuxMissing: mocks.tmuxMissing, setActiveSlug: mocks.setActiveSlug, openProjectSession: mocks.openProjectSession, restoreSessionTiles: vi.fn(async () => {}) }),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => mocks.toast }));
vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));

import { api } from "@/lib/api";
import { sessionTileViews } from "@/lib/chatUi";
import * as ready from "@/lib/swarmReady";
import { showSwarm } from "@/lib/shownSwarm";
import { ChatsCoreContext, type ChatsCoreValue } from "@/state/chatsCoreContext";
import { SwarmPlan } from "./SwarmPlan";
import { SwarmRow } from "./SwarmRows";
import { SwarmScreen } from "./SwarmScreen";

const SWARM_NONE = { stopOne: false, merge: false, fix: false, diff: false, options: false };
const NOW = new Date(2026, 11, 27, 14, 48).getTime();
const flush = async () => {
  for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0));
};

describe("the screen of a swarm", () => {
  let host: HTMLDivElement;
  let root: Root;
  let client: QueryClient;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    mocks.sessions = [{ slug: "kino-autor" }];
    mocks.accounts = [];
    mocks.agents = [];
    mocks.usage = [];
    mocks.approvals = [];
    mocks.tmuxMissing = false;
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    act(() => showSwarm(null));
    host.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const step = async (work: () => void) => {
    await act(async () => work());
    await act(flush);
  };
  const render = (what: ReactNode) => step(() => root.render(<QueryClientProvider client={client}>{what}</QueryClientProvider>));
  const show = async (size: SwarmDemoSize, moment: "work" | "trouble" | "done", edit: (run: FlowRun) => void = () => {}) => {
    const run = swarmDemoRun(size, moment, NOW);
    edit(run);
    await render(<SwarmScreen run={run} />);
    return run;
  };
  const button = (name: string, within: ParentNode = host) => [...within.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim().startsWith(name)) as HTMLButtonElement;
  const click = (name: string, within?: ParentNode) => {
    const el = button(name, within);
    expect(el, `no button: ${name}`).toBeTruthy();
    return step(() => el.click());
  };
  const area = (label: string) => host.querySelector(`[aria-label="${label}"]`)!;
  const field = () => area("Wiadomości agentów").querySelector("input")!;
  const type = (el: HTMLInputElement, text: string) =>
    step(() => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, text);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const cards = () => [...host.querySelectorAll<HTMLElement>("[data-agent]")].filter((el) => el.classList.contains("rj-karta"));
  const card = (name: string) => cards().find((c) => c.querySelector(".rj-nazwa")!.textContent === name)!;
  const roleOf = (run: FlowRun, no: number) => Object.keys(run.roles).find((r) => r.endsWith(`~${no}`))!;

  it("shows who does what, who waits for whom and what is known about the limits", async () => {
    await show("large", "work");
    expect(host.querySelector("h1")!.textContent).toBe("Zwroty biletów");
    expect(cards()).toHaveLength(10);
    expect(card("Eksport listy").textContent).toContain("czeka na: Lista zwrotów");
    expect(card("Mail do klienta").textContent).toContain("limit: nie wiadomo");
    expect(card("Lista zwrotów").textContent).toContain("18% limitu");
    expect(card("Zasady zwrotu").dataset.tone).toBe("done");
    expect(area("Kto co robi").textContent).toContain("2 z 8 części w środku");
    expect(area("Kto co robi").textContent).toContain("W jednej ramce: te same pliki");
    expect(area("Wybrany agent").textContent).toContain("7 z 7 przechodzi");
  });

  describe("with an engine that cannot do everything yet", () => {
    const OFF = "Ta wersja Deska jeszcze tego nie umie.";
    beforeEach(() => void vi.spyOn(ready, "swarmReady").mockReturnValue(SWARM_NONE));

    it("keeps the button of one agent off and says why, and still stops all", async () => {
      await show("large", "work");
      const one = button("Zatrzymaj: Lista zwrotów");
      expect([one.disabled, one.title]).toEqual([true, OFF]);
      expect(button("Zatrzymaj", area("Wybrany agent")).disabled).toBe(true);
      await click("Zatrzymaj wszystkich");
      expect(api.flowPause).toHaveBeenCalledOnce();
    });

    it("keeps the merge, its way back, the correction and the files off", async () => {
      await show("large", "done");
      for (const name of ["Scal do main", "Zleć poprawkę"]) expect([button(name).disabled, button(name).title], name).toEqual([true, OFF]);
      expect(field().disabled).toBe(true);
      await click("Zobacz pliki");
      expect(button("zamowienia/zasady-zwrotu.ts").disabled).toBe(true);
      await show("large", "done", (r) => (r.main!.state = "merged"));
      expect(button("Cofnij").disabled).toBe(true);
      expect(api.flowDiff).not.toHaveBeenCalled();
    });

    it("promises before the start only what the plan says", async () => {
      const view = swarmDemoView("large", NOW);
      await render(<SwarmPlan view={{ ...view, def: { ...view.def!, end: {} } }} def={{ ...view.def!, end: {} }} />);
      expect(button("Mniej agentów naraz").disabled).toBe(true);
      const hour = host.querySelector<HTMLSelectElement>("select")!;
      expect([hour.disabled, hour.textContent]).toEqual([true, "nie ustalono"]);
      expect(host.textContent).toContain("Liczbę agentów i godzinę ustala plan.");
      await click("Uruchom");
      expect(api.flowRun).toHaveBeenCalledWith(view.project, view.id, view.hash, {});
    });
  });

  it("draws three, ten and twelve agents, each once", async () => {
    for (const [size, count] of [["small", 3], ["large", 10], ["twelve", 12]] as const) {
      await show(size, "work");
      expect(cards()).toHaveLength(count);
      expect(new Set(cards().map((c) => c.dataset.agent)).size).toBe(count);
    }
  });

  it("stops one agent with one click, then resumes it", async () => {
    const run = await show("large", "work");
    const role = roleOf(run, 6);
    await click("Zatrzymaj: Lista zwrotów");
    expect(api.flowStopSession).toHaveBeenCalledWith(run.id, role);
    await show("large", "work", (r) => (r.roles[role].stopped = true));
    expect(button("Zatrzymaj: Lista zwrotów")).toBeUndefined();
    await click("Wznów: Lista zwrotów");
    expect(api.flowResumeSession).toHaveBeenCalledWith(run.id, role);
    expect(api.flowPause).not.toHaveBeenCalled();
  });

  it("stops all of them with one click, then resumes or ends the swarm", async () => {
    const run = await show("large", "work");
    expect(button("Zakończ rój")).toBeUndefined();
    await click("Zatrzymaj wszystkich");
    expect(api.flowPause).toHaveBeenCalledWith(run.id);
    await show("large", "work", (r) => (r.state = "paused"));
    expect(button("Zatrzymaj wszystkich")).toBeUndefined();
    await click("Wznów wszystkich");
    expect(api.flowResume).toHaveBeenCalledWith(run.id);
    await click("Zakończ rój");
    expect(api.flowStop).toHaveBeenCalledWith(run.id);
  });

  it("changes the plan with words and opens the session of an agent", async () => {
    const run = await show("large", "work");
    await click("Zmień słowami");
    expect(api.flowEdit).toHaveBeenCalledWith(run.project, run.flowId);
    expect(mocks.setActiveSlug).toHaveBeenCalledWith("kino-autor");
    const slug = run.roles[roleOf(run, 6)].slug!;
    mocks.sessions = [{ slug }];
    await step(() => card("Lista zwrotów").querySelector<HTMLButtonElement>(".rj-pick")!.click());
    await click("Otwórz sesję", area("Wybrany agent"));
    expect(mocks.setActiveSlug).toHaveBeenLastCalledWith(slug);
  });

  it("returns to the authoring chat tile, or opens a new visible chat when it is gone (N-16)", async () => {
    const run = swarmDemoRun("large", "work", NOW);
    mocks.sessions = [{ slug: "kino-czat-1" }];
    vi.mocked(api.flowEdit).mockResolvedValueOnce("seschat:kino-czat-1");
    await render(<SwarmScreen run={run} />);
    await click("Zmień słowami");
    expect(mocks.setActiveSlug).toHaveBeenCalledWith("kino-czat-1");
    expect(sessionTileViews.get("kino-czat-1", "claude")).toBe("chat");

    // When the authoring chat no longer exists, open a new visible chat with the prompt (never a hidden terminal).
    const created: unknown[] = [];
    const sent: unknown[][] = [];
    const fakeChats = {
      store: {
        get: () => undefined,
        create: (opts: unknown) => { created.push(opts); return "seschat:nowy-czat"; },
        send: (...args: unknown[]) => { sent.push(args); return Promise.resolve(); },
      },
      kept: { open: () => false },
    } as unknown as ChatsCoreValue;
    mocks.sessions = [];
    mocks.agents = [{ id: "claude", installed: true }];
    vi.mocked(api.flowEdit).mockResolvedValueOnce("");
    await render(
      <ChatsCoreContext.Provider value={fakeChats}>
        <SwarmScreen run={run} />
      </ChatsCoreContext.Provider>,
    );
    await click("Zmień słowami");
    expect(mocks.openProjectSession).toHaveBeenCalledWith(run.project, "claude", expect.objectContaining({ view: "chat" }));
    expect(created).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(sent[0][0]).toBe("seschat:nowy-czat");
    expect(String(sent[0][1])).toContain(`.desk/workflows/${run.flowId}.json`);
    expect(mocks.setActiveSlug).toHaveBeenLastCalledWith("nowy-czat");
  });

  it("says when the session has closed meanwhile", async () => {
    await show("large", "work");
    mocks.sessions = [];
    await click("Otwórz sesję", area("Wybrany agent"));
    expect(mocks.toast).toHaveBeenCalledWith("Ta sesja jest już zamknięta.");
    expect(mocks.setActiveSlug).not.toHaveBeenCalled();
  });

  it("shows a question, a failed test and a full account, and answers with one click", async () => {
    const run = await show("large", "trouble");
    const troubles = area("Kłopoty");
    expect(troubles.querySelectorAll("article")).toHaveLength(3);
    expect(troubles.textContent).toContain("Test nie przeszedł");
    expect(troubles.textContent).toContain("Konto Claude 2 doszło do limitu");
    await click("Tak, oddajemy", troubles);
    expect(api.flowAnswer).toHaveBeenCalledWith(run.id, 1, "Tak, oddajemy");
    await click("Własna odpowiedź", troubles);
    expect(document.activeElement).toBe(field());
    await type(field(), "Tylko do 20 zł");
    await click("Wyślij");
    expect(api.flowAnswer).toHaveBeenLastCalledWith(run.id, 1, "Tylko do 20 zł");
    expect(field().value).toBe("");
  });

  it("takes only the ready answers to the question about changed tests", async () => {
    const run = await show("large", "trouble", (r) => Object.assign(r.questions[0], { job: 0, role: "", slug: null, text: "Praca zmieniła testy. Uruchomić je?", options: ["Uruchom testy", "Nie uruchamiaj"] }));
    const troubles = area("Kłopoty");
    expect(troubles.textContent).toContain("Jedna zmiana");
    expect(button("Własna odpowiedź")).toBeUndefined();
    await click("Nie uruchamiaj", troubles);
    expect(api.flowAnswer).toHaveBeenCalledWith(run.id, 1, "Nie uruchamiaj");
  });

  it("keeps the words of the owner when they could not be sent", async () => {
    vi.mocked(api.flowSay).mockRejectedValueOnce("Desk jest zajęty.");
    await show("large", "work");
    await type(field(), "Uwaga na kwoty");
    await click("Wyślij");
    expect(mocks.toast).toHaveBeenCalledWith("Desk jest zajęty.");
    expect(field().value).toBe("Uwaga na kwoty");
  });

  it("filters the board, writes to everyone and to one agent", async () => {
    const run = await show("large", "trouble");
    const all = host.querySelectorAll(".bus-msg").length;
    await click("Przekazania");
    const some = host.querySelectorAll(".bus-msg").length;
    expect(some).toBeGreaterThan(0);
    expect(some).toBeLessThan(all);
    await click("Pytania · 1");
    expect(host.querySelectorAll(".bus-msg").length).toBeLessThan(some);
    await type(field(), "Do wszystkich");
    await click("Wyślij");
    expect(api.flowSay).toHaveBeenLastCalledWith(run.id, null, "Do wszystkich");
    await click("Dopisz", area("Wybrany agent"));
    await type(field(), "Do jednego");
    await click("Wyślij");
    expect(api.flowSay).toHaveBeenLastCalledWith(run.id, roleOf(run, 2), "Do jednego");
  });

  it("does not send to everyone what was meant for an agent whose session has just ended", async () => {
    const run = await show("large", "work");
    const role = roleOf(run, 2);
    await click("Dopisz", area("Wybrany agent"));
    await type(field(), "Tylko dla Ciebie");
    const later = structuredClone(run);
    delete later.roles[role];
    await render(<SwarmScreen run={later} />);
    expect(button("Wyślij").disabled).toBe(true);
    expect(area("Wiadomości agentów").textContent).toContain("nie ma już otwartej sesji");
    await step(() => field().form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(api.flowSay).not.toHaveBeenCalled();
    await click("Pisz znów do wszystkich");
    await click("Wyślij");
    expect(api.flowSay).toHaveBeenCalledWith(run.id, null, "Tylko dla Ciebie");
  });

  it("shows words of agents as words", async () => {
    await show("large", "work", (r) => (r.bus.at(-1)!.text = '<img src=x onerror="alert(1)"> [kliknij](javascript:alert(1))'));
    expect(host.querySelector(".rj-bus img")).toBeNull();
    expect(host.querySelector(".rj a")).toBeNull();
    expect(host.querySelector(".rj-bus")!.textContent).toContain('<img src=x onerror="alert(1)">');
  });

  it("limits the answers column so a long choice cannot collapse the question", async () => {
    const question = "Czy w tym przypadku oddajemy całą wpłatę? ".repeat(8).trim();
    const answer = "Szczegóły_wariantu_zwrotu_".repeat(12);
    await show("large", "trouble", (run) => Object.assign(run.questions[0], { text: question, options: [answer] }));
    const card = host.querySelector<HTMLElement>(".rj-klopot:has(.rj-tresc)")!;
    expect(card.querySelector(".rj-tresc")?.textContent).toContain(question);
    expect(card.querySelector(".rj-odpowiedzi")?.textContent).toContain(answer);
    const styles = readFileSync(join(process.cwd(), "src/styles/swarm.css"), "utf8");
    expect(styles).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)\s*fit-content\(45%\)/);
    expect(styles).toMatch(/\.rj-tresc,\s*\.rj-odpowiedzi\s*\{\s*min-width:\s*0/);
  });

  it("ends with one change: what was done, the tests, who checked it, the files", async () => {
    const run = await show("large", "done");
    const change = area("Gotowa zmiana");
    expect(change.querySelectorAll(".rj-lista li")).toHaveLength(run.outcome!.done.length);
    expect(button("Scal do main").compareDocumentPosition(change.querySelector(".rj-lista")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(change.textContent).toContain("214 z 214 przeszło");
    expect(change.textContent).toContain("Grok");
    expect(change.textContent).toContain("8 zmienionych");
    await click("Zobacz pliki");
    await click(run.outcome!.files[0].path, change);
    expect(api.flowDiff).toHaveBeenCalledWith(run.id, run.outcome!.files[0].path);
    const diff = change.querySelector(".rj-diff")!;
    expect(diff.querySelector("img")).toBeNull();
    expect([...diff.querySelectorAll("span")].map((s) => s.dataset.line)).toEqual(["place", "removed", "added", undefined]);
    await click("Scal do main");
    expect(api.flowMerge).toHaveBeenCalledWith(run.id);
    await click("Zleć poprawkę");
    await type(field(), "Większy przycisk");
    await click("Wyślij");
    expect(api.flowFix).toHaveBeenCalledWith(run.id, "Większy przycisk");
    expect(api.flowSay).not.toHaveBeenCalled();
  });

  it("follows the change into main and back", async () => {
    const at = (state: FlowMain["state"], reason = "") => show("large", "done", (r) => (r.main = { ...r.main!, state, reason }));
    const run = await at("testing");
    expect(button("Scalam…").disabled).toBe(true);
    expect(button("Zleć poprawkę").disabled).toBe(true);
    await at("merged");
    expect(area("Gotowa zmiana").textContent).toContain("Scalone do main");
    expect(button("Scal do")).toBeUndefined();
    expect(button("Zleć poprawkę")).toBeUndefined();
    expect(field().disabled).toBe(true);
    await click("Cofnij");
    expect(api.flowUnmerge).toHaveBeenCalledWith(run.id);
    await at("refused", "Testy na najnowszym kodzie nie przeszły.");
    expect(host.querySelector('[role="alert"]')!.textContent).toBe("Testy na najnowszym kodzie nie przeszły.");
    expect(button("Scal do main").disabled).toBe(false);
    await at("undone");
    expect(area("Gotowa zmiana").textContent).toContain("Cofnięte.");
  });

  it("goes to any moment of an ended swarm, and back to the change", async () => {
    await show("large", "done");
    await click("Przebieg");
    expect(button("Zatrzymaj:")).toBeUndefined();
    const slider = area("Chwila przebiegu") as HTMLInputElement;
    await type(slider, "0");
    expect(host.querySelector('[role="status"]')!.textContent).toContain("Powtórka");
    expect(area("Kto co robi").textContent).toContain("0 z 8 części w środku");
    expect(area("Wybrany agent").textContent).toContain("Terminal widać tylko na żywo.");
    const early = host.querySelectorAll(".bus-msg").length;
    await type(slider, String(Math.round(Number(slider.max) / 2)));
    expect(host.querySelectorAll(".bus-msg").length).toBeGreaterThan(early);
    // The end of the slider is the end, also when the whole time is not a whole number of steps.
    await type(slider, String(Number(slider.max) - Number(slider.step) + 1));
    expect(host.querySelector(".rj")!.getAttribute("data-powtorka")).toBe("false");
    await click("Zmiana");
    expect(area("Gotowa zmiana")).toBeTruthy();
  });

  it("plays the whole way by itself and stops at the end", async () => {
    await show("small", "done");
    vi.useFakeTimers();
    const tap = (name: string) => act(async () => button(name).click());
    await tap("Odtwórz przebieg");
    expect(button("Zatrzymaj powtórkę")).toBeTruthy();
    await act(async () => void vi.advanceTimersByTime(11_000));
    const half = Number((area("Chwila przebiegu") as HTMLInputElement).value) / Number((area("Chwila przebiegu") as HTMLInputElement).max);
    expect(half).toBeGreaterThan(0.4);
    expect(half).toBeLessThan(0.6);
    await tap("Zatrzymaj powtórkę");
    await tap("Odtwórz przebieg");
    await act(async () => void vi.advanceTimersByTime(12_000));
    // Back at the end: the finished swarm, not a moment of it.
    expect(button("Odtwórz przebieg")).toBeTruthy();
    expect(host.querySelector(".rj")!.getAttribute("data-powtorka")).toBe("false");
  });

  it("has nothing to play for a run without a record", async () => {
    await show("large", "work", (r) => (r.log = []));
    expect(button("Odtwórz przebieg").disabled).toBe(true);
    expect((area("Chwila przebiegu") as HTMLInputElement).disabled).toBe(true);
  });

  it("keeps the cards of quiet agents as they are when one agent changes", async () => {
    const run = await show("twelve", "work");
    let drawn = 0;
    const watch = new MutationObserver((all) => (drawn += new Set(all.map((m) => (m.target as Element).parentElement?.closest(".rj-karta")).filter(Boolean)).size));
    watch.observe(host.querySelector(".fl-plane")!, { subtree: true, childList: true, characterData: true, attributes: true });
    const key = Object.keys(run.roles).find((r) => run.roles[r].phase === "working" && r.includes("~"))!;
    const next = structuredClone(run);
    next.seq += 1;
    next.roles[key].stopped = true;
    await render(<SwarmScreen run={next} />);
    watch.disconnect();
    expect(drawn).toBeGreaterThan(0);
    expect(drawn).toBeLessThanOrEqual(3);
  });

  describe("on the list of sessions", () => {
    it("is one row that unfolds into its agents", async () => {
      const run = swarmDemoRun("large", "trouble", NOW);
      const opened = vi.fn();
      await render(<SwarmRow run={run} shortcut="⌘1" keyOn onOpen={opened} />);
      expect(host.querySelectorAll(".se-item")).toHaveLength(1);
      expect(host.textContent).toContain("Zwroty biletów");
      expect(host.textContent).toContain("1 pytanie");
      expect(host.querySelectorAll(".rj-pomocnik")).toHaveLength(0);
      await click("Rozwiń agentów roju");
      expect([...host.querySelectorAll(".rj-pomocnik")].map((x) => x.textContent)).toHaveLength(10);
      await step(() => host.querySelector<HTMLButtonElement>(".se-item")!.click());
      expect(opened).toHaveBeenCalled();
      expect(host.querySelector(".se-item")!.getAttribute("aria-current")).toBe("true");
      await step(() => host.querySelectorAll<HTMLButtonElement>(".rj-pomocnik")[3].click());
      expect(host.querySelectorAll<HTMLButtonElement>(".rj-pomocnik")[3].getAttribute("aria-current")).toBe("true");
      await click("Zwiń agentów roju");
      expect(host.querySelectorAll(".rj-pomocnik")).toHaveLength(0);
    });
  });

  describe("before the start", () => {
    const plan = async (size: SwarmDemoSize = "large") => {
      const view = swarmDemoView(size, NOW);
      await render(<SwarmPlan view={view} def={view.def!} />);
      return view;
    };

    it("says that the Manager started it, only about the version on the card", async () => {
      const view = swarmDemoView("large", NOW);
      const run = { ...swarmDemoRun("large", "work", NOW), hash: view.hash, manager: "sklep-1" };
      const badge = () => host.querySelector("header .badge")!.textContent;
      await render(<SwarmPlan view={view} def={view.def!} run={run} />);
      expect(badge()).toBe("Uruchomił Kierownik");
      await render(<SwarmPlan view={view} def={view.def!} run={{ ...run, hash: "inny" }} />);
      expect(badge()).toBe("Propozycja");
    });

    it("shows the split, the accounts, who checks and the whole tasks", async () => {
      mocks.accounts = [{ id: "codex/", agent: "codex", name: "Codex", isDefault: true }];
      mocks.usage = [{ accountId: "codex/", windows: [{ usedPercent: 31.4 }, { usedPercent: 12 }] }];
      const view = await plan();
      expect(host.textContent).toContain("10 agentów, 8 części");
      expect(host.querySelectorAll(".rj-ksztalt ul .rj-czesc")).toHaveLength(8);
      expect(host.textContent).toContain("Strzałka: te same pliki, więc druga część czeka na pierwszą.");
      expect(host.textContent).toContain("Codex31%");
      expect(host.textContent).toContain("nie wiadomo");
      expect(host.textContent).toMatch(/Grok.* sprawdza/);
      for (const role of view.def!.roles) expect(host.textContent).toContain(role.task);
    });

    it("starts with what the owner picked and shows the swarm", async () => {
      const view = await plan();
      const most = Number(host.querySelector(".rj-krok b")!.textContent);
      await click("Mniej agentów naraz");
      expect(host.querySelector(".rj-krok b")!.textContent).toBe(String(most - 1));
      const hours = area("Najpóźniej o") as HTMLSelectElement;
      const last = hours.options[hours.options.length - 1].value;
      await step(() => {
        hours.value = last;
        hours.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await click("Uruchom");
      expect(api.flowRun).toHaveBeenCalledWith(view.project, view.id, view.hash, { maxSessions: most - 1, endAt: last });
      expect(mocks.navigate).toHaveBeenCalled();
    });

    it("says why it did not start and stays where it was", async () => {
      vi.mocked(api.flowRun).mockRejectedValueOnce("Plik zmienił się po sprawdzeniu.");
      await plan("small");
      await click("Uruchom");
      expect(host.querySelector('[role="alert"]')!.textContent).toBe("Plik zmienił się po sprawdzeniu.");
      expect(mocks.navigate).not.toHaveBeenCalled();
    });

    it("shows missing tmux right beside Start and disables Start before clicking", async () => {
      mocks.tmuxMissing = true;
      await plan("small");
      const footer = host.querySelector(".rj-start")!;
      expect(footer.querySelector('[role="note"]')!.textContent).toContain("tmux");
      expect(button("Uruchom").disabled).toBe(true);
    });

    it("asks once before Start for one-run auto-approval and folder trust without pre-enabling them", async () => {
      const view = { ...swarmDemoView("small", NOW), needsAutoApprove: true, needsTrust: true };
      await render(<SwarmPlan view={view} def={view.def!} />);
      const boxes = [...host.querySelectorAll<HTMLInputElement>('.rj-zgody input[type="checkbox"]')];
      expect(boxes).toHaveLength(2);
      expect(boxes.every((b) => !b.checked)).toBe(true);
      await click("Uruchom");
      expect(api.flowRun).toHaveBeenLastCalledWith(view.project, view.id, view.hash, expect.not.objectContaining({ autoApprove: true, trustFolder: true }));
      for (const box of boxes) await step(() => box.click());
      await click("Uruchom");
      expect(api.flowRun).toHaveBeenLastCalledWith(view.project, view.id, view.hash, expect.objectContaining({ autoApprove: true, trustFolder: true }));
    });

    it("lets the owner pick another installed agent when a swarm role fails with a missing agent (N-13)", async () => {
      mocks.agents = [{ id: "claude", installed: true }, { id: "codex", installed: false }];
      const run = swarmDemoRun("small", "work", NOW);
      run.questions = [{ id: 77, job: 1, role: "sprawdza~1", slug: null, text: "Nie udało się otworzyć sesji: Agent „codex” nie jest zainstalowany na tym komputerze.", options: [], askedMs: NOW, answer: null }];
      await render(<SwarmScreen run={run} />);
      await click("Użyj Claude Code", area("Kłopoty"));
      expect(api.flowAnswer).toHaveBeenCalledWith(run.id, 77, "Użyj Claude Code");
    });

    it("lets the owner allow or deny a waiting agent permission directly on the swarm screen when known (N-15)", async () => {
      const run = swarmDemoRun("small", "work", NOW);
      const roleKey = Object.keys(run.roles).find((k) => run.roles[k].slug)!;
      run.roles[roleKey].phase = "approval";
      run.roles[roleKey].turn = "approval";
      mocks.approvals = [{ role: roleKey, slug: run.roles[roleKey].slug!, requestId: "term:req-1", tool: "Bash", input: "command: npm test", canAllow: true }];
      await render(<SwarmScreen run={run} />);
      expect(area("Kłopoty").textContent).toContain("npm test");
      await click("Zezwól", area("Kłopoty"));
      expect(api.flowApprove).toHaveBeenCalledWith(run.id, roleKey, "term:req-1", true);
    });
  });
});
