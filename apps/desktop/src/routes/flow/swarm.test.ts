import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  SWARM_ENGINE, agentOf, agentToShow, canReplay, changeOf, endHours, filesText, foundText, isSwarm, listedSwarms, mostAtOnce, planOf, sharesFiles, spanText, swarmBars, swarmDemoRun, swarmDemoView, swarmEn, swarmEnd, swarmOf, swarmPosts, swarmRow, swarmSlugs,
  swarmTroubles, type FlowRun, type SwarmDemoSize,
} from "@desk2/protocol";
import { describe, expect, it } from "vitest";
import { flowDef, flowRunning } from "@/lib/flowFixture";
import { agentName } from "@/lib/projectView";
import { makeTr } from "@/i18n/tpl";
import { sceneOf, linesOf } from "./swarmLayout";

const NOW = new Date(2026, 11, 27, 14, 48).getTime();
const w = { tr: (t: string) => t, agent: agentName };
const see = (run: FlowRun, at: number | null = null) => swarmOf(run, w, NOW, at);
const say = (run: FlowRun) => Object.fromEntries(see(run).agents.map((a) => [a.name, a.text]));

describe("a swarm at work", () => {
  it("offers the session when the leader is blocked by its startup question", () => {
    const run = swarmDemoRun("large", "work", NOW);
    const lead = see(run).lead!;
    const role = run.roles[lead.role!];
    role.phase = "opening";
    role.turn = "approval";
    const swarm = see(run);
    expect(swarm.lead?.tone).toBe("wait");
    expect(swarm.lead?.slug).toBe(role.slug);
    expect(swarmTroubles(run, swarm, w)).toContainEqual(expect.objectContaining({ kind: "approval", who: "lead" }));
  });

  it("flags a session stuck in opening/sending instead of claiming it is working", () => {
    const run = swarmDemoRun("large", "work", NOW);
    const part = see(run).parts.find((p) => p.role && p.tone === "work")!;
    const role = run.roles[part.role!];
    role.phase = "opening";
    role.turn = "starting";
    role.sinceMs = NOW - 60_000;
    const swarm = see(run);
    const shown = swarm.parts.find((p) => p.id === part.id)!;
    expect(shown.tone).toBe("wait");
    expect(shown.text).toContain("nie przyjął zadania");
    expect(swarmTroubles(run, swarm, w)).toContainEqual(expect.objectContaining({ kind: "opening", who: part.id }));
    expect(swarmRow(run, swarm, w, NOW).tone).toBe("wait");
  });

  it("never claims the joined whole was checked when no whole-check ran", () => {
    const run = swarmDemoRun("large", "done", NOW);
    // Standard swarm without afterJoin: checked every part, does not claim "i całość".
    expect(see(run).check?.doing).toBe("Sprawdził każdą część");
    // Swarm with an afterJoin whole-check role whose wholeChecked flag is still false:
    run.def.roles.push({ id: "calosc", name: "Sprawdza całość", agent: "claude", task: "Sprawdź całość.", access: "czyta", copy: "calosc", afterJoin: true });
    const partial = see(run);
    expect(partial.check).toMatchObject({ tone: "idle", text: "sprawdzone tylko części" });
    expect(changeOf(run, w)?.checked?.partial).toBe(true);
    // Once the joined copy is marked wholeChecked, it honestly reports both parts and the whole.
    run.copies.calosc.wholeChecked = true;
    const verified = see(run);
    expect(verified.check).toMatchObject({ tone: "done", text: "wszystko sprawdzone", doing: "Sprawdził każdą część i całość" });
    expect(changeOf(run, w)?.checked?.partial).toBeUndefined();
  });

  it("does not mark unstarted roles as done after stopping a swarm", () => {
    const run = swarmDemoRun("small", "work", NOW);
    run.state = "stopped";
    run.endedMs = NOW;
    run.log = (run.log ?? []).filter((m) => m.role !== "sprawdza" && !m.role?.startsWith("sprawdza~"));
    for (const key of Object.keys(run.roles)) {
      if (key === "sprawdza" || key.startsWith("sprawdza~")) {
        run.roles[key].done = 0;
        run.roles[key].phase = "idle";
      }
    }
    const swarm = see(run);
    expect(swarm.check).toMatchObject({ tone: "idle", text: "nie zaczął" });
  });

  it("shows seconds instead of 0 min when work took less than a minute", () => {
    expect([0, 500, 19_400, 59_999, 60_000, 125_000].map((ms) => spanText(ms, w.tr))).toEqual(["0 min", "1 s", "19 s", "59 s", "1 min", "2 min"]);
  });

  it("never shows a green done badge for a finished run whose required tests did not run", () => {
    const run = swarmDemoRun("large", "done", NOW);
    run.def.tests = ["./test.sh"];
    expect(changeOf(run, w)?.tests).toEqual({ text: "nie były uruchomione", good: false });
    expect(swarmRow(run, see(run), w, NOW).status).toBe("queued");
    for (const copy of Object.values(run.copies)) copy.tests = null;
    const swarm = see(run);
    expect(swarm.change.tone).toBe("idle");
    expect(swarmRow(run, swarm, w, NOW)).toMatchObject({ tone: "idle", badge: "Bez wyniku testów" });
    expect(changeOf(run, w)?.tests).toEqual({ text: "nie były uruchomione", good: false });
  });

  it("counts the chosen version and leaves the other version off the joined total", () => {
    const run = swarmDemoRun("large", "work", NOW);
    const joined = run.jobs.find((job) => job.part?.commit)!;
    const before = see(run).joined;
    joined.state = "done";
    joined.version = { no: 2, set: 1, state: "lost" };
    joined.part!.commit = null;
    const result = see(run);
    expect(result.joined).toBe(before - 1);
    expect(result.parts.some((part) => part.text === "niewybrana" && !part.joined)).toBe(true);
  });

  it("says who does what, who waits for whom and how much of the limit is gone", () => {
    const run = swarmDemoRun("large", "work", NOW);
    expect(say(run)).toEqual({
      Lider: "gotowe w 6 min",
      "Zasady zwrotu": "gotowe w 21 min",
      "Zwrot wpłaty": "pracuje 21 min",
      "Przycisk zwrotu": "gotowe, sprawdza Grok",
      Potwierdzenie: "pracuje 17 min",
      "Mail do klienta": "poprawia 4 min",
      "Lista zwrotów": "pracuje 42 min",
      "Eksport listy": "czeka na: Lista zwrotów",
      "Opis w pomocy": "gotowe w 16 min",
      Sprawdza: "Przycisk zwrotu",
    });
    const swarm = see(run);
    expect(swarm).toMatchObject({ joined: 2, total: 8, over: false, stopped: false, change: { tone: "idle", text: "powstaje", testing: false } });
    expect(swarm.lanes.map((l) => [l.ids.length, l.shared])).toEqual([[2, true], [2, true], [1, false], [2, true], [1, false]]);
    // An account that says nothing is not "0%".
    expect(swarm.agents.find((a) => a.name === "Mail do klienta")).toMatchObject({ limit: null, used: null });
    const list = swarm.agents.find((a) => a.name === "Lista zwrotów")!;
    expect(list.limit).toBeGreaterThan(0);
    expect(list.used).toBeGreaterThan(list.limit!);
    expect(swarm.checking).toEqual([swarm.parts[2].id]);
    expect(swarmTroubles(run, swarm, w)).toEqual([]);
    expect(swarmRow(run, swarm, w, NOW)).toMatchObject({ status: "working", meta: "gotowe 2 z 8", badge: "Pracuje 48 min" });
  });

  it("shows a question with its answers, a failed test and a full account", () => {
    const run = swarmDemoRun("large", "trouble", NOW);
    const swarm = see(run);
    const [question, ...rest] = swarmTroubles(run, swarm, w);
    expect(question).toMatchObject({ kind: "question", title: "Czy przy zwrocie oddajemy też opłatę serwisową?", text: "Regulamin o tym nie mówi, więc agent nie zgaduje." });
    expect(question.question?.options).toEqual(["Tak, oddajemy", "Nie, zostaje u nas"]);
    expect(rest.map((x) => [x.kind, x.title, x.text])).toEqual([
      ["test", "Test nie przeszedł", "Okno nie zamyka się po zwrocie. Agent poprawia, próba 2 z 3."],
      ["limit", "Konto Claude 2 doszło do limitu", "Pracę przejmuje Codex od miejsca, w którym stanęła."],
    ]);
    expect(say(run)).toMatchObject({ "Zwrot wpłaty": "pyta Ciebie, 2 min", Potwierdzenie: "test nie przeszedł, 4 min", "Lista zwrotów": "przejmuje od Claude" });
    expect(swarm.agents.find((a) => a.id === agentToShow(swarm))?.name).toBe("Zwrot wpłaty");
    expect(swarmRow(run, swarm, w, NOW)).toMatchObject({ status: "waiting", meta: "1 pytanie", badge: "Czeka na Twoją odpowiedź" });
  });

  it("ends with one change", () => {
    const run = swarmDemoRun("large", "done", NOW);
    const swarm = see(run);
    expect(swarm).toMatchObject({ joined: 8, total: 8, over: true, change: { tone: "done", text: "gotowa" } });
    expect(swarm.agents.every((a) => a.tone === "done")).toBe(true);
    expect(swarm.check?.text).toBe("wszystko sprawdzone");
    expect(changeOf(run, w)).toMatchObject({ tests: { text: "214 z 214 przeszło", good: true }, checked: { agent: "grok", names: agentName("grok") }, found: 2, added: 786, removed: 66 });
    expect(swarmRow(run, swarm, w, NOW)).toMatchObject({ meta: "do scalenia", badge: "Gotowy, czeka na Ciebie" });
    run.main = { ...run.main!, state: "merged" };
    expect(swarmRow(run, swarm, w, NOW)).toMatchObject({ meta: "scalony", badge: "Scalony do main" });
  });

  it("does not say that a project has no tests when they were only not run", () => {
    const run = swarmDemoRun("large", "done", NOW);
    run.copies.calosc.tests = { state: "missing", sinceMs: NOW, endedMs: NOW, steps: [], output: "", repairs: 0 };
    run.questions = [];
    expect(changeOf(run, w)!.tests).toEqual({ text: "nie ma testów w projekcie", good: false });
    run.questions = [{ id: 1, job: 0, role: "", slug: null, text: "Uruchomić zmienione testy?", options: ["Uruchom testy", "Nie uruchamiaj"], askedMs: NOW, answer: "Nie uruchamiaj" }];
    expect(changeOf(run, w)!.tests).toEqual({ text: "nie były uruchomione", good: false });
  });

  it("stands when everything is stopped, or only the stopped one", () => {
    const all: FlowRun = { ...swarmDemoRun("large", "work", NOW), state: "paused" };
    expect(see(all).stopped).toBe(true);
    expect(see(all).agents.filter((a) => a.tone === "work")).toEqual([]);
    expect(swarmRow(all, see(all), w, NOW).meta).toBe("zatrzymany");
    const run = swarmDemoRun("large", "work", NOW);
    const key = Object.keys(run.roles).find((k) => k.endsWith("~4"))!;
    run.roles[key].stopped = true;
    const one = see(run);
    expect(one.agents.filter((a) => a.stopped).map((a) => [a.name, a.text, a.role])).toEqual([["Potwierdzenie", "zatrzymany", key]]);
    expect(one.stopped).toBe(false);
  });

  it("waits for approval, for a limit and says when the last tests failed", () => {
    const run = swarmDemoRun("large", "work", NOW);
    const [ask, sleep] = ["~4", "~6"].map((no) => Object.keys(run.roles).find((k) => k.endsWith(no))!);
    run.roles[ask].phase = "approval";
    run.roles[sleep].wakeMs = new Date(2026, 11, 27, 17, 0).getTime();
    run.copies.calosc.tests = { state: "failed", sinceMs: NOW, endedMs: NOW, steps: [], output: "", repairs: 1 };
    const swarm = see(run);
    expect(say(run)["Lista zwrotów"]).toBe("limit do 17:00");
    expect(swarm.change).toMatchObject({ tone: "bad", text: "testy nie przeszły" });
    expect(swarmTroubles(run, swarm, w).map((x) => x.kind)).toEqual(["approval", "limit", "test"]);
  });
});

