import { isSwarm, lightRun, listedSwarms, phoneRun, planOf, type PhoneSwarm, type PhoneSwarmAction, type PhoneSwarms, type SwarmAct, type SwarmReady } from "@desk2/protocol";
import { api } from "@/lib/api";
import { agentName } from "@/lib/projectView";
import { swarmReady } from "@/lib/swarmReady";

const NEEDS: Partial<Record<SwarmAct["do"], keyof SwarmReady>> = { stopRole: "stopOne", resumeRole: "stopOne", merge: "merge", unmerge: "merge", fix: "fix" };

const act = (run: string, a: SwarmAct): Promise<void> => {
  switch (a.do) {
    case "pause": return api.flowPause(run);
    case "resume": return api.flowResume(run);
    case "stop": return api.flowStop(run);
    case "stopRole": return api.flowStopSession(run, a.role);
    case "resumeRole": return api.flowResumeSession(run, a.role);
    case "say": return api.flowSay(run, a.role ?? null, a.text);
    case "answer": return api.flowAnswer(run, a.question, a.text);
    case "merge": return api.flowMerge(run);
    case "unmerge": return api.flowUnmerge(run);
    case "fix": return api.flowFix(run, a.text);
  }
};

/** What a paired phone asks about swarms. The commands are the ones of the window, so its lock guards them too. */
export async function swarmAnswer(ask: PhoneSwarmAction, tr: (text: string) => string): Promise<unknown> {
  switch (ask.kind) {
    case "swarms": {
      const [runs, flows] = await Promise.all([api.flowRuns(), api.flowList()]);
      const listed = listedSwarms(runs, Date.now());
      const taken = new Set(listed.map((r) => `${r.project}\n${r.flowId}`));
      return {
        ready: swarmReady(),
        runs: listed.map(lightRun),
        plans: flows.flatMap((f) => {
          if (!f.def || !isSwarm(f.def) || taken.has(`${f.project}\n${f.id}`)) return [];
          const { count, parts } = planOf(f.def, { tr, agent: agentName });
          return [{ project: f.project, projectName: f.projectName, id: f.id, name: f.def.name, agents: count, parts: parts.length }];
        }),
      } satisfies PhoneSwarms;
    }
    case "swarm": {
      const run = (await api.flowRuns()).find((r) => r.id === ask.run && isSwarm(r.def));
      if (!run) throw new Error(tr("Tego roju już nie ma."));
      return (run.seq === ask.after ? { same: true } : { run: phoneRun(run) }) satisfies PhoneSwarm;
    }
    case "swarmPlan": {
      const plan = (await api.flowList()).find((f) => f.project === ask.project && f.id === ask.id && isSwarm(f.def));
      if (!plan) throw new Error(tr("Tego planu już nie ma."));
      return plan;
    }
    case "startSwarm": return { run: await api.flowRun(ask.project, ask.id, ask.hash, { maxSessions: ask.maxSessions, endAt: ask.endAt }) };
    case "swarmAct": {
      const need = NEEDS[ask.act.do];
      if (need && !swarmReady()[need]) throw new Error(tr("Ta wersja Deska jeszcze tego nie umie."));
      await act(ask.run, ask.act);
      return {};
    }
  }
}
