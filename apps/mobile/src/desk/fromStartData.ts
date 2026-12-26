import { buildTodayBoard, type BoardState, type TodayTaskInput } from '@desk2/protocol';
import type { SessionRow, Wait } from './logic';

/**
 * Builds the zero-AI initial Live Board from real mobile Home/Start screen data
 * (`sessionRows` + `waits`), matching the desktop Start adapter.
 */
export function buildBoardFromMobileStart(
  rows: readonly SessionRow[],
  waitingItems: readonly Wait[],
  title = 'Dzisiaj w Desk',
): BoardState {
  const inputs: TodayTaskInput[] = [];
  const seen = new Set<string>();

  for (const w of waitingItems) {
    const id = `wait:${w.slug ?? w.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    inputs.push({
      id,
      title: w.title,
      status: 'waiting',
      subtitle: w.text || undefined,
    });
  }

  for (const row of rows) {
    const key = row.group === 'waiting' ? `wait:${row.session.slug}` : `session:${row.session.slug}`;
    if (seen.has(key)) continue;
    seen.add(key);
    inputs.push({
      id: key,
      title: row.title,
      status: row.group === 'waiting' ? 'waiting' : row.group === 'working' ? 'working' : 'done',
      subtitle: row.line || undefined,
    });
  }

  return buildTodayBoard(inputs, { title });
}