describe("any size", () => {
  it.each<[SwarmDemoSize, number]>([["small", 3], ["large", 10], ["twelve", 12]])("%s has %i agents and none of them on top of another", (size, count) => {
    const swarm = see(swarmDemoRun(size, "work", NOW));
    expect(swarm.agents).toHaveLength(count);
    for (const room of [560, 760, 1000, 1400]) {
      const scene = sceneOf(swarm.lanes, room);
      const boxes = Object.entries(scene.boxes);
      expect(boxes.map(([id]) => id).sort()).toEqual([...swarm.agents.map((a) => a.id), "change"].sort());
      for (const [i, [a, p]] of boxes.entries()) {
        expect(p.x >= 0 && p.y >= 0 && p.x + p.w <= scene.w && p.y + p.h <= scene.h, `${a} outside at ${room}`).toBe(true);
        for (const [b, q] of boxes.slice(i + 1)) expect(p.x + p.w <= q.x || q.x + q.w <= p.x || p.y + p.h <= q.y || q.y + q.h <= p.y, `${a} on ${b} at ${room}`).toBe(true);
      }
      // Every part has a line in; every lane a line out.
      expect(linesOf(scene, swarm)).toHaveLength(swarm.parts.length + swarm.lanes.length + 1);
    }
  });
  it("twelve agents fit without scrolling down", () => {
    expect(sceneOf(see(swarmDemoRun("twelve", "work", NOW)).lanes, 700).h).toBeLessThan(560);
  });
});

