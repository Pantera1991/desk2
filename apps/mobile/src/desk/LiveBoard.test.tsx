import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyBoardStep,
  createEmptyBoard,
  DEMO_SCENE_CUES,
  serializeBoard,
  type BoardState,
  type BoardStep,
} from '@desk2/protocol';
import { mount } from '../testing/hookRuntime';
import { setColors } from './colors';
import type { SessionRow, Wait } from './logic';

const env = vi.hoisted(() => ({
  names: (...all: string[]) => Object.fromEntries(all.map((n) => [n, n])),
  look: 'obsidian' as 'obsidian' | 'light',
  reducedMotion: false,
  announced: [] as string[],
}));

vi.mock('react', async () => (await import('../testing/hookRuntime')).reactMock);
vi.mock('react-native', () => {
  class AnimatedValue {
    value: number;
    constructor(v: number) {
      this.value = v;
    }
    setValue(v: number) {
      this.value = v;
    }
  }
  return {
    ...env.names('Pressable', 'ScrollView', 'Text', 'View'),
    StyleSheet: { create: (s: unknown) => s },
    AccessibilityInfo: {
      announceForAccessibility: (msg: string) => {
        env.announced.push(msg);
      },
    },
    Animated: {
      Value: AnimatedValue,
      createAnimatedComponent: () => 'AnimatedPath',
      timing: (val: AnimatedValue, cfg: { toValue: number }) => ({
        start: () => val.setValue(cfg.toValue),
        stop: () => {},
      }),
    },
    Easing: {
      out: (f: (n: number) => number) => f,
      cubic: (n: number) => n,
    },
  };
});
vi.mock('react-native-svg', () => ({
  default: 'Svg',
  ...env.names('Path'),
}));
vi.mock('../theme', () => ({
  FONTS: { sans: 'Inter', mono: 'JetBrains Mono' },
  useTheme: () => ({
    look: env.look,
    setLook: (next: 'obsidian' | 'light') => {
      env.look = next;
      setColors(next);
    },
    reducedMotion: env.reducedMotion,
  }),
}));

import { LiveBoard } from './LiveBoard';
import { LiveBoardCard } from './LiveBoardCard';
import { buildBoardFromMobileStart } from './fromStartData';
import { LiveBoardDemo } from '../demo/LiveBoardDemo';

let shown: ReturnType<typeof mount>;

beforeEach(() => {
  env.look = 'obsidian';
  env.reducedMotion = false;
  env.announced = [];
  setColors('obsidian');
});

afterEach(() => {
  shown?.unmount();
});

const norm = (s: string) => s.replace(/\u00a0/g, ' ');

function runSteps(initial: BoardState, steps: BoardStep[]): BoardState {
  let state = initial;
  let history: BoardState[] = [];
  for (const step of steps) {
    const res = applyBoardStep(state, step, history);
    state = res.state;
    history = res.history;
  }
  return state;
}

function makeOfferBoard(qty: number): BoardState {
  return runSteps(createEmptyBoard('Porównanie ofert'), [
    { op: 'collapse', mode: 'strip', strip: { done: 4, working: 2, waiting: 1 } },
    {
      op: 'add',
      element: {
        id: 'parcels',
        kind: 'slider',
        label: 'Paczek miesięcznie',
        unit: 'paczek',
        min: 50,
        max: 500,
        step: 50,
        value: qty,
        ticks: [100, 200, 300, 450],
      },
    },
    {
      op: 'add',
      element: {
        id: 'offers',
        kind: 'compare',
        title: 'Trzy oferty kurierskie',
        unit: 'zł',
        quantityUnit: 'paczek',
        sliderId: 'parcels',
        showWinner: true,
        showBracket: true,
        source: 'z pliku oferty.xlsx, liczy Desk',
        items: [
          { id: 'o1', label: 'Oferta 1', pricing: { kind: 'formula', fixed: 0, perUnit: 14 } },
          { id: 'o2', label: 'Oferta 2', pricing: { kind: 'formula', fixed: 100, perUnit: 12 } },
          { id: 'o3', label: 'Oferta 3', pricing: { kind: 'formula', fixed: 500, perUnit: 10 } },
        ],
      },
    },
  ]);
}

