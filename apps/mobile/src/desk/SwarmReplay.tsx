import { canReplay, clockAt, swarmBars, swarmEnd, type FlowRun, type Swarm, type SwarmBar, type SwarmWords } from '@desk2/protocol';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View, type GestureResponderEvent } from 'react-native';
import { useTheme } from '../theme';
import { C, Pill, SwarmLogo } from './swarmParts';
import { ICON, STRONG, T, themed } from './ui';

/** The whole way of a swarm goes by in this time, as on the computer. */
const WHOLE = 22_000;

export interface Replay {
  /** The moment looked at; null: as it is now. */
  at: number | null;
  playing: boolean; start: number; end: number; possible: boolean;
  play: () => void; pause: () => void; go: (at: number | null) => void;
}

/** Plays a run from its start to the end, or to now. */
export function useReplay(run: FlowRun, now: number): Replay {
  const { reducedMotion, appActive = true } = useTheme();
  const [at, setAt] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const start = run.startedMs;
  const end = swarmEnd(run, now);
  const last = useRef(end);
  last.current = end;
  const runs = playing && appActive;
  useEffect(() => {
    if (!runs) return;
    // With less motion: a step a second instead of a smooth run.
    const every = reducedMotion ? 1000 : 100;
    // Null: it has just ended, and a late tick must not begin it again.
    const timer = setInterval(() => setAt((t) => (t === null ? t : Math.min(last.current, t + ((last.current - start) * every) / WHOLE))), every);
    return () => clearInterval(timer);
  }, [reducedMotion, runs, start]);
  useEffect(() => {
    if (playing && at !== null && at >= end) { setPlaying(false); setAt(null); }
  }, [at, end, playing]);
  return {
    at, playing, start, end, possible: canReplay(run),
    play: () => { setAt((t) => (t === null || t >= end ? start : t)); setPlaying(true); },
    pause: () => setPlaying(false),
    go: (t) => { setPlaying(false); setAt(t === null || t >= end ? null : Math.max(start, t)); },
  };
}

const share = (t: number, start: number, end: number) => ((t - start) / (end - start)) * 100;

/** What each agent did, as pieces of a line from the start to the end. */
const Track = memo(function Track({ agent, bars, start, end }: { agent: string; bars: SwarmBar[]; start: number; end: number }) {
  const color = { work: C.accent, wait: C.edge, ask: C.waiting, test: C.minus };
  return (
    <View style={s.track}>
      <SwarmLogo agent={agent} size={16} />
      <View style={s.line}>
        {bars.map((b) => (
          <View key={b.from} style={{ position: 'absolute', top: 0, bottom: 0, borderRadius: 1, backgroundColor: color[b.kind], left: `${share(b.from, start, end)}%`, width: `${share(b.to, start, end) - share(b.from, start, end)}%` }} />
        ))}
      </View>
    </View>
  );
});

/** A finger that moves to the side leads the replay; one that moves up or down still scrolls the page. */
export function SwarmReplay({ run, swarm, replay, words }: { run: FlowRun; swarm: Swarm; replay: Replay; words: SwarmWords }) {
  const { tr } = words;
  const { at, playing, start, end, possible } = replay;
  const ids = swarm.agents.map((a) => a.id).join();
  const bars = useMemo(() => Object.fromEntries((ids ? ids.split(',') : []).map((id) => [id, swarmBars(run, id, end)])), [end, ids, run]);
  const [width, setWidth] = useState(0);
  const from = useRef({ x: 0, moved: false });
  const place = share(at ?? end, start, end);
  const lead = (x: number) => {
    if (!width) return;
    const part = Math.min(1, Math.max(0, x / width));
    // The very end means now, not the moment before it.
    replay.go(part > 0.985 ? null : start + part * (end - start));
  };
  const step = (n: number) => replay.go(at === null && n > 0 ? null : (at ?? end) + (n * (end - start)) / 20);
  return (
    <>
      <View style={s.top}>
        <T style={s.clock}>{clockAt(at ?? end)}</T>
        <Pill d={playing ? ICON.pause : ICON.play} label={playing ? tr('Zatrzymaj') : tr('Odtwórz')} say={playing ? tr('Zatrzymaj powtórkę') : tr('Odtwórz przebieg')} disabled={!possible} onPress={playing ? replay.pause : replay.play} />
      </View>
      {possible ? null : <T look="xs" muted>{tr('Ten przebieg nie ma zapisu do odtworzenia')}</T>}
      <View style={{ gap: 4 }}>
        {swarm.agents.map((a) => <Track key={a.id} agent={a.agent} bars={bars[a.id] ?? []} start={start} end={end} />)}
        <View
          accessible accessibilityRole="adjustable" accessibilityLabel={tr('Chwila przebiegu')} accessibilityValue={{ text: clockAt(at ?? end) }} accessibilityState={{ disabled: !possible }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]} onAccessibilityAction={(e) => { if (possible) step(e.nativeEvent.actionName === 'increment' ? 1 : -1); }}
          onLayout={(e) => setWidth(e.nativeEvent.layout.width)} style={s.over}
          onStartShouldSetResponder={() => possible} onResponderGrant={(e: GestureResponderEvent) => { from.current = { x: e.nativeEvent.locationX, moved: false }; }}
          onResponderMove={(e: GestureResponderEvent) => {
            const x = e.nativeEvent.locationX;
            if (!from.current.moved && Math.abs(x - from.current.x) < 4) return;
            from.current.moved = true;
            lead(x);
          }}
          onResponderRelease={(e: GestureResponderEvent) => { if (!from.current.moved) lead(e.nativeEvent.locationX); }}
        >
          <View pointerEvents="none" style={[s.shade, { left: `${place}%` }]} />
          <View pointerEvents="none" style={[s.head, { left: `${place}%` }]} />
        </View>
      </View>
    </>
  );
}

const s = themed(() => StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  clock: { fontSize: 14, lineHeight: 20, ...STRONG },
  track: { height: 16, flexDirection: 'row', alignItems: 'center', gap: 8 },
  line: { flex: 1, height: 4 },
  over: { position: 'absolute', left: 24, right: 0, top: -4, bottom: -4 },
  shade: { position: 'absolute', top: 0, bottom: 0, right: 0, backgroundColor: C.card, opacity: 0.72 },
  head: { position: 'absolute', top: 0, bottom: 0, width: 2, marginLeft: -1, borderRadius: 1, backgroundColor: C.text },
}));
