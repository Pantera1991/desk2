import { canReplay, clockAt, swarmBars, swarmEnd, type FlowRun, type Swarm, type SwarmBar } from "@desk2/protocol";
import { Pause, Play } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useTr } from "@/dc/useTr";

/** The whole way of a swarm goes by in this time. */
const WHOLE = 22_000;

export interface Replay {
  /** The moment looked at; null: as it is now. */
  at: number | null;
  playing: boolean;
  start: number;
  end: number;
  possible: boolean;
  play: () => void;
  pause: () => void;
  go: (at: number | null) => void;
}

const calm = () => typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

/** Plays a run from its start to the end, or to now. */
export function useReplay(run: FlowRun, now: number): Replay {
  const [at, setAt] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const start = run.startedMs;
  const end = swarmEnd(run, now);
  const last = useRef(end);
  last.current = end;
  useEffect(() => {
    if (!playing) return;
    // With less motion: a step a second instead of a smooth run.
    const every = calm() ? 1_000 : 100;
    const id = window.setInterval(() => {
      setAt((t) => {
        // It has just ended: a late tick must not begin it again.
        if (t == null) return t;
        const next = t + ((last.current - start) * every) / WHOLE;
        return next >= last.current ? last.current : next;
      });
    }, every);
    return () => window.clearInterval(id);
  }, [playing, start]);
  useEffect(() => {
    if (playing && at != null && at >= end) {
      setPlaying(false);
      setAt(null);
    }
  }, [playing, at, end]);
  return {
    at, playing, start, end,
    possible: canReplay(run),
    play: () => {
      setAt((t) => (t == null || t >= end ? start : t));
      setPlaying(true);
    },
    pause: () => setPlaying(false),
    go: (t) => {
      setPlaying(false);
      setAt(t == null || t >= end ? null : Math.max(start, t));
    },
  };
}

/** What one agent did, as pieces of a line from the start to the end. */
export const SwarmTrack = memo(function SwarmTrack({ bars, start, end }: { bars: SwarmBar[]; start: number; end: number }) {
  const place = (t: number) => ((t - start) / (end - start)) * 100;
  return (
    <span className="rj-pas">
      {bars.map((b, i) => (
        <i key={i} data-r={b.kind} style={{ left: `${place(b.from)}%`, width: `${place(b.to) - place(b.from)}%` }} />
      ))}
    </span>
  );
});

export function useBars(run: FlowRun, swarm: Swarm, end: number): Record<string, SwarmBar[]> {
  const ids = swarm.agents.map((a) => a.id).join();
  return useMemo(() => Object.fromEntries((ids ? ids.split(",") : []).map((id) => [id, swarmBars(run, id, end)])), [run, ids, end]);
}

/** From the start to now: a button that plays it and a slider that goes to any moment. */
export function SwarmReplay({ run, swarm, replay }: { run: FlowRun; swarm: Swarm; replay: Replay }) {
  const tr = useTr();
  const { at, playing, start, end, possible } = replay;
  const bars = useBars(run, swarm, end);
  const shown = at ?? end;
  const place = ((shown - start) / (end - start)) * 100;
  const step = Math.min(60_000, Math.max(1_000, Math.round((end - start) / 200)));
  return (
    <div className="rj-przebieg" data-powtorka={at != null}>
      <button type="button" className="btn-ghost btn-sm" disabled={!possible} title={possible ? undefined : tr("Ten przebieg nie ma zapisu do odtworzenia")} onClick={playing ? replay.pause : replay.play}>
        {playing ? <Pause size={13} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
        {playing ? tr("Zatrzymaj powtórkę") : tr("Odtwórz przebieg")}
      </button>
      <div className="rj-os">
        <div className="rj-pasy" aria-hidden="true">
          {swarm.agents.map((a) => (
            <SwarmTrack key={a.id} bars={bars[a.id] ?? []} start={start} end={end} />
          ))}
          <span className="rj-cien" style={{ left: `${place}%` }} />
          <span className="rj-glowka" style={{ left: `${place}%` }} />
        </div>
        <input
          type="range"
          min={0}
          max={end - start}
          step={step}
          value={Math.round(shown - start)}
          disabled={!possible}
          aria-label={tr("Chwila przebiegu")}
          aria-valuetext={clockAt(shown)}
          onChange={(e) => {
            const to = start + Number(e.target.value);
            // The last whole step may stand a little before the end: it means the end.
            replay.go(end - to < step ? null : to);
          }}
        />
      </div>
      {at != null ? (
        <button type="button" className="btn-ghost btn-sm rj-czas" onClick={() => replay.go(null)}>
          {clockAt(at)}
          <span className="muted">{run.endedMs != null ? tr("do końca") : tr("do teraz")}</span>
        </button>
      ) : (
        <span className="rj-czas caption muted mono">
          {clockAt(start)}–{clockAt(end)}
        </span>
      )}
    </div>
  );
}
