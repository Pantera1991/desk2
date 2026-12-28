import { SWARM_ALL, lightRun, phoneRun, swarmDemoRun, swarmDemoView, swarmOf, swarmRow, swarmSlugs, type FlowRun, type PhoneSwarmAction, type SwarmAct } from "@desk2/protocol";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flowRunning } from "@/lib/flowFixture";

const names = ["flowRuns", "flowList", "flowRun", "flowPause", "flowResume", "flowStop", "flowStopSession", "flowResumeSession", "flowSay", "flowAnswer", "flowMerge", "flowUnmerge", "flowFix"] as const;
const api = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof vi.fn>>);
vi.mock("@/lib/api", () => ({ api, isTauriRuntime: () => false }));

import * as ready from "@/lib/swarmReady";
import { swarmAnswer } from "./swarms";

const NOW = new Date(2026, 11, 27, 14, 48).getTime();
const w = { tr: (t: string) => t, agent: (id: string) => id };
const ask = (what: PhoneSwarmAction) => swarmAnswer(what, w.tr);
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

describe("swarms on the phone", () => {
  let work: FlowRun;
  let done: FlowRun;
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    for (const name of names) api[name] = vi.fn(async () => undefined);
    work = swarmDemoRun("large", "work", NOW);
    done = swarmDemoRun("small", "done", NOW);
    api.flowRuns.mockResolvedValue([work, flowRunning(), done]);
    api.flowList.mockResolvedValue([swarmDemoView("large", NOW), swarmDemoView("twelve", NOW)]);
    api.flowRun.mockResolvedValue("run-nowy");
  });

  it("lists the runs and the plans that nobody has started", async () => {
    const list = (await ask({ kind: "swarms" })) as { runs: FlowRun[]; plans: unknown[] };
    expect(list.runs.map((r) => r.id).sort()).toEqual([work.id, done.id].sort());
    const twelve = swarmDemoView("twelve", NOW);
    expect(list.plans).toEqual([{ project: twelve.project, projectName: twelve.projectName, id: twelve.id, name: twelve.def!.name, agents: 12, parts: 10 }]);
  });

  it("says what the engine can do, and does not call a command that is not there", async () => {
    expect(await ask({ kind: "swarms" })).toMatchObject({ ready: SWARM_ALL });
    vi.spyOn(ready, "swarmReady").mockReturnValue({ ...SWARM_ALL, merge: false });
    expect(await ask({ kind: "swarms" })).toMatchObject({ ready: { merge: false, fix: true } });
    for (const act of [{ do: "merge" }, { do: "unmerge" }] as const) await expect(ask({ kind: "swarmAct", run: work.id, act })).rejects.toThrow("Ta wersja Deska jeszcze tego nie umie.");
    expect(api.flowMerge).not.toHaveBeenCalled();
    await ask({ kind: "swarmAct", run: work.id, act: { do: "pause" } });
    expect(api.flowPause).toHaveBeenCalledWith(work.id);
    vi.mocked(ready.swarmReady).mockRestore();
  });

  it("a row says the same from the short run as from the whole one", () => {
    for (const size of ["small", "large", "twelve"] as const) {
      for (const moment of ["work", "trouble", "done"] as const) {
        const run = swarmDemoRun(size, moment, NOW);
        const short = lightRun(run);
        const [a, b] = [swarmOf(run, w, NOW), swarmOf(short, w, NOW)];
        expect(swarmRow(short, b, w, NOW)).toEqual(swarmRow(run, a, w, NOW));
        expect(b.agents.map((x) => [x.id, x.name, x.agent, x.tone, x.limit, x.role])).toEqual(a.agents.map((x) => [x.id, x.name, x.agent, x.tone, x.limit, x.role]));
        expect([...swarmSlugs([short]).keys()].sort()).toEqual([...swarmSlugs([run]).keys()].sort());
        expect(bytes(short)).toBeLessThan(bytes(run));
      }
    }
  });

  it("sends a run once and then only when it has changed", async () => {
    expect(await ask({ kind: "swarm", run: work.id })).toEqual({ run: phoneRun(work) });
    expect(await ask({ kind: "swarm", run: work.id, after: work.seq })).toEqual({ same: true });
    expect(await ask({ kind: "swarm", run: work.id, after: work.seq - 1 })).toHaveProperty("run");
    await expect(ask({ kind: "swarm", run: "nie-ma" })).rejects.toThrow("Tego roju już nie ma.");
    // A workflow from before has no screen on the phone.
    await expect(ask({ kind: "swarm", run: flowRunning().id })).rejects.toThrow("Tego roju już nie ma.");
  });

  it("keeps a very long run small enough for one answer", () => {
    const long: FlowRun = { ...work, bus: Array.from({ length: 4_000 }, (_, i) => ({ ...work.bus[0], seq: i + 1, text: "ą".repeat(400) })) };
    const sent = phoneRun(long);
    expect(bytes(sent)).toBeLessThanOrEqual(700_000);
    expect(sent.bus.at(-1)!.seq).toBe(4_000);
    expect(swarmOf(sent, w, NOW).joined).toBe(swarmOf(long, w, NOW).joined);
  });

  it("shows a plan with every task and starts the one that was shown", async () => {
    const plan = swarmDemoView("large", NOW);
    expect(await ask({ kind: "swarmPlan", project: plan.project, id: plan.id })).toEqual(plan);
    await expect(ask({ kind: "swarmPlan", project: "/inny", id: plan.id })).rejects.toThrow("Tego planu już nie ma.");
    expect(await ask({ kind: "startSwarm", project: plan.project, id: plan.id, hash: "h7", maxSessions: 4, endAt: "18:00" })).toEqual({ run: "run-nowy" });
    expect(api.flowRun).toHaveBeenCalledWith(plan.project, plan.id, "h7", { maxSessions: 4, endAt: "18:00" });
  });

  it.each<[SwarmAct, string, unknown[]]>([
    [{ do: "pause" }, "flowPause", ["r"]],
    [{ do: "resume" }, "flowResume", ["r"]],
    [{ do: "stop" }, "flowStop", ["r"]],
    [{ do: "stopRole", role: "robi~2" }, "flowStopSession", ["r", "robi~2"]],
    [{ do: "resumeRole", role: "robi~2" }, "flowResumeSession", ["r", "robi~2"]],
    [{ do: "say", text: "Hej" }, "flowSay", ["r", null, "Hej"]],
    [{ do: "say", role: "robi~2", text: "Hej" }, "flowSay", ["r", "robi~2", "Hej"]],
    [{ do: "answer", question: 3, text: "Tak" }, "flowAnswer", ["r", 3, "Tak"]],
    [{ do: "merge" }, "flowMerge", ["r"]],
    [{ do: "unmerge" }, "flowUnmerge", ["r"]],
    [{ do: "fix", text: "Popraw datę" }, "flowFix", ["r", "Popraw datę"]],
  ])("does what the owner asked: %o", async (act, command, args) => {
    expect(await ask({ kind: "swarmAct", run: "r", act })).toEqual({});
    expect(api[command]).toHaveBeenCalledExactlyOnceWith(...args);
    expect(names.filter((n) => api[n].mock.calls.length)).toEqual([command]);
  });
});