describe("the replay", () => {
  const run = swarmDemoRun("large", "done", NOW);
  const at = (minute: number) => see(run, run.startedMs + minute * 60_000);
  it("goes through every minute, from the split to the change", () => {
    expect(canReplay(run)).toBe(true);
    expect(swarmEnd(run, NOW + 9e9)).toBe(run.endedMs);
    expect(at(0)).toMatchObject({ joined: 0, over: false });
    expect(at(0).lead?.text).toBe("pracuje 0 min");
    expect(at(57).agents.find((a) => a.name === "Zwrot wpłaty")?.text).toBe("pyta Ciebie, 2 min");
    expect(at(57).agents.find((a) => a.name === "Lista zwrotów")?.agent).toBe("codex");
    expect(at(48).agents.find((a) => a.name === "Lista zwrotów")?.agent).toBe("claude");
    expect(at(86).change).toMatchObject({ text: "ostatnie testy", testing: true });
    expect(at(93)).toMatchObject({ joined: 8, over: true, change: { text: "gotowa" } });
    let joined = 0;
    for (let m = 0; m <= 93; m++) {
      const s = at(m);
      expect(s.joined).toBeGreaterThanOrEqual(joined);
      joined = s.joined;
    }
  });
  it("tells the same story as the live view did", () => {
    const live = see(swarmDemoRun("large", 48, NOW));
    const then = at(48);
    expect(then.agents.map((a) => [a.name, a.agent, a.tone])).toEqual(live.agents.map((a) => [a.name, a.agent, a.tone]));
  });
  it("draws the whole way as pieces of a line and the board up to then", () => {
    const parts = see(run).parts;
    expect(swarmBars(run, parts[1].id, run.endedMs!).map((b) => b.kind)).toEqual(["wait", "work", "ask", "work"]);
    expect(swarmBars(run, parts[3].id, run.endedMs!).map((b) => b.kind)).toContain("test");
    expect(swarmPosts(run, see(run), "all", w, run.startedMs + 6 * 60_000)).toHaveLength(3);
  });
  it("is not offered when nothing has been written down", () => {
    expect(canReplay({ ...run, log: undefined })).toBe(false);
    expect(() => see({ ...run, log: undefined, sessions: undefined, outcome: undefined })).not.toThrow();
  });
});

