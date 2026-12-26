import type { PhoneTurn } from '@desk2/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '../testing/hookRuntime';

const env = vi.hoisted(() => {
  const starts: unknown[] = [];
  const loops: unknown[] = [];
  const scrollCalls: unknown[] = [];
  class FakeValue {
    v: number;
    constructor(v: number) { this.v = v; }
    setValue(v: number) { this.v = v; }
    interpolate() { return this; }
  }
  return {
    starts,
    loops,
    scrollCalls,
    motionActive: true,
    names: (...all: string[]) => Object.fromEntries(all.map((n) => [n, n])),
    window: { width: 412, height: 915, fontScale: 1 },
    FakeValue,
  };
});

vi.mock('react', async () => (await import('../testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({
  ...env.names('Image', 'Modal', 'Pressable', 'ScrollView', 'Text', 'TextInput', 'View'),
  StyleSheet: { create: (s: unknown) => s, hairlineWidth: 1 },
  Platform: { OS: 'android' },
  useWindowDimensions: () => env.window,
  Keyboard: { addListener: () => ({ remove: () => {} }) },
  Linking: { openURL: async () => {} },
  Easing: { bezier: () => () => 0, linear: () => 0, ease: () => 0, inOut: (f: unknown) => f },
  Animated: {
    Value: env.FakeValue,
    View: 'Animated.View',
    timing: (_v: unknown, cfg: unknown) => ({
      start: () => env.starts.push(cfg),
      stop: () => {},
    }),
    sequence: (items: unknown[]) => items,
    loop: (item: unknown) => ({
      start: () => env.loops.push(item),
      stop: () => {},
    }),
  },
}));
vi.mock('react-native-svg', () => ({ default: 'Svg', ...env.names('Defs', 'LinearGradient', 'Rect', 'Stop') }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('react-native-webview', () => env.names('WebView'));
vi.mock('../theme', () => ({
  FONTS: {},
  MOTION: { fast: 140, base: 200, enter: 240, count: 260, easeOut: undefined, easeStd: undefined, easeExit: undefined },
  useMotionActive: () => env.motionActive,
}));
vi.mock('./BotFace', () => env.names('BotFace'));
vi.mock('./ui', () => ({ C: {}, ICON: {}, FIELD: {}, STRONG: {}, MEDIUM: {}, themed: (make: () => unknown) => make(), ...env.names('AgentIcon', 'Icon', 'Keyboard', 'Page', 'Spinner') }));

import { ChatScreen, type ChatView } from './ChatScreen';
import { MotionEnter, MotionPulse, motionTokens } from './motion';
import { words } from './words';

const w = words('en');
const at = (h: number, m: number) => new Date(2026, 11, 24, h, m).getTime();
const turn = (more: Partial<PhoneTurn> = {}): PhoneTurn => ({ user: 'Hello', started: at(12, 0), ended: at(12, 1), blocks: [{ kind: 'text', text: 'Reply' }], files: [], ...more });

let shown: ReturnType<typeof mount>;
beforeEach(() => {
  env.starts.length = 0;
  env.loops.length = 0;
  env.scrollCalls.length = 0;
  env.motionActive = true;
});
afterEach(() => { shown?.unmount(); });

const spies = () => ({
  onAnswer: vi.fn(), onTerminal: vi.fn(), onStarter: vi.fn(), onReport: vi.fn(), onCopy: vi.fn(async () => true),
  onQuote: vi.fn(), onStop: vi.fn(), onRetry: vi.fn(), onModel: vi.fn(), onBack: vi.fn(), onMenu: vi.fn(), onTabs: vi.fn(),
});

describe('mobile chat motion', () => {
  it('exposes the shared desktop-aligned motion durations', () => {
    const m = motionTokens();
    expect([m.fast, m.base, m.enter, m.count]).toEqual([140, 200, 240, 260]);
  });

  it('uses native driver when active and starts zero animations when reduced motion or backgrounded', () => {
    shown = mount(() => <MotionEnter active><MotionPulse active>Hi</MotionPulse></MotionEnter>);
    expect(shown.all('Animated.View').length).toBe(2);
    expect(env.starts.length).toBeGreaterThan(0);
    expect(env.starts.every((c) => (c as { useNativeDriver?: boolean }).useNativeDriver === true)).toBe(true);
    expect(env.loops).toHaveLength(1);
    shown.unmount();

    env.starts.length = 0;
    env.loops.length = 0;
    shown = mount(() => <MotionEnter active={false}><MotionPulse active={false}>Hi</MotionPulse></MotionEnter>);
    expect(shown.all('Animated.View')).toHaveLength(0);
    expect(env.starts).toHaveLength(0);
    expect(env.loops).toHaveLength(0);
  });

  it('does not animate existing turns when opening an old conversation, but animates a newly added live turn', () => {
    let view: ChatView = {
      agent: 'claude', title: 'Bakery', turns: [turn({ started: at(11, 0) }), turn({ started: at(11, 5) })],
      busy: false, cut: false, model: 'Model', effort: 'high', message: null, waiting: [], traces: [],
    };
    shown = mount(() => (
      <ChatScreen w={w} locale="en" now={at(12, 0)} chat={view} ask={null} answering={false} terminalHint={false} composer={null} reported={() => false} {...spies()} />
    ));
    expect(shown.all('ScrollView')).toHaveLength(1);
    expect(env.starts).toHaveLength(0);
    expect(env.loops).toHaveLength(0);

    // A brand new live turn arrives after mount: now native-driver entrance runs.
    view = { ...view, busy: true, turns: [...view.turns, turn({ user: 'Next', started: at(12, 0), ended: undefined, blocks: [{ kind: 'text', text: 'Working' }] })] };
    expect(shown.all('Animated.View').length).toBeGreaterThan(0);
    expect(env.starts.length).toBeGreaterThan(0);
    expect(env.starts.every((c) => (c as { useNativeDriver?: boolean }).useNativeDriver === true)).toBe(true);
  });

  it('preserves scroll position when the reader scrolled up and shows the to-end button', () => {
    const view: ChatView = {
      agent: 'claude', title: 'Bakery', turns: [turn({ started: at(11, 0) })],
      busy: true, cut: false, model: 'Model', effort: 'high', message: null, waiting: [], traces: [],
    };
    shown = mount(() => (
      <ChatScreen w={w} locale="en" now={at(12, 0)} chat={view} ask={null} answering={false} terminalHint={false} composer={null} reported={() => false} {...spies()} />
    ));
    const scroll = shown.all('ScrollView')[0];
    // Attach mock scrollToEnd to the ScrollView ref
    if (scroll.props.ref) scroll.props.ref.current = { scrollToEnd: (o: unknown) => env.scrollCalls.push(o) };

    // Reader scrolls up 400px above bottom: atEnd becomes false, "toEnd" appears.
    scroll.props.onScroll({ nativeEvent: { contentSize: { height: 1200 }, contentOffset: { y: 200 }, layoutMeasurement: { height: 600 } } });
    expect(shown.labels()).toContain(w.conv.toEnd);

    // Growing content must NOT pull the reader back down.
    scroll.props.onContentSizeChange();
    expect(env.scrollCalls).toHaveLength(0);

    // Tapping "toEnd" glides back to the bottom with native animated flag.
    shown.press(w.conv.toEnd).onPress();
    expect(env.scrollCalls).toEqual([{ animated: true }]);
  });
});