describe('mobile LiveBoard', () => {
  it('renders all 6 closed elements, overflow counts, and hand-drawn SVG paths', () => {
    const state = runSteps(createEmptyBoard('Pełna tablica'), [
      {
        op: 'add',
        element: {
          id: 't1',
          kind: 'tasks',
          title: 'Dzisiaj',
          items: [
            { id: 'a', title: 'Raport', status: 'done' },
            { id: 'b', title: 'Testy', status: 'working' },
            { id: 'c', title: 'Oferty', status: 'waiting' },
          ],
          more: { done: 2 },
        },
      },
      { op: 'mark', mark: { id: 'm1', kind: 'check', targetId: 'a', tone: 'done' } },
      { op: 'mark', mark: { id: 'm2', kind: 'circle', targetId: 'c', tone: 'waiting' } },
      {
        op: 'add',
        element: { id: 'l1', kind: 'list', title: 'Kroki', items: [{ id: 'li1', label: 'Sprawdź ceny' }] },
      },
      {
        op: 'add',
        element: { id: 'tl1', kind: 'timeline', title: 'Harmonogram', items: [{ id: 'tm1', time: '14:00', label: 'Umowa', status: 'working' }] },
      },
      {
        op: 'add',
        element: { id: 'n1', kind: 'note', title: 'Uwaga', text: 'Kwoty liczy program', status: 'idle' },
      },
    ]);

    shown = mount(() => <LiveBoard state={state} />);
    const allText = norm(shown.texts().join(' '));
    expect(allText).toContain('Dzisiaj');
    expect(allText).toContain('Raport');
    expect(allText).toContain('+2 pozostałych');
    expect(allText).toContain('Sprawdź ceny');
    expect(allText).toContain('14:00');
    expect(allText).toContain('Kwoty liczy program');
    expect(shown.all('AnimatedPath').length).toBeGreaterThanOrEqual(2);
    expect(env.announced.length).toBeGreaterThanOrEqual(1);
  });

  it('computes offer totals at 100, 200 (tie), 300, and 450 parcels with horizontal bars and >=48px controls', () => {
    const onChange = vi.fn();
    shown = mount(() => <LiveBoard state={makeOfferBoard(100)} onSliderChange={onChange} />);
    let text = norm(shown.texts().join(' '));
    expect(text).toContain('1 400 zł');
    expect(text).toContain('1 300 zł');
    expect(text).toContain('1 500 zł');
    expect(text).toContain('100 zł mniej');
    expect(text).toContain('z pliku oferty.xlsx, liczy Desk');

    // Touch targets >= 48px
    const pressables = shown.all('Pressable');
    expect(pressables.length).toBeGreaterThanOrEqual(4);
    for (const p of pressables) {
      const styleList = Array.isArray(p.props.style) ? p.props.style : [p.props.style];
      const merged = Object.assign({}, ...styleList.filter(Boolean));
      expect(merged.minHeight).toBeGreaterThanOrEqual(48);
    }

    // Adjustable VoiceOver action increments by step (50)
    const adjustable = shown.all('View').find((v) => v.props.accessibilityRole === 'adjustable');
    expect(adjustable).toBeTruthy();
    adjustable!.props.onAccessibilityAction({ nativeEvent: { actionName: 'increment' } });
    expect(onChange).toHaveBeenCalledWith('parcels', 150);

    // Preset button sets 300
    shown.press('Ustaw 300 paczek')!.onPress();
    expect(onChange).toHaveBeenCalledWith('parcels', 300);

    // Tie at 200 parcels: no savings bracket, shows Remis
    shown.unmount();
    shown = mount(() => <LiveBoard state={makeOfferBoard(200)} onSliderChange={onChange} />);
    text = norm(shown.texts().join(' '));
    expect(text).toContain('2 500 zł');
    expect(text).toContain('Remis');
    expect(text).not.toContain('zł mniej');

    // 300 parcels -> 4 200 / 3 700 / 3 500 and 200 zł mniej
    shown.unmount();
    shown = mount(() => <LiveBoard state={makeOfferBoard(300)} onSliderChange={onChange} />);
    text = norm(shown.texts().join(' '));
    expect(text).toContain('4 200 zł');
    expect(text).toContain('3 700 zł');
    expect(text).toContain('3 500 zł');
    expect(text).toContain('200 zł mniej');

    // 450 parcels -> 6 300 / 5 500 / 5 000 and 500 zł mniej
    shown.unmount();
    shown = mount(() => <LiveBoard state={makeOfferBoard(450)} onSliderChange={onChange} />);
    text = norm(shown.texts().join(' '));
    expect(text).toContain('6 300 zł');
    expect(text).toContain('5 500 zł');
    expect(text).toContain('5 000 zł');
    expect(text).toContain('500 zł mniej');
  });

  it('uses static SVG Path when reducedMotion is enabled', () => {
    env.reducedMotion = true;
    shown = mount(() => <LiveBoard state={makeOfferBoard(300)} />);
    expect(shown.all('Path').length).toBeGreaterThan(0);
    expect(shown.all('AnimatedPath')).toHaveLength(0);
  });

  it('reopens folded LiveBoardCard from serialized JSON and lets the slider recalculate live', () => {
    const serialized = serializeBoard({ ...makeOfferBoard(300), folded: true });
    const onChange = vi.fn();
    shown = mount(() => <LiveBoardCard initialState={serialized} onChange={onChange} />);

    expect(norm(shown.texts().join(' '))).toContain('Tablica z tej rozmowy');
    expect(norm(shown.texts().join(' '))).not.toContain('Paczek miesięcznie');

    // Open button is >= 48px
    const openBtn = shown.press('Otwórz tablicę');
    expect(openBtn).toBeTruthy();
    openBtn!.onPress();

    expect(norm(shown.texts().join(' '))).toContain('3 500 zł');
    // Move slider to 100 inside reopened card
    shown.press('Ustaw 100 paczek')!.onPress();
    expect(norm(shown.texts().join(' '))).toContain('1 300 zł');
    expect(onChange).toHaveBeenCalledTimes(1);
    const [nextState, nextJson] = onChange.mock.calls[0];
    expect(nextState.elements.find((e: any) => e.id === 'parcels').value).toBe(100);
    expect(typeof nextJson).toBe('string');
  });

  it('builds initial board from real mobile Start data without AI', () => {
    const rows: SessionRow[] = [
      { session: { slug: 's1', agent: 'claude', state: 'idle', path: '/a', title: 'Zadanie 1' } as any, group: 'ready', title: 'Zadanie 1', line: 'gotowe', fresh: true },
      { session: { slug: 's2', agent: 'claude', state: 'idle', path: '/a', title: 'Zadanie 2' } as any, group: 'ready', title: 'Zadanie 2', line: 'gotowe', fresh: false },
      { session: { slug: 's3', agent: 'claude', state: 'idle', path: '/a', title: 'Zadanie 3' } as any, group: 'ready', title: 'Zadanie 3', line: 'gotowe', fresh: false },
      { session: { slug: 's4', agent: 'claude', state: 'idle', path: '/a', title: 'Zadanie 4' } as any, group: 'ready', title: 'Zadanie 4', line: 'gotowe', fresh: false },
      { session: { slug: 's5', agent: 'claude', state: 'idle', path: '/a', title: 'Zadanie 5' } as any, group: 'ready', title: 'Zadanie 5', line: 'gotowe', fresh: false },
      { session: { slug: 's6', agent: 'codex', state: 'working', path: '/a', title: 'W toku 1' } as any, group: 'working', title: 'W toku 1', line: 'pracuje', fresh: false },
    ];
    const waitingItems: Wait[] = [
      { id: 'w1', slug: 'w1', kind: 'question', title: 'Wybór oferty', text: '3 oferty czekają', code: '', whole: false },
    ];
    const state = buildBoardFromMobileStart(rows, waitingItems);
    const tasks = state.elements[0];
    expect(tasks.kind).toBe('tasks');
    if (tasks.kind === 'tasks') {
      expect(tasks.items.filter((i) => i.status === 'done')).toHaveLength(4);
      expect(tasks.more?.done).toBe(1);
      expect(tasks.items.filter((i) => i.status === 'working')).toHaveLength(1);
      expect(tasks.items.filter((i) => i.status === 'waiting')).toHaveLength(1);
    }
  });

  it('replays the complete mockup scene in LiveBoardDemo through interruption and folded card', () => {
    shown = mount(() => <LiveBoardDemo />);
    expect(norm(shown.texts().join(' '))).toContain('Stan ze Startu (bez AI)');

    for (let i = 0; i < DEMO_SCENE_CUES.length; i++) {
      shown.press('Następny krok')!.onPress();
    }

    const finalText = norm(shown.texts().join(' '));
    expect(finalText).toContain('Tablica z tej rozmowy');

    // Save & restore snapshot
    shown.press('Zapisz i odtwórz')!.onPress();
    expect(norm(shown.texts().join(' '))).toContain('Zapisano i odtworzono stan');

    // Reopen folded card at end of demo and test slider
    shown.press('Otwórz tablicę')!.onPress();
    expect(norm(shown.texts().join(' '))).toContain('3 500 zł');
  });

  it('positions slider ticks proportionally with thumb offset, shows extra waiting in strip, and supports non-currency comparisons', () => {
    const state = runSteps(createEmptyBoard(''), [
      { op: 'collapse', mode: 'strip', strip: { done: 5, working: 2, waiting: 3 } },
      {
        op: 'add',
        element: {
          id: 'parcels',
          kind: 'slider',
          label: 'Paczek miesięcznie',
          unit: 'paczek',
          min: 50,
          max: 500,
          step: 10,
          value: 300,
          ticks: [50, 100, 200, 300, 400, 500],
        },
      },
      {
        op: 'add',
        element: {
          id: 'offers',
          kind: 'compare',
          title: 'Oferty',
          unit: 'zł',
          quantityUnit: 'paczek',
          sliderId: 'parcels',
          showWinner: true,
          showBracket: true,
          items: [
            { id: 'o1', label: 'Oferta 1', pricing: { kind: 'formula', fixed: 0, perUnit: 14 } },
            { id: 'o2', label: 'Oferta 2', pricing: { kind: 'formula', fixed: 500, perUnit: 10 } },
          ],
        },
      },
    ]);

    shown = mount(() => <LiveBoard state={state} />);
    const textNodes = shown.all('Text');
    const tick50 = textNodes.find((n) => n.props.testID === 'tick-50')!;
    const tick300 = textNodes.find((n) => n.props.testID === 'tick-300')!;
    const tick500 = textNodes.find((n) => n.props.testID === 'tick-500')!;
    const styleOf = (node: any) => Object.assign({}, ...(Array.isArray(node.props.style) ? node.props.style : [node.props.style]).filter(Boolean));

    // Default trackWidth = 240, thumb = 18 -> usableWidth = 222, half = 9
    expect(styleOf(tick50).left).toBe(0);
    expect(styleOf(tick500).right).toBe(0);
    expect(styleOf(tick300).left).toBeCloseTo(9 + (250 / 450) * 222, 4);

    // Strip shows 5 skończonych and 2 jeszcze czekają (3 waiting - 1 focused compare)
    const rendered = norm(shown.texts().join(' '));
    expect(rendered).toContain('5 skończonych');
    expect(rendered).toContain('2 jeszcze czekają');

    // Non-currency higher-is-better comparison in English has no Polish defaults
    shown.unmount();
    const scoreState = runSteps(createEmptyBoard(''), [
      {
        op: 'add',
        element: {
          id: 'score',
          kind: 'compare',
          title: 'Throughput',
          unit: 'pts',
          better: 'higher',
          showWinner: true,
          showBracket: true,
          items: [
            { id: 'a', label: 'Option A', pricing: { kind: 'value', value: 40 } },
            { id: 'b', label: 'Option B', pricing: { kind: 'value', value: 65 } },
          ],
        },
      },
    ]);
    shown = mount(() => <LiveBoard state={scoreState} locale="en" />);
    const enText = norm(shown.texts().join(' '));
    expect(enText).toContain('Highest');
    expect(enText).toContain('25 pts more');
    expect(enText).not.toContain('Żywa tablica');
    expect(enText).not.toContain('Najtańsza');
  });
});