describe("the board", () => {
  const run = swarmDemoRun("large", "done", NOW);
  const posts = (filter: "all" | "handover" | "question") => swarmPosts(run, see(run), filter, w);
  it("names both sides", () => {
    expect(posts("all")[0]).toMatchObject({ from: { name: "Ty" }, to: { name: "Lider" } });
    expect(posts("handover").every((p) => p.kind === "handover")).toBe(true);
    expect(posts("question").map((p) => [p.kind, p.from.name, p.to.name])).toEqual([["question", "Zwrot wpłaty", "Ty"], ["answer", "Ty", "Zwrot wpłaty"]]);
  });
});

describe("before the start", () => {
  const def = swarmDemoView("large", NOW).def!;
  it("knows the split, how many may work at once and the latest hours", () => {
    expect(planOf(def, w)).toMatchObject({ count: 10 });
    expect(planOf(def, w).lanes.filter((l) => l.shared)).toHaveLength(3);
    expect(mostAtOnce(def, w)).toBe(6);
    const { hours, first } = endHours(def, NOW);
    expect(first).toBe("18:00");
    expect(hours).toContain("18:00");
    expect(new Set(hours).size).toBe(hours.length);
  });
  it("says nothing about parts nobody has split yet", () => {
    expect(planOf({ ...def, tasks: undefined }, w)).toMatchObject({ parts: [], lanes: [], count: 2 });
  });
});

