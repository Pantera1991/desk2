/**
 * Zero-AI initial Live Board builder from Desk's own Start-screen data.
 * Renders immediately before any model responds, using what Desk already knows about today's work.
 */
import {
  BOARD_LIMITS,
  clampText,
  createEmptyBoard,
  type BoardState,
  type BoardTaskItem,
  type BoardTaskStatus,
} from "./types";

export interface TodayTaskInput {
  id: string;
  title: string;
  subtitle?: string;
  status: BoardTaskStatus;
  agent?: string;
  /** Timestamp in ms (higher = newer). */
  atMs?: number;
}

export interface TodayBoardOptions {
  title?: string;
  locale?: "pl" | "en";
  maxDone?: number;
  maxWorking?: number;
  maxWaiting?: number;
  now?: number;
}

/**
 * Builds the calm initial "Co dziś zrobili agenci" / "What agents did today" board directly
 * from real Desk items (finished tasks/notices, active working sessions, waiting decisions/approvals).
 * Caps visible rows and records exact overflow counts in `more`.
 */
export function buildTodayBoard(
  items: readonly TodayTaskInput[],
  opts: TodayBoardOptions = {},
): BoardState {
  const pl = (opts.locale ?? "pl") === "pl";
  const maxDone = opts.maxDone ?? BOARD_LIMITS.maxVisibleDone;
  const maxWorking = opts.maxWorking ?? BOARD_LIMITS.maxVisibleWorking;
  const maxWaiting = opts.maxWaiting ?? BOARD_LIMITS.maxVisibleWaiting;
  const now = opts.now ?? Date.now();
  const defaultTitle = pl ? "Co dziś zrobili agenci" : "What agents did today";
  const defaultItemTitle = pl ? "Zadanie" : "Task";

  const seen = new Set<string>();
  const unique: TodayTaskInput[] = [];
  for (const item of items) {
    const id = item.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    unique.push(item);
  }

  const byNewest = (a: TodayTaskInput, b: TodayTaskInput) => (b.atMs ?? 0) - (a.atMs ?? 0);
  const doneAll = unique.filter((i) => i.status === "done").sort(byNewest);
  const workingAll = unique.filter((i) => i.status === "working").sort(byNewest);
  const waitingAll = unique.filter((i) => i.status === "waiting").sort(byNewest);

  const toTask = (item: TodayTaskInput, idx: number): BoardTaskItem => ({
    id: item.id.replace(/[^a-zA-Z0-9._:-]/g, "_").slice(0, BOARD_LIMITS.maxIdLen) || `task-${idx}`,
    title: clampText(item.title, BOARD_LIMITS.maxTitleLen) || defaultItemTitle,
    ...(item.subtitle ? { subtitle: clampText(item.subtitle, BOARD_LIMITS.maxTextLen) } : {}),
    status: item.status,
    ...(item.agent ? { agent: clampText(item.agent, BOARD_LIMITS.maxUnitLen) } : {}),
  });

  const shownDone = doneAll.slice(0, maxDone).map(toTask);
  const shownWorking = workingAll.slice(0, maxWorking).map(toTask);
  const shownWaiting = waitingAll.slice(0, maxWaiting).map(toTask);

  const more: Partial<Record<BoardTaskStatus, number>> = {};
  if (doneAll.length > shownDone.length) more.done = doneAll.length - shownDone.length;
  if (workingAll.length > shownWorking.length) more.working = workingAll.length - shownWorking.length;
  if (waitingAll.length > shownWaiting.length) more.waiting = waitingAll.length - shownWaiting.length;

  const title = opts.title ?? defaultTitle;
  const board = createEmptyBoard(title, now);
  board.elements = [
    {
      id: "today-tasks",
      kind: "tasks",
      title,
      items: [...shownDone, ...shownWorking, ...shownWaiting],
      ...(Object.keys(more).length ? { more } : {}),
    },
  ];

  // If there is a single top decision waiting, highlight it calmly right away
  if (shownWaiting.length > 0) {
    board.marks = [
      {
        id: "m-today-wait",
        kind: "circle",
        targetId: shownWaiting[0].id,
        tone: "waiting",
      },
    ];
  }

  return board;
}
