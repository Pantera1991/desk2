/**
 * Swarms on the phone. The window of Desk answers (`src/phone/swarms.ts`), so the phone sees the same runs as the
 * Sessions screen, and an older Desk refuses these requests as unknown.
 */
import type { FlowRun } from "./index";
import type { SwarmReady } from "./swarm";

/** What the owner does to a swarm from the phone. */
export type SwarmAct =
  | { do: "pause" }
  | { do: "resume" }
  | { do: "stop" }
  | { do: "stopRole"; role: string }
  | { do: "resumeRole"; role: string }
  /** No `role`: to everyone. */
  | { do: "say"; role?: string; text: string }
  | { do: "answer"; question: number; text: string }
  | { do: "merge" }
  | { do: "unmerge" }
  | { do: "fix"; text: string };

export type PhoneSwarmAction =
  /** Answers `PhoneSwarms`. */
  | { kind: "swarms" }
  /** Answers `PhoneSwarm`. `after`: the `seq` that the phone already shows. */
  | { kind: "swarm"; run: string; after?: number }
  /** Answers `FlowView`, with every task in it: the owner sees what is started. */
  | { kind: "swarmPlan"; project: string; id: string }
  /** `hash`: of the plan that the phone showed. Answers `{ run }`. */
  | { kind: "startSwarm"; project: string; id: string; hash: string; maxSessions: number; endAt: string }
  | { kind: "swarmAct"; run: string; act: SwarmAct };

/** A plan that nobody has started yet. */
export interface PhoneSwarmPlan {
  project: string;
  projectName: string;
  id: string;
  name: string;
  agents: number;
  parts: number;
}
export interface PhoneSwarms {
  /** Without the board, the record and the tasks: enough for a row (`lightRun`). */
  runs: FlowRun[];
  plans: PhoneSwarmPlan[];
  /** What Desk on this computer can do with a swarm. */
  ready: SwarmReady;
}
/** `same`: nothing has changed since `after`. */
export type PhoneSwarm = { run: FlowRun } | { same: true };

/** One answer to the phone holds 1 MB at most, together with what stands around it. */
export const SWARM_BYTES = 700_000;
const sizeOf = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/** A run for a row of a list: who works and how it stands. */
export function lightRun(run: FlowRun): FlowRun {
  return {
    ...run,
    def: { ...run.def, assumptions: [], roles: run.def.roles.map((r) => ({ ...r, task: "" })), ...(run.def.tasks && { tasks: run.def.tasks.map((t) => ({ ...t, detail: "" })) }) },
    items: run.items.map((i) => ({ ...i, detail: "" })),
    copies: withoutOutput(run),
    bus: [],
    // Only how each of them stands now.
    log: [...new Map((run.log ?? []).map((m) => [m.role, m])).values()],
    outcome: run.outcome && { ...run.outcome, done: [], files: [] },
  };
}
const withoutOutput = (run: FlowRun): FlowRun["copies"] => Object.fromEntries(Object.entries(run.copies).map(([name, c]) => [name, c.tests ? { ...c, tests: { ...c.tests, output: "" } } : c]));

/** A whole run for its screen. A very long one loses its oldest messages, never the state it is in. */
export function phoneRun(run: FlowRun, room = SWARM_BYTES): FlowRun {
  let out: FlowRun = { ...run, copies: withoutOutput(run) };
  while (out.bus.length > 20 && sizeOf(out) > room) out = { ...out, bus: out.bus.slice(Math.ceil(out.bus.length / 2)) };
  // Half a record would play a false beginning.
  if (sizeOf(out) > room) out = { ...out, log: [] };
  return out;
}