describe("workflows from before", () => {
  it("are not swarms", () => {
    expect(isSwarm(flowDef())).toBe(false);
    expect(listedSwarms([flowRunning()], NOW)).toEqual([]);
    expect(swarmSlugs([flowRunning()]).size).toBe(0);
  });
});

describe("the list of sessions", () => {
  const HOUR = 3_600_000;
  it("keeps what is at work and what waits to be merged", () => {
    const work = swarmDemoRun("large", "work", NOW);
    const done = swarmDemoRun("small", "done", NOW);
    expect(listedSwarms([work, done], NOW + 30 * HOUR).map((r) => r.id).sort()).toEqual([work.id, done.id].sort());
    expect(listedSwarms([{ ...done, main: { ...done.main!, state: "merged" } }], NOW + 30 * HOUR)).toEqual([]);
    expect(listedSwarms([done], NOW + 8 * 24 * HOUR)).toEqual([]);
  });
  it("knows every session of the swarm and whose part it does", () => {
    const run = swarmDemoRun("large", "trouble", NOW);
    const slugs = swarmSlugs([run]);
    for (const slug of Object.keys(run.sessions!)) expect(slugs.get(slug)).toBe(run);
    expect(agentOf(run, "lider")).toBe("lead");
    expect(agentOf(run, "sprawdza~3")).toBe("check");
  });
  it("leaves out a session the owner had open before", () => {
    const run = swarmDemoRun("large", "work", NOW);
    run.def.roles[0].session = run.roles.lider.slug!;
    expect(swarmSlugs([run]).has(run.roles.lider.slug!)).toBe(false);
  });
});

describe("small things", () => {
  it("compares files and folders", () => {
    expect(sharesFiles(["src/"], ["src/a.ts"])).toBe(true);
    expect(sharesFiles(["src/a.ts"], ["src/a.tsx"])).toBe(false);
    expect(sharesFiles(undefined, ["a"])).toBe(false);
  });
  it("counts in Polish", () => {
    expect([1, 2, 5, 12, 22].map((n) => filesText(n, w.tr))).toEqual(["1 zmieniony", "2 zmienione", "5 zmienionych", "12 zmienionych", "22 zmienione"]);
    expect([null, 0, 1, 2].map((n) => foundText(n, w.tr))).toEqual(["", "Bez uwag", "Raz odesłał do poprawy", "Odesłał do poprawy 2 razy"]);
  });
});

