import { swarmOf, swarmRow, swarmTroubles, type FlowRun, type Notice, type SessionState, type SwarmWords } from "@desk2/protocol";
import type { WaitingRow } from "@/components/kit/work/WaitingList";
import { isQuestionTool, parseQuestions } from "@/lib/attention";
import { askTitle, approvalText, type PermissionDetails } from "@/lib/chatModel";
import { cloudTreeHint } from "@/lib/cloud";
import { ageText, type SesProject, type SesSession } from "./sessionsModel";

type Tr = (text: string) => string;

/** A row of a swarm; the rest of the id is that of its run. */
export const SWARM = "swarm:";

const firstLine = (text: string) => text.split("\n").find((line) => line.trim())?.trim() ?? "";

/** What a request asks, in one line. The whole of it is only in the session: nobody agrees to it from a list. */
function askLine(ask: PermissionDetails, tr: Tr): string {
  if (isQuestionTool(ask.tool)) {
    const [question] = parseQuestions(ask.summary);
    if (question) return firstLine(question.question);
  }
  return [askTitle(ask, tr), firstLine(approvalText(ask.tool, ask.summary, tr, ask.brake).text)].filter(Boolean).join(" ");
}

export interface WaitingInput {
  /** All sessions of the tree, also those in folded projects. */
  sessions: SesSession[];
  projects: SesProject[];
  /** What the chat of a tile asks now. */
  pending: (slug: string) => PermissionDetails | null;
  states: SessionState[];
  notices: Notice[];
  swarms: { run: FlowRun; projId: string }[];
  words: SwarmWords;
  now: number;
}

/** Everybody who stands until the owner answers, from all projects, the one that waits longest first. */
export function waitingRows({ sessions, projects, pending, states, notices, swarms, words, now }: WaitingInput): WaitingRow[] {
  const { tr } = words;
  const place = (projId: string) => projects.find((p) => p.id === projId)?.name ?? "";
  const rows: (Omit<WaitingRow, "since"> & { at?: number })[] = [];
  for (const s of sessions) {
    if (s.status !== "waiting") continue;
    const ask = pending(s.slug);
    const notice = notices.find((n) => n.chat === s.slug && n.part === "waiting" && n.kind !== "failed" && (!ask || !n.request || n.request === ask.id));
    const hook = states.find((x) => x.slug === s.slug && x.state === "waiting");
    rows.push({
      id: s.id, avatar: s.agent, name: s.title, place: place(s.projId),
      asks: (ask ? askLine(ask, tr) : firstLine(notice?.text || hook?.message || (s.cloud ? cloudTreeHint(s.cloud, tr) : ""))) || tr("czeka na Ciebie"),
      at: (notice?.at ?? (ask ? undefined : hook?.ts) ?? 0) * 1000 || undefined,
    });
  }
  for (const { run, projId } of swarms) {
    if (run.endedMs != null) continue;
    const swarm = swarmOf(run, words, now);
    if (swarmRow(run, swarm, words, now).status !== "waiting") continue;
    const asks = swarmTroubles(run, swarm, words).filter((x) => x.tone === "wait");
    const who = swarm.agents.find((a) => a.id === asks[0]?.who);
    rows.push({
      id: SWARM + run.id, avatar: who?.agent ?? swarm.agents[0]?.agent ?? "claude", name: run.name, place: `${place(projId)} · ${tr("Rój")}`,
      asks: firstLine(asks[0]?.title ?? "") || tr("czeka na Ciebie"), at: who?.since ?? undefined,
    });
  }
  return rows.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity) || 0).map(({ at, ...row }) => ({ ...row, since: at ? ageText(now - at, tr) : "" }));
}
