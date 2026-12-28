import type { PhoneTurn } from '@desk2/protocol';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '../testing/hookRuntime';

const env = vi.hoisted(() => {
  const starts: unknown[] = [];
  const loops: unknown[] = [];
  const loopStops: number[] = [];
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
    loopStops,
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
      stop: () => env.loopStops.push(1),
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
vi.mock('./ui', () => ({ C: {}, ICON: {}, TOUCH: 48, NARROW: 400, Press: 'Pressable', Alive: 'Alive', FIELD: {}, STRONG: {}, MEDIUM: {}, themed: (make: () => unknown) => make(), ...env.names('AgentIcon', 'Icon', 'Keyboard', 'Page', 'Spinner') }));

import { ChatScreen, type ChatView } from './ChatScreen';
import { Markdown } from './Markdown';
import { MotionEnter, MotionPulse, motionTokens } from './motion';
import { words } from './words';

const w = words('en');
const at = (h: number, m: number) => new Date(2026, 11, 24, h, m).getTime();
const turn = (more: Partial<PhoneTurn> = {}): PhoneTurn => ({ user: 'Hello', started: at(12, 0), ended: at(12, 1), blocks: [{ kind: 'text', text: 'Reply' }], files: [], ...more });

let shown: ReturnType<typeof mount>;
beforeEach(() => {
  env.starts.length = 0;
  env.loops.length = 0;
  env.loopStops.length = 0;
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
    expect(env.starts).toHaveLength(0);
    expect(env.loops).toHaveLength(0);
  });

  it('never remounts children when active toggles true -> false -> true on MotionEnter and MotionPulse', () => {
    let enterMounts = 0;
    let pulseMounts = 0;
    function EnterProbe() {
      useEffect(() => { enterMounts += 1; }, []);
      return null;
    }
    function PulseProbe() {
      useEffect(() => { pulseMounts += 1; }, []);
      return null;
    }
    let active = true;
    shown = mount(() => (
      <MotionEnter active={active}>
        <EnterProbe />
        <MotionPulse active={active}>
          <PulseProbe />
        </MotionPulse>
      </MotionEnter>
    ));
    expect(shown.all('Animated.View')).toHaveLength(2);
    expect(enterMounts).toBe(1);
    expect(pulseMounts).toBe(1);
    expect(env.starts).toHaveLength(1);
    expect(env.loops).toHaveLength(1);

    // Background / end of motion: wrapper stays Animated.View, probes do NOT remount, pulse stops cleanly.
    active = false;
    expect(shown.all('Animated.View')).toHaveLength(2);
    expect(enterMounts).toBe(1);
    expect(pulseMounts).toBe(1);
    expect(env.loopStops).toHaveLength(1);

    // Foreground again: still no remounts and MotionEnter does NOT replay its entrance.
    active = true;
    expect(shown.all('Animated.View')).toHaveLength(2);
    expect(enterMounts).toBe(1);
    expect(pulseMounts).toBe(1);
    expect(env.starts).toHaveLength(1);
    expect(env.loops).toHaveLength(2);
  });

  it('keeps a freshly streamed picture loaded when the response ends and across background/foreground', () => {
    let text = 'Opening paragraph';
    let streaming = true;
    shown = mount(() => <Markdown w={w} text={text} onCopy={vi.fn(async () => true)} streaming={streaming} />);
    expect(shown.all('Animated.View')).toHaveLength(0);

    // A fresh picture block arrives while streaming: wrapped in MotionEnter.
    text = 'Opening paragraph\n\n![Cake](https://example.com/cake.png)';
    expect(shown.all('Animated.View')).toHaveLength(1);
    // Tap to load the picture.
    shown.press(`Cake, ${w.conv.showPicture}`).onPress();
    expect(shown.all('Image')).toHaveLength(1);

    // Response finishes: streaming becomes false, wrapper stays Animated.View and loaded Image stays visible.
    streaming = false;
    expect(shown.all('Animated.View')).toHaveLength(1);
    expect(shown.all('Image')).toHaveLength(1);

    // App goes to background and returns: loaded Image STILL stays visible (never remounted).
    env.motionActive = false;
    expect(shown.all('Animated.View')).toHaveLength(1);
    expect(shown.all('Image')).toHaveLength(1);
    env.motionActive = true;
    expect(shown.all('Animated.View')).toHaveLength(1);
    expect(shown.all('Image')).toHaveLength(1);
  });

  it('does not animate existing turns or scroll animated when opening an old conversation', () => {
    let view: ChatView = {
      agent: 'claude', title: 'Bakery', turns: [turn({ started: at(11, 0) }), turn({ started: at(11, 5) })],
      busy: false, cut: false, model: 'Model', effort: 'high', message: null, waiting: [], traces: [],
    };
    shown = mount(() => (
      <ChatScreen w={w} locale="en" now={at(12, 0)} chat={view} ask={null} answering={false} terminalHint={false} composer={null} reported={() => false} {...spies()} />
    ));
    const scroll = shown.all('ScrollView')[0];
    scroll.props.ref.current = { scrollToEnd: (o: unknown) => env.scrollCalls.push(o) };
    expect(env.starts).toHaveLength(0);
    expect(env.loops).toHaveLength(0);

    // Initial layout and content size jump directly to the end without animation.
    scroll.props.onLayout();
    scroll.props.onContentSizeChange();
    expect(env.scrollCalls).toEqual([{ animated: false }, { animated: false }]);

    // A brand new live turn arrives after mount: now native-driver entrance runs.
    view = { ...view, busy: true, turns: [...view.turns, turn({ user: 'Next', started: at(12, 0), ended: undefined, blocks: [{ kind: 'text', text: 'Working' }] })] };
    expect(shown.all('Animated.View').length).toBeGreaterThan(0);
    expect(env.starts.length).toBeGreaterThan(0);
    expect(env.starts.every((c) => (c as { useNativeDriver?: boolean }).useNativeDriver === true)).toBe(true);
  });

  it('keeps following when content jumps by 400px with mid-layout onScroll, and stops only on user scroll', () => {
    const view: ChatView = {
      agent: 'claude', title: 'Bakery', turns: [turn({ started: at(11, 0) })],
      busy: true, cut: false, model: 'Model', effort: 'high', message: null, waiting: [], traces: [],
    };
    shown = mount(() => (
      <ChatScreen w={w} locale="en" now={at(12, 0)} chat={view} ask={null} answering={false} terminalHint={false} composer={null} reported={() => false} {...spies()} />
    ));
    const scroll = shown.all('ScrollView')[0];
    scroll.props.ref.current = { scrollToEnd: (o: unknown) => env.scrollCalls.push(o) };

    // A 400px block arrives and native fires onScroll before programmatic jump lands (no user drag):
    // must stay attached to bottom, must NOT flash "toEnd", and next onContentSizeChange still follows without animation.
    scroll.props.onScroll({ nativeEvent: { contentSize: { height: 1600 }, contentOffset: { y: 600 }, layoutMeasurement: { height: 600 } } });
    expect(shown.labels()).not.toContain(w.conv.toEnd);
    scroll.props.onContentSizeChange();
    expect(env.scrollCalls).toEqual([{ animated: false }]);

    // Now the human drags up 400px above bottom: atEnd becomes false and "toEnd" appears.
    env.scrollCalls.length = 0;
    const upEvent = { nativeEvent: { contentSize: { height: 1600 }, contentOffset: { y: 600 }, layoutMeasurement: { height: 600 } } };
    scroll.props.onScrollBeginDrag();
    scroll.props.onScroll(upEvent);
    scroll.props.onScrollEndDrag(upEvent);
    expect(shown.labels()).toContain(w.conv.toEnd);

    // Growing content must NOT pull the reader back down.
    scroll.props.onContentSizeChange();
    expect(env.scrollCalls).toHaveLength(0);

    // Tapping "toEnd" glides back to the bottom with animation when motion is enabled.
    shown.press(w.conv.toEnd).onPress();
    expect(env.scrollCalls).toEqual([{ animated: true }]);

    // An intermediate onScroll during that glide (no drag) must NOT detach following again.
    scroll.props.onScroll(upEvent);
    expect(shown.labels()).not.toContain(w.conv.toEnd);
    scroll.props.onContentSizeChange();
    expect(env.scrollCalls).toEqual([{ animated: true }, { animated: false }]);
  });

  it('detaches auto-follow when iOS status-bar tap jumps to top without a drag gesture', () => {
    const view: ChatView = {
      agent: 'claude', title: 'Bakery', turns: [turn({ started: at(11, 0) })],
      busy: true, cut: false, model: 'Model', effort: 'high', message: null, waiting: [], traces: [],
    };
    shown = mount(() => (
      <ChatScreen w={w} locale="en" now={at(12, 0)} chat={view} ask={null} answering={false} terminalHint={false} composer={null} reported={() => false} {...spies()} />
    ));
    const scroll = shown.all('ScrollView')[0];
    scroll.props.ref.current = { scrollToEnd: (o: unknown) => env.scrollCalls.push(o) };

    // Initial scrollable content size at bottom.
    scroll.props.onContentSizeChange(412, 1600);
    env.scrollCalls.length = 0;

    // iOS status-bar tap scrolls to y = 0 without firing onScrollBeginDrag.
    scroll.props.onScroll({ nativeEvent: { contentSize: { height: 1600 }, contentOffset: { y: 0 }, layoutMeasurement: { height: 600 } } });
    expect(shown.labels()).toContain(w.conv.toEnd);

    // Growing content must NOT pull the reader back to the bottom.
    scroll.props.onContentSizeChange(412, 1800);
    expect(env.scrollCalls).toHaveLength(0);
  });

  it('recovers auto-follow when React Native misses onMomentumScrollEnd', () => {
    vi.useFakeTimers();
    try {
      const view: ChatView = {
        agent: 'claude', title: 'Bakery', turns: [turn({ started: at(11, 0) })],
        busy: true, cut: false, model: 'Model', effort: 'high', message: null, waiting: [], traces: [],
      };
      shown = mount(() => (
        <ChatScreen w={w} locale="en" now={at(12, 0)} chat={view} ask={null} answering={false} terminalHint={false} composer={null} reported={() => false} {...spies()} />
      ));
      const scroll = shown.all('ScrollView')[0];
      scroll.props.ref.current = { scrollToEnd: (o: unknown) => env.scrollCalls.push(o) };

      // User flicks back to the bottom, momentum starts, onScroll lands at bottom, but onMomentumScrollEnd never fires.
      scroll.props.onMomentumScrollBegin();
      scroll.props.onScroll({ nativeEvent: { contentSize: { height: 1600 }, contentOffset: { y: 1000 }, layoutMeasurement: { height: 600 } } });
      // During active momentum, content growth does not fight the fling.
      scroll.props.onContentSizeChange(412, 1700);
      expect(env.scrollCalls).toHaveLength(0);

      // Once momentum goes idle without onMomentumScrollEnd, auto-follow recovers automatically.
      vi.advanceTimersByTime(300);
      expect(env.scrollCalls).toEqual([{ animated: false }]);
      env.scrollCalls.length = 0;

      // Subsequent streamed chunks keep following without requiring another gesture.
      scroll.props.onContentSizeChange(412, 1850);
      expect(env.scrollCalls).toEqual([{ animated: false }]);
    } finally {
      vi.useRealTimers();
    }
  });
});
