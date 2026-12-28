import {
  clockAt, spanText, swarmEn, swarmFill as fill, swarmOf, swarmRow, swarmSlugs, swarmTroubles,
  type FlowRun, type FlowSeat, type PhoneUsage, type Swarm, type SwarmAgent, type SwarmTrouble, type SwarmWords,
} from '@desk2/protocol';
import { agentName, folderName, type Place, type SessionRow, type Wait } from './logic';
import type { Words } from './words';

/** A Polish literal in the language of the phone; the words are the ones of the computer (`swarmWords.ts`). */
export const swarmTr = (locale: string): SwarmWords['tr'] => (locale.toLowerCase().startsWith('en') ? (text) => swarmEn[text] ?? text : (text) => text);

const accountOf = (usage: PhoneUsage[], agent: string, key: string): PhoneUsage | undefined => {
  const own = usage.filter((u) => u.agent === agent);
  return key ? own.find((u) => u.account === key || u.name === key) : own[0];
};
/** Agents and accounts named as everywhere on the phone. */
export function swarmWords(locale: string, w: Words, usage: PhoneUsage[]): SwarmWords {
  return { tr: swarmTr(locale), agent: (id) => agentName(id, w), account: (key, agent) => accountOf(usage, agent, key)?.name ?? key };
}
/** How much of an account is gone: its fullest limit. Null: not known. */
export function usedOf(usage: PhoneUsage[], seat: FlowSeat): number | null {
  const account = accountOf(usage, seat.agent, seat.account ?? '');
  const windows = account && !account.problem ? account.windows : [];
  return windows.length ? Math.round(Math.max(...windows.map((v) => v.usedPercent))) : null;
}

/** The sessions that are not agents of a swarm: those stand under its row. */
export function besideSwarms(rows: SessionRow[], runs: FlowRun[]): SessionRow[] {
  const theirs = swarmSlugs(runs);
  return theirs.size ? rows.filter((r) => !theirs.has(r.session.slug)) : rows;
}
/** Every swarm has a project to stand in, also when nothing else is open there. */
export function withSwarms(all: Place[], runs: FlowRun[]): Place[] {
  const missing = [...new Set(runs.map((r) => r.project))].filter((path) => !all.some((p) => p.path === path));
  return missing.length ? [...all, ...missing.map((path): Place => ({ path, name: folderName(path), color: '#6A6A72', waiting: 0, branches: [] }))] : all;
}

export interface SwarmGroup { id: 'wait' | 'work' | 'idle' | 'done'; name: string; agents: SwarmAgent[] }

/** Who waits for the owner, who works, who waits for the others and who is done. */
export function groupsOf(run: FlowRun, swarm: Swarm, w: SwarmWords, live: boolean): SwarmGroup[] {
  const { tr } = w;
  const asks = new Set(live ? swarmTroubles(run, swarm, w).filter((t) => t.kind === 'approval').map((t) => t.who) : []);
  const groupOf = (a: SwarmAgent): SwarmGroup['id'] => (a.asks || asks.has(a.id) || (!live && a.text.startsWith(tr('pyta Ciebie'))) ? 'wait' : a.tone === 'wait' || a.tone === 'bad' ? 'work' : a.tone);
  const names: [SwarmGroup['id'], string][] = [['wait', tr('Czeka na Ciebie')], ['work', tr('Pracuje')], ['idle', swarm.stopped ? tr('Zatrzymane') : tr('Czeka')], ['done', tr('Gotowe')]];
  return names.map(([id, name]) => ({ id, name, agents: swarm.agents.filter((a) => groupOf(a) === id) })).filter((g) => g.agents.length);
}

/** The line under the name of a swarm: how it stands, or the moment that is looked at. */
export function stateOf(run: FlowRun, swarm: Swarm, troubles: SwarmTrouble[], w: SwarmWords, now: number, at: number | null): string {
  const { tr } = w;
  if (at != null) return fill(tr('Powtórka, {n}'), clockAt(at));
  if (run.state === 'done') return run.main?.state === 'merged' ? fill(tr('Scalony do {n}'), run.main.branch) : fill(tr('Gotowy po {n}'), spanText((run.endedMs ?? now) - run.startedMs, tr));
  if (run.state === 'stopped') return tr('Zakończony');
  if (swarm.stopped) return tr('Zatrzymany');
  if (troubles.some((t) => t.tone === 'wait') || run.state === 'waiting') return tr('Czeka na Ciebie');
  return fill(tr('Pracuje {n}'), spanText(now - run.startedMs, tr));
}

/** A swarm that asks stands with the sessions that wait, as on the computer: its question in the words of its agent. */
export function swarmWaits(runs: FlowRun[], told: Wait[], words: SwarmWords, now: number): Wait[] {
  const asking = new Set(told.map((x) => x.slug));
  return runs.flatMap((run): Wait[] => {
    if (run.state === 'done' || run.state === 'stopped') return [];
    const swarm = swarmOf(run, words, now);
    const row = swarmRow(run, swarm, words, now);
    if (row.status !== 'waiting') return [];
    // An agent that asks in its own session stands there already; what the others ask is still to be told.
    const all = swarmTroubles(run, swarm, words).filter((t) => t.tone === 'wait');
    const left = all.filter((t) => { const slug = swarm.agents.find((a) => a.id === t.who)?.slug; return !slug || !asking.has(slug); });
    if (all.length && !left.length) return [];
    return [{ id: `swarm:${run.id}`, kind: 'question', title: run.name, text: left.find((t) => t.question)?.title ?? row.badge, code: '', whole: false }];
  });
}