describe("the limit in a replay", () => {
  it("grows between what was written down, and never past the end", () => {
    const run = swarmDemoRun("large", "done", NOW);
    const at = (minute: number, name = "Lista zwrotów") => swarmOf(run, w, NOW, run.startedMs + minute * 60_000).agents.find((a) => a.name === name)!.limit;
    expect([at(6), at(30), at(40)]).toEqual([0, 10, 14]);
    const checker = [27, 44, 70, 93].map((m) => at(m, "Sprawdza")!);
    expect(checker).toEqual([...checker].sort((a, b) => a - b));
    expect(checker.at(-1)).toBe(7);
    // Its account says nothing.
    expect(at(30, "Mail do klienta")).toBeNull();
  });
  it("of a run that still goes on reaches what is known now", () => {
    const run = swarmDemoRun("large", "work", NOW);
    const limit = (at: number | null) => swarmOf(run, w, NOW, at).agents.find((a) => a.name === "Lista zwrotów")!.limit;
    expect(limit(NOW)).toBe(limit(null));
    expect(limit(NOW - 21 * 60_000)).toBeGreaterThan(0);
  });
});

describe("what the engine can do", () => {
  const rust = join(__dirname, "../../../src-tauri/src");
  const commands = readFileSync(join(rust, "lib.rs"), "utf8");
  const has = (...names: string[]) => names.every((n) => commands.includes(`flow::host::${n},`));
  // Red after a merge with the engine? Then its commands have come: switch their buttons on in `SWARM_ENGINE`.
  it("is written down as it is, so no button is off longer than it must be", () => {
    const start = readFileSync(join(rust, "flow/host.rs"), "utf8").match(/pub fn flow_run\(([^)]*)\)/)![1];
    expect(SWARM_ENGINE).toEqual({
      stopOne: has("flow_stop_session", "flow_resume_session"),
      merge: has("flow_merge", "flow_unmerge"),
      fix: has("flow_fix"),
      diff: has("flow_diff"),
      options: /\boptions\b/.test(start),
    });
  });
  it("covers every other command of the screen", () => {
    expect(has("flow_run", "flow_pause", "flow_resume", "flow_stop", "flow_say", "flow_answer", "flow_edit", "flow_peek", "flow_runs", "flow_list")).toBe(true);
  });
});

describe("the words", () => {
  const root = join(__dirname, "../../../../..");
  const files = [
    join(root, "packages/protocol/src/swarm.ts"),
    join(root, "apps/desktop/src/phone/swarms.ts"),
    ...readdirSync(__dirname).filter((f) => /^swarm.*\.tsx?$/i.test(f) && !f.includes(".test.")).map((f) => join(__dirname, f)),
  ];
  const texts = [...new Set(files.flatMap((f) => [...readFileSync(f, "utf8").matchAll(/\btr\(\s*"((?:[^"\\]|\\.)+)"/g)].map((m) => m[1])))];
  it("are all in English too", () => {
    const en = makeTr("en");
    expect(texts.length).toBeGreaterThan(100);
    // The same in both languages, or a name.
    const same = new Set(["{n}, {m}", "{n} agent", "{n} min", "{n} s", "{n} godz.", "Desk"]);
    expect(texts.filter((t) => en(t) === t && !same.has(t))).toEqual([]);
  });
  it("mean the same as elsewhere in Desk, so the phone and the computer say one thing", () => {
    const en = makeTr("en");
    expect(Object.entries(swarmEn).filter(([pl, own]) => en(pl) !== own).map(([pl, own]) => [pl, en(pl), own])).toEqual([]);
  });
  it("keep their places for numbers", () => {
    const places = (t: string) => (t.match(/\{[nm]\}/g) ?? []).sort().join();
    expect(Object.entries(swarmEn).filter(([pl, en]) => places(pl) !== places(en))).toEqual([]);
  });
});
