import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SWARM_ALL, swarmDemoRun, swarmDemoView, swarmEn, swarmOf, type FlowRun, type FlowView, type PhoneUsage, type SwarmDemoMoment, type SwarmDemoSize } from '@desk2/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flush, mount } from '../testing/hookRuntime';

const env = vi.hoisted(() => ({ names: (...all: string[]) => Object.fromEntries(all.map((n) => [n, n])), reducedMotion: false }));
vi.mock('react', async () => (await import('../testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({ ...env.names('Pressable', 'ScrollView', 'TextInput', 'View'), StyleSheet: { create: (s: unknown) => s } }));
vi.mock('../theme', () => ({ FONTS: {}, useTheme: () => ({ reducedMotion: env.reducedMotion, appActive: true }) }));
vi.mock('./ui', () => {
  const Through = ({ children }: any) => children;
  const Press = ({ label, title, note, right, children, ...rest }: any) => <P {...rest} accessibilityLabel={label ?? title}><X>{title}</X><X>{note}</X>{right}{children}</P>;
  const [P, X] = ['Pressable', 'Text'] as any[];
  return {
    C: {}, ICON: {}, TOUCH: 48, Press: 'Pressable', STRONG: {}, MEDIUM: {}, themed: (make: () => unknown) => make(), T: 'Text', AgentIcon: 'AgentIcon', Icon: 'Icon', StateIcon: 'StateIcon',
    IconButton: Press, Send: Press, Row: Press, Option: Press, Page: Through, Scroll: Through, Keyboard: Through,
    Group: ({ name, children }: any) => [<X key="n">{name}</X>, children], Top: ({ title }: any) => <X>{title}</X>,
    Sheet: ({ title, children }: any) => [<X key="n">{title}</X>, children], Empty: ({ title, text }: any) => [<X key="a">{title}</X>, <X key="b">{text}</X>],
  };
});

import type { SessionRow, Wait } from './logic';
import { SwarmsScreen, SwarmTreeRow } from './SwarmList';
import { besideSwarms, groupsOf, swarmWaits, swarmWords, usedOf, withSwarms } from './swarmLogic';
import { SwarmPlanScreen } from './SwarmPlanScreen';
import { SwarmScreen } from './SwarmScreen';
import { words } from './words';

const NOW = new Date(2026, 5, 10, 14, 0).getTime();
const w = words('pl');
const usage = [
  { agent: 'claude', account: 'claude-2', name: 'Claude 2', problem: null, windows: [{ usedPercent: 71 }, { usedPercent: 40 }] },
  { agent: 'gemini', account: 'gemini', name: 'Gemini', problem: 'login', windows: [{ usedPercent: 5 }] },
] as unknown as PhoneUsage[];

let shown: ReturnType<typeof mount>;
beforeEach(() => { env.reducedMotion = false; });
afterEach(() => { shown?.unmount(); vi.useRealTimers(); });
const has = (text: string) => shown.texts().some((t) => t.includes(text));
const tab = (name: string) => shown.press(name).onPress();
const field = () => shown.all('TextInput')[0]?.props;
const write = async (text: string) => { field().onChangeText(text); shown.press('Wyślij').onPress(); await flush(); };

type Moment = Exclude<SwarmDemoMoment, 'plan'>;
function show(size: SwarmDemoSize, moment: Moment, change?: (run: FlowRun) => void, props: Record<string, unknown> = {}) {
  const run = swarmDemoRun(size, moment, NOW);
  change?.(run);
  const on = { onAct: vi.fn(async (_: unknown) => true), onOpen: vi.fn(), onEnd: vi.fn(), onBack: vi.fn() };
  const slugs = new Set(Object.values(run.roles).flatMap((r) => r.slug ?? []));
  shown?.unmount();
  shown = mount(() => <SwarmScreen w={w} locale="pl" now={NOW} run={run} usage={usage} can={{ lead: true, decide: true }} ready={SWARM_ALL} sessions={slugs} {...on} {...props} />);
  return { run, ...on };
}
const roleOf = (run: FlowRun, no: number) => Object.keys(run.roles).find((r) => r.endsWith(`~${no}`))!;
/** The question about changed tests: it comes from Desk, and only its two answers are taken. */
const aboutTests = (r: FlowRun) => { Object.assign(r.questions[0], { job: 0, role: '', slug: null, text: 'Praca zmieniła testy. Uruchomić je?', options: ['Uruchom testy', 'Nie uruchamiaj'] }); };

describe('a swarm on the phone', () => {
  it('shows who does what, who waits for whom and what is known about the limits', () => {
    show('large', 'work');
    expect(shown.texts()).toEqual(expect.arrayContaining(['Zwroty biletów', 'Pracuje 48 min', 'Pracuje', 'Czeka', 'Gotowe', 'Jedna zmiana', '2 z 8 w środku', 'czeka na: Lista zwrotów', 'limit: nie wiadomo']));
    expect(has('18% limitu')).toBe(true);
  });

  it('draws three, ten and twelve agents, each once', () => {
    for (const [size, count] of [['small', 3], ['large', 10], ['twelve', 12]] as const) {
      const { run } = show(size, 'work');
      const { agents } = swarmOf(run, swarmWords('pl', w, usage), NOW);
      expect(agents).toHaveLength(count);
      for (const a of agents) expect(shown.labels().filter((l) => l.startsWith(`${a.name}, `)), a.name).toHaveLength(1);
    }
  });

  it('stops one agent with one tap, then resumes it', () => {
    const { run, onAct } = show('large', 'work');
    const role = roleOf(run, 6);
    shown.press('Zatrzymaj: Lista zwrotów').onPress();
    expect(onAct).toHaveBeenCalledExactlyOnceWith({ do: 'stopRole', role });
    const again = show('large', 'work', (r) => { r.roles[role].stopped = true; });
    expect(shown.press('Zatrzymaj: Lista zwrotów')).toBeUndefined();
    shown.press('Wznów: Lista zwrotów').onPress();
    expect(again.onAct).toHaveBeenCalledExactlyOnceWith({ do: 'resumeRole', role });
  });

  it('stops all of them with one tap, then resumes or ends the swarm', () => {
    const { onAct } = show('large', 'work');
    expect(has('Zakończ rój')).toBe(false);
    shown.press('Zatrzymaj wszystkich').onPress();
    expect(onAct).toHaveBeenCalledExactlyOnceWith({ do: 'pause' });
    const held = show('large', 'work', (r) => { r.state = 'paused'; });
    expect(has('Zatrzymany')).toBe(true);
    shown.press('Wznów wszystkich').onPress();
    expect(held.onAct).toHaveBeenCalledExactlyOnceWith({ do: 'resume' });
    shown.all('Pressable').find((p) => JSON.stringify(p.children).includes('Zakończ rój'))!.props.onPress();
    expect(held.onEnd).toHaveBeenCalledOnce();
  });

  it('opens the session of an agent, and not one that has closed', () => {
    const { run, onOpen } = show('large', 'work');
    const row = () => shown.all('Pressable').find((p) => p.props.accessibilityLabel?.startsWith('Lista zwrotów, '))!.props;
    row().onPress();
    expect(onOpen).toHaveBeenCalledWith(run.roles[roleOf(run, 6)].slug);
    show('large', 'work', undefined, { sessions: new Set() });
    expect(row().disabled).toBe(true);
  });

  it('answers a question with one tap or in own words', async () => {
    const { onAct } = show('large', 'trouble');
    expect(shown.texts()).toEqual(expect.arrayContaining(['Czeka na Ciebie', 'Czy przy zwrocie oddajemy też opłatę serwisową?', 'Regulamin o tym nie mówi, więc agent nie zgaduje.']));
    shown.press('Tak, oddajemy').onPress();
    expect(onAct).toHaveBeenLastCalledWith({ do: 'answer', question: 1, text: 'Tak, oddajemy' });
    shown.press('Własna odpowiedź').onPress();
    expect(field().placeholder).toBe('Twoja odpowiedź…');
    await write('  Tylko do 20 zł ');
    expect(onAct).toHaveBeenLastCalledWith({ do: 'answer', question: 1, text: 'Tylko do 20 zł' });
    expect(field()).toMatchObject({ value: '', placeholder: 'Napisz do wszystkich…' });
  });

  it('opens the actual session waiting on its program startup question', () => {
    const onOpen = vi.fn();
    const run = swarmDemoRun('large', 'work', NOW);
    const lead = swarmOf(run, swarmWords('pl', w, usage), NOW).lead!;
    const slug = run.roles[lead.role!].slug!;
    show('large', 'work', (r) => {
      Object.assign(r.roles[lead.role!], { phase: 'opening', turn: 'approval' });
    }, { onOpen, sessions: new Set([slug]) });
    expect(has('czeka na Ciebie')).toBe(true);
    shown.press('Otwórz sesję').onPress();
    expect(onOpen).toHaveBeenCalledWith(slug);
  });

  it('lets a long answer shrink and wrap inside the question card', () => {
    const text = 'Czy zwracamy pieniądze w tej sytuacji? '.repeat(8).trim();
    const answer = 'Długi_wariant_zwrotu_'.repeat(12);
    const { onAct } = show('large', 'trouble', (run) => Object.assign(run.questions[0], { text, options: [answer] }));
    expect(has(text)).toBe(true);
    const choice = shown.press(answer);
    expect(choice.style({ pressed: false })[0]).toMatchObject({ minWidth: 0, flexShrink: 1, maxWidth: '100%' });
    choice.onPress();
    expect(onAct).toHaveBeenLastCalledWith({ do: 'answer', question: 1, text: answer });
  });

  it('shows a failed test and a full account among the agents', () => {
    show('large', 'trouble');
    expect(has('test nie przeszedł')).toBe(true);
    expect(has('Codex')).toBe(true);
  });

  it('takes only the ready answers to the question about changed tests', () => {
    const { onAct } = show('large', 'trouble', aboutTests);
    expect(shown.press('Własna odpowiedź')).toBeUndefined();
    shown.press('Nie uruchamiaj').onPress();
    expect(onAct).toHaveBeenCalledWith({ do: 'answer', question: 1, text: 'Nie uruchamiaj' });
    tab('Wiadomości');
    expect(shown.press('Własna odpowiedź')).toBeUndefined();
  });

  it('shows the board with its filters and writes to everyone', async () => {
    const { onAct } = show('large', 'trouble');
    tab('Wiadomości');
    expect(has('Osiem części, pięć naraz.')).toBe(true);
    tab('Przekazania');
    expect(has('Osiem części, pięć naraz.')).toBe(false);
    expect(has('Zasady gotowe, pliki są wolne. Twoja kolej.')).toBe(true);
    tab('Pytania');
    expect(has('Zasady gotowe')).toBe(false);
    expect(shown.press('Tak, oddajemy')).toBeDefined();
    await write('Zostawcie stary regulamin');
    expect(onAct).toHaveBeenLastCalledWith({ do: 'say', text: 'Zostawcie stary regulamin' });
  });

  it('keeps in the field what could not be sent', async () => {
    show('large', 'work', undefined, { onAct: async () => false });
    await write('Ważne');
    expect(field().value).toBe('Ważne');
  });

  it('keeps the text of agents as text', () => {
    show('large', 'work', (r) => { r.bus[1].text = '<b>Wejdź</b> na https://example.com'; });
    tab('Wiadomości');
    expect(shown.texts()).toContain('<b>Wejdź</b> na https://example.com');
  });

  it('ends with one change: what was done, tests, who checked, files, and goes into main', () => {
    const { run, onAct } = show('large', 'done');
    expect(shown.texts()).toEqual(expect.arrayContaining(['Zmiana', 'Gotowy po 1 godz. 33 min', run.outcome!.summary, run.outcome!.done[0], 'Testy', 'Sprawdził', 'Odesłał do poprawy 2 razy', 'Pliki']));
    expect(has('214 z 214')).toBe(true);
    const files = run.outcome!.files;
    expect(has(files[0].path)).toBe(false);
    shown.press(`Zobacz pliki, ${files.length}`).onPress();
    for (const f of files) expect(has(f.path)).toBe(true);
    shown.press('Scal do main').onPress();
    expect(onAct).toHaveBeenCalledExactlyOnceWith({ do: 'merge' });
  });

  it('orders a correction in words', async () => {
    const { onAct } = show('large', 'done');
    tab('Wiadomości');
    expect(field().placeholder).toBe('Napisz, co poprawić…');
    await write('Większy odstęp');
    expect(onAct).toHaveBeenCalledExactlyOnceWith({ do: 'fix', text: 'Większy odstęp' });
  });

  it('merges once, takes it back, and says why it could not', () => {
    show('large', 'done', (r) => { r.main!.state = 'testing'; });
    expect(shown.press('Scalam…').disabled).toBe(true);
    const { onAct } = show('large', 'done', (r) => { r.main!.state = 'merged'; });
    expect(shown.texts()).toEqual(expect.arrayContaining(['Scalone do main', 'Scalony do main']));
    shown.press('Cofnij').onPress();
    expect(onAct).toHaveBeenCalledExactlyOnceWith({ do: 'unmerge' });
    show('large', 'done', (r) => { Object.assign(r.main!, { state: 'refused', reason: 'W main zmienił się ten sam plik.' }); });
    expect(has('W main zmienił się ten sam plik.')).toBe(true);
    expect(shown.press('Scal do main').disabled).toBe(false);
  });

  it('without git has nothing to merge', () => {
    show('large', 'done', (r) => { r.main = null; });
    expect(has('Zmiany są już w folderze projektu.')).toBe(true);
    expect(shown.labels().some((l) => l?.startsWith('Scal'))).toBe(false);
  });

  it('only shows when the phone may not decide, may not lead or the computer is silent', () => {
    show('large', 'trouble', undefined, { can: { lead: true, decide: false }, noRight: 'Bez prawa' });
    expect([shown.press('Tak, oddajemy').disabled, shown.press('Zatrzymaj wszystkich').disabled]).toEqual([true, false]);
    expect(has('Bez prawa')).toBe(true);
    show('large', 'done', undefined, { can: { lead: true, decide: false } });
    expect(shown.press('Scal do main').disabled).toBe(true);
    show('large', 'work', undefined, { can: { lead: false, decide: false }, offline: 'milczy' });
    expect([shown.press('Zatrzymaj wszystkich').disabled, shown.press('Zatrzymaj: Lista zwrotów').disabled, field()]).toEqual([true, true, undefined]);
  });

  it('switches off what Desk on the computer cannot do yet, and says so', () => {
    const ready = { stopOne: false, merge: false, fix: false, diff: false, options: false };
    show('large', 'work', undefined, { ready });
    expect([shown.press('Zatrzymaj: Lista zwrotów').disabled, shown.press('Zatrzymaj wszystkich').disabled]).toEqual([true, false]);
    show('large', 'done', undefined, { ready });
    expect(shown.press('Scal do main').disabled).toBe(true);
    expect(has('Ta wersja Deska jeszcze tego nie umie.')).toBe(true);
    tab('Wiadomości');
    field().onChangeText('Popraw');
    expect(shown.press('Wyślij').disabled).toBe(true);
    show('large', 'done', (r) => { r.main!.state = 'merged'; }, { ready });
    expect(shown.press('Cofnij').disabled).toBe(true);
  });

  it('puts the ones that wait for the owner first', () => {
    const { run } = show('large', 'trouble');
    const tr = swarmWords('pl', w, usage);
    expect(groupsOf(run, swarmOf(run, tr, NOW), tr, true).map((g) => g.id)).toEqual(['wait', 'work', 'idle', 'done']);
  });
});

describe('the replay on the phone', () => {
  const slider = () => shown.all('View').find((v) => v.props.accessibilityRole === 'adjustable')!.props;
  const clock = () => slider().accessibilityValue.text;

  it('plays from the start to the end, also for a finished swarm', async () => {
    vi.useFakeTimers();
    const { run } = show('large', 'done');
    tab('Przebieg');
    const end = clock();
    shown.press('Odtwórz przebieg').onPress();
    const start = clock();
    expect(start).not.toBe(end);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(has('Powtórka, ')).toBe(true);
    expect([start, end]).not.toContain(clock());
    for (let i = 0; i < 24; i += 1) { await vi.advanceTimersByTimeAsync(500); shown.texts(); }
    expect(clock()).toBe(end);
    expect(shown.press('Odtwórz przebieg').disabled).toBe(false);
    expect(run.state).toBe('done');
  });

  it('moves once a second with less motion', async () => {
    vi.useFakeTimers();
    env.reducedMotion = true;
    show('large', 'done');
    tab('Przebieg');
    shown.press('Odtwórz przebieg').onPress();
    const start = clock();
    await vi.advanceTimersByTimeAsync(900);
    expect(clock()).toBe(start);
    await vi.advanceTimersByTimeAsync(200);
    expect(clock()).not.toBe(start);
  });

  it('is led with a finger and with a screen reader, and leaves with the view', () => {
    show('large', 'work');
    tab('Przebieg');
    const now = clock();
    slider().onLayout({ nativeEvent: { layout: { width: 200 } } });
    slider().onResponderGrant({ nativeEvent: { locationX: 100 } });
    slider().onResponderMove({ nativeEvent: { locationX: 50 } });
    expect(clock()).toBe('13:24');
    // What an agent does at that moment cannot be stopped.
    expect(shown.labels().some((l) => l?.startsWith('Zatrzymaj: '))).toBe(false);
    slider().onAccessibilityAction({ nativeEvent: { actionName: 'decrement' } });
    expect(clock()).toBe('13:21');
    slider().onResponderMove({ nativeEvent: { locationX: 199 } });
    expect([clock(), has('Pracuje 48 min')]).toEqual([now, true]);
    slider().onResponderMove({ nativeEvent: { locationX: 50 } });
    tab('Agenci');
    expect(has('Powtórka')).toBe(false);
  });

  it('says when an old run has nothing to play', () => {
    show('large', 'done', (r) => { delete r.log; });
    tab('Przebieg');
    expect(has('Ten przebieg nie ma zapisu do odtworzenia')).toBe(true);
    expect([shown.press('Odtwórz przebieg').disabled, slider().onStartShouldSetResponder()]).toEqual([true, false]);
  });
});

describe('the card before the start on the phone', () => {
  function plan(size: SwarmDemoSize, change: Partial<FlowView> = {}, props: Record<string, unknown> = {}) {
    const onStart = vi.fn();
    const view = { ...swarmDemoView(size, NOW), ...change };
    vi.useFakeTimers({ now: NOW });
    shown = mount(() => <SwarmPlanScreen w={w} locale="pl" plan={view} usage={usage} can options busy={false} onStart={onStart} onBack={() => {}} {...props} />);
    return { onStart, view };
  }

  it('shows the parts, those on the same files in turn, who checks and the accounts', () => {
    plan('large');
    expect(shown.texts()).toEqual(expect.arrayContaining(['Zwroty biletów', 'Podział na części', 'Zasady zwrotu', 'Eksport listy', 'Strzałka: te same pliki, więc druga część czeka na pierwszą.', 'Pracuje naraz', 'Sprawdza', 'Najpóźniej o', 'Konta i ile z nich zajęte', '71%', 'nie wiadomo']));
    const after = shown.all('View').map((v) => v.props.accessibilityLabel).filter((l) => l?.startsWith('potem'));
    expect(after).toHaveLength(3);
  });

  it('starts with the number at once and the hour that were chosen', () => {
    const { onStart } = plan('large');
    shown.press('Uruchom').onPress();
    const [atOnce, first] = onStart.mock.calls[0];
    expect(atOnce).toBe(5);
    shown.press('Mniej agentów naraz').onPress();
    shown.all('Pressable').find((p) => p.props.accessibilityLabel?.startsWith('Najpóźniej o'))!.props.onPress();
    const other = shown.all('Pressable').filter((p) => p.props.role === 'radio').find((p) => !p.props.on)!.props;
    other.onPress();
    shown.press('Uruchom').onPress();
    const [fewer, hour] = onStart.mock.calls[1];
    expect(fewer).toBe(4);
    expect(hour).toMatch(/^\d\d:\d\d$/);
    expect(hour).not.toBe(first);
  });

  it('keeps the number at once between one and what the plan can use', () => {
    plan('small');
    for (let i = 0; i < 12 && !shown.press('Więcej agentów naraz').disabled; i += 1) shown.press('Więcej agentów naraz').onPress();
    expect(shown.press('Więcej agentów naraz').disabled).toBe(true);
    for (let i = 0; i < 12 && !shown.press('Mniej agentów naraz').disabled; i += 1) shown.press('Mniej agentów naraz').onPress();
    expect(shown.texts()).toContain('1');
  });

  it('promises only what the plan says when Desk takes no choice', () => {
    const { def } = swarmDemoView('large', NOW);
    plan('large', { def: { ...def!, end: {} } }, { options: false });
    expect([shown.press('Mniej agentów naraz').disabled, shown.press('Więcej agentów naraz').disabled, shown.press('Najpóźniej o nie ustalono').disabled]).toEqual([true, true, true]);
    expect(has('Liczbę agentów i godzinę ustala plan.')).toBe(true);
  });

  it('warns, unfolds the tasks and does not start without the right', () => {
    const { view } = plan('small', { git: false, warnings: ['Konto jest prawie pełne.'] }, { can: false, noRight: 'Bez prawa' });
    expect(shown.texts()).toEqual(expect.arrayContaining(['Konto jest prawie pełne.', 'Projekt nie ma gita: agenci zmieniają pliki od razu w jego folderze.', 'Bez prawa']));
    expect(shown.press('Uruchom').disabled).toBe(true);
    const task = view.def!.roles[0].task;
    expect(shown.texts()).not.toContain(task);
    shown.all('Pressable').find((p) => p.props.accessibilityState?.expanded === false)!.props.onPress();
    expect(shown.texts()).toContain(task);
  });
});

describe('the list of swarms on the phone', () => {
  const list = (props: Record<string, unknown>) => {
    const on = { onOpen: vi.fn(), onPlan: vi.fn(), onBack: vi.fn() };
    shown?.unmount();
    shown = mount(() => <SwarmsScreen w={w} locale="pl" now={NOW} data={null} usage={usage} old={false} message={null} banner={null} {...on} {...props} />);
    return on;
  };

  it('says in plain words that Desk on the computer is too old', () => {
    list({ old: true, message: 'bad_request' });
    expect(shown.texts()).toEqual(expect.arrayContaining([w.oldDesk, 'Rój na telefonie wymaga nowszego Deska na komputerze. Zaktualizuj Deska, a roje pokażą się tutaj.']));
    expect(has('bad_request')).toBe(false);
  });

  it('says why it is empty', () => {
    list({ message: 'Komputer milczy' });
    expect(has('Komputer milczy')).toBe(true);
    list({ data: { runs: [], plans: [], ready: SWARM_ALL } });
    expect(has('Nie ma teraz żadnego roju')).toBe(true);
  });

  it('opens a run and a plan', () => {
    const run = swarmDemoRun('large', 'trouble', NOW);
    const plan = { project: run.project, projectName: 'kino', id: 'p1', name: 'Nowy plan', agents: 4, parts: 3, updatedMs: NOW };
    const on = list({ data: { runs: [run], plans: [plan], ready: SWARM_ALL } });
    expect(has('kino, 4 agentów, 3 części')).toBe(true);
    shown.press(run.name).onPress();
    shown.press('Nowy plan').onPress();
    expect(on.onOpen).toHaveBeenCalledWith(run);
    expect(on.onPlan).toHaveBeenCalledWith(plan);
  });

  it('is one row in the tree of sessions, with its agents under it after a tap', () => {
    const run = swarmDemoRun('large', 'work', NOW);
    const slug = run.roles[roleOf(run, 6)].slug!;
    const on = { onOpen: vi.fn(), onSession: vi.fn() };
    shown = mount(() => <SwarmTreeRow w={w} locale="pl" now={NOW} run={run} usage={usage} online sessions={new Set([slug])} {...on} />);
    expect(shown.labels()).toHaveLength(2);
    shown.press('Rozwiń agentów roju').onPress();
    expect(shown.labels()).toHaveLength(12);
    const agent = (name: string) => shown.all('Pressable').find((p) => p.props.accessibilityLabel.startsWith(`${name}, `))!.props;
    agent('Lista zwrotów').onPress();
    expect(on.onSession).toHaveBeenCalledWith(slug);
    // No session of its own yet: the swarm says more.
    agent('Eksport listy').onPress();
    expect(on.onOpen).toHaveBeenCalledOnce();
    shown.press('Zwiń agentów roju').onPress();
    expect(shown.labels()).toHaveLength(2);
  });
});

describe('what the phone knows about swarms', () => {
  it('leaves the sessions of the agents out of the tree, and gives every swarm its project', () => {
    const run = swarmDemoRun('large', 'work', NOW);
    const rows = [{ session: { slug: Object.values(run.roles)[0].slug } }, { session: { slug: 'mine' } }] as SessionRow[];
    expect(besideSwarms(rows, [run])).toEqual([rows[1]]);
    expect(besideSwarms(rows, [])).toBe(rows);
    const places = withSwarms([], [run, run]);
    expect(places).toMatchObject([{ path: run.project, branches: [] }]);
    expect(withSwarms(places, [run])).toBe(places);
  });

  it('tells the question of a swarm among what waits, unless its agent already asks in its own session', () => {
    const run = swarmDemoRun('large', 'trouble', NOW);
    const names = swarmWords('pl', w, usage);
    const asker = swarmOf(run, names, NOW).agents.find((a) => a.asks)!;
    const other = swarmOf(run, names, NOW).agents.find((a) => a.slug && a.slug !== asker.slug)!;
    const told = (slug: string): Wait[] => [{ id: slug, slug, kind: 'approval', title: '', text: '', code: '', whole: false }];
    const waits = (list: Wait[]) => swarmWaits([run], list, names, NOW).map((x) => [x.id, x.text]);
    const question = [[`swarm:${run.id}`, run.questions.find((q) => q.answer == null)!.text]];
    expect(waits([])).toEqual(question);
    expect(waits(told(other.slug!))).toEqual(question);
    expect(waits(told(asker.slug!))).toEqual([]);
    expect(swarmWaits([swarmDemoRun('large', 'done', NOW), swarmDemoRun('large', 'work', NOW)], [], names, NOW)).toEqual([]);
  });

  it('takes the fullest limit of an account, and says nothing when it is not known', () => {
    expect(usedOf(usage, { agent: 'claude', account: 'claude-2' })).toBe(71);
    expect(usedOf(usage, { agent: 'gemini', account: 'gemini' })).toBeNull();
    expect(usedOf(usage, { agent: 'codex', account: '' })).toBeNull();
  });

  it('has every word in English too', () => {
    const files = readdirSync(__dirname).filter((f) => /^swarm.*\.tsx?$/i.test(f) && !f.includes('.test.'));
    const texts = [...new Set(files.flatMap((f) => [...readFileSync(join(__dirname, f), 'utf8').matchAll(/\btr\(\s*'((?:[^'\\]|\\.)+)'/g)].map((m) => m[1])))];
    expect(texts.length).toBeGreaterThan(60);
    // The same in both languages.
    const same = new Set(['{n}, {m}', 'Plan']);
    expect(texts.filter((t) => !swarmEn[t] && !same.has(t))).toEqual([]);
  });
});
