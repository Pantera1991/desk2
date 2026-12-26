/**
 * Zero-AI adapter mapping Desk's real Start screen data (`StartSnapshot`, `Parts`, `WorkRow`)
 * directly into the initial Live Board state.
 */
import { buildTodayBoard, type BoardState, type TodayTaskInput } from "@desk2/protocol";
import type { Parts } from "@/lib/notices";
import { botsToday, type StartSnapshot, type WorkRow } from "@/routes/startModel";

export interface DesktopStartBoardSource {
  parts: Parts;
  work: readonly WorkRow[];
  snapshot: Pick<StartSnapshot, "bots" | "runs">;
  now?: number;
}

/** Builds the first Live Board frame directly from what Desk already knows today — zero AI. */
export function buildBoardFromDesktopStart({ parts, work, snapshot, now = Date.now() }: DesktopStartBoardSource): BoardState {
  const items: TodayTaskInput[] = [];

  for (const n of parts.finished) {
    items.push({
      id: `notice-${n.id}`,
      title: n.name || n.text || "Zakończone zadanie",
      subtitle: n.project || undefined,
      status: "done",
      agent: n.agent || undefined,
      atMs: n.at * 1000,
    });
  }

  for (const { bot, run } of botsToday(snapshot.bots, snapshot.runs, now)) {
    const status =
      run.status === "running" ? "working" :
      run.status === "failed" || run.status === "skipped" ? "waiting" :
      "done";
    items.push({
      id: `bot-${bot.id}-${run.id}`,
      title: bot.name,
      subtitle: run.summary || undefined,
      status,
      atMs: run.endedMs ?? run.startedMs,
    });
  }

  for (const w of work) {
    items.push({
      id: `work-${w.slug}`,
      title: w.title,
      subtitle: w.place || undefined,
      status: "working",
      agent: w.agent,
      atMs: w.since,
    });
  }

  for (const n of parts.waiting) {
    items.push({
      id: `wait-${n.id}`,
      title: n.name || n.text || "Czeka na decyzję",
      subtitle: n.text && n.name && n.text !== n.name ? n.text : (n.project || undefined),
      status: "waiting",
      agent: n.agent || undefined,
      atMs: n.at * 1000,
    });
  }

  return buildTodayBoard(items, { title: "Co dziś zrobili agenci", now });
}
