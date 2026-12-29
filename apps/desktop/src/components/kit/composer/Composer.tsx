import { useEffect, useRef } from "react";
import { EverySecond } from "@/components/EverySecond";
import { api } from "@/lib/api";
import { runClock, type LightState, type LiveState } from "@/lib/composerLight";
import { LiveLevel, nextCaption, prefersStill, type LiveCaption } from "@/lib/liveStage";
import { restOutOfView } from "@/lib/restOutOfView";
import "./composer.css";

const FRAME_MS = 1000 / 30;

/**
 * The light of the message field. The colours and the slow drift are in CSS; here it only rises with the voice, so
 * nothing runs in JavaScript unless somebody speaks or is listened to.
 */
export function ComposerLight({ state }: { state: LightState }) {
  const rise = useRef<HTMLDivElement>(null);
  const voice = state === "listening" || state === "dictating" ? "listening" : state === "speaking" ? "speaking" : null;

  useEffect(() => {
    const el = rise.current;
    if (!el || !voice || prefersStill()) return;
    const loudness = new LiveLevel();
    let over = false;
    const offs: (() => void)[] = [];
    const keep = (sub: Promise<() => void>) => void sub.then((off) => (over ? off() : offs.push(off))).catch(() => {});
    if (voice === "listening") keep(api.onVoiceLevel((ev) => loudness.heard(ev.muted ? 0 : ev.level, performance.now())));
    else keep(api.onVoiceOutputLevel((ev) => loudness.played(ev.level, performance.now())));
    let level = 0;
    let last = 0;
    let raf = requestAnimationFrame(function tick(at) {
      raf = requestAnimationFrame(tick);
      if (at - last < FRAME_MS - 2) return;
      last = at;
      const goal = loudness.at(voice, at);
      level += (goal - level) * (goal > level ? 0.45 : 0.18);
      el.style.transform = `scaleY(${(0.72 + Math.min(1, level) * 0.73).toFixed(3)})`;
    });
    return () => {
      over = true;
      cancelAnimationFrame(raf);
      offs.forEach((off) => off());
      el.style.transform = "";
    };
  }, [voice]);

  return (
    <div className="cl-light" ref={restOutOfView} aria-hidden="true">
      <div className="cl-halo"><i /><i /><i /></div>
      <div className="cl-aura"><div ref={rise}><i /><i /><i /></div></div>
      <div className="cl-ring" />
    </div>
  );
}

/** Who works, on what and for how long, or that the prompt is being improved. Without `title` it folds and keeps its last words for that moment. */
export function ComposerWork({ title, step, since }: { title: string; step?: string; since?: number }) {
  const shown = useRef({ title, step, since });
  if (title) shown.current = { title, step, since };
  const now = shown.current;
  return (
    <div className="cl-state" data-open={!!title}>
      <div>
        <div className="cl-row">
          <span className="cl-sign" data-state={now.since === undefined ? "thinking" : "working"} aria-hidden="true" />
          <b>{now.title}</b>
          {now.step && <span className="cl-step" title={now.step}>{now.step}</span>}
          <span className="grow" />
          {title && now.since !== undefined && <span className="cl-clock"><EverySecond>{() => runClock(Date.now() - now.since!)}</EverySecond></span>}
        </div>
      </div>
    </div>
  );
}

/** The last words of a live conversation. A note about the state ("Słucham, mów teraz") does not wipe them out. */
export function ComposerCaption({ text, mode }: { text: string; mode: LiveState }) {
  const said = useRef<LiveCaption | null>(null);
  said.current = nextCaption(said.current, { text, mode });
  return said.current && <p className="cl-caption" aria-live="polite">{said.current.text}</p>;
}
