// Efekty dzwiekowe syntezowane w Web Audio (oscylatory, szum, filtry, obwiednie). Bez plikow audio.
export const VOLUME = 0.35; // jedna stala glosnosci
/** Kept running after the end of a sound, so that the speaker plays it out. */
const TAIL_MS = 1000;
/** A sound that could not start in this time is late: it would no longer belong to its gesture. */
const LATE_MS = 1000;
let ctx: AudioContext;
let master: GainNode;
let onPlay: ((ms: number) => void) | undefined;
let quietAt = 0;
let quietTimer: ReturnType<typeof setTimeout> | undefined;
/** Told to rest: `state` still says "running" for a moment, and a sound played then would be cut. */
let resting = true;

/** Opens nothing: a running AudioContext holds the speaker, and with it the computer awake. */
export function initSfx(muteMic: (ms: number) => void) {
  onPlay = muteMic;
}

function open() {
  if (ctx) return;
  const Audio = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Audio) return;
  ctx = new Audio();
  master = ctx.createGain();
  master.gain.value = VOLUME;
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 9000; master.connect(lp); lp.connect(ctx.destination);
}

/** Lets the speaker go once everything asked for so far has played. */
function restAfter(ms: number) {
  quietAt = Math.max(quietAt, performance.now() + ms);
  clearTimeout(quietTimer);
  quietTimer = setTimeout(() => {
    resting = true;
    void ctx.suspend().catch(() => undefined);
  }, quietAt - performance.now());
}

type ToneOptions = { type?: OscillatorType; g?: number; a?: number; to?: number | null; pan?: number; detune?: number };
type NoiseOptions = { f0?: number; f1?: number; q?: number; g?: number; type?: BiquadFilterType; pan?: number };
function tone(f: number, t: number, dur: number, { type = 'sine', g = 0.2, a = 0.01, to = null, pan = 0, detune = 0 }: ToneOptions = {}) {
  const o = ctx.createOscillator(), e = ctx.createGain(), p = ctx.createStereoPanner();
  o.type = type; o.frequency.setValueAtTime(f, t); if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur); o.detune.value = detune;
  e.gain.setValueAtTime(0.0001, t); e.gain.exponentialRampToValueAtTime(g, t + a); e.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  p.pan.value = pan; o.connect(e); e.connect(p); p.connect(master); o.start(t); o.stop(t + dur + 0.05);
}
function noise(t: number, dur: number, { f0 = 1000, f1 = 4000, q = 1.2, g = 0.1, type = 'bandpass', pan = 0 }: NoiseOptions = {}) {
  const n = Math.floor(ctx.sampleRate * dur), b = ctx.createBuffer(1, n, ctx.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  const s = ctx.createBufferSource(); s.buffer = b; const f = ctx.createBiquadFilter(); f.type = type; f.Q.value = q;
  f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(f1, t + dur);
  const e = ctx.createGain(); e.gain.setValueAtTime(0.0001, t); e.gain.exponentialRampToValueAtTime(g, t + dur * 0.3); e.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  const p = ctx.createStereoPanner(); p.pan.value = pan; s.connect(f); f.connect(e); e.connect(p); p.connect(master); s.start(t);
}
const SOUNDS = {
  wake(t: number) { // narastajacy blyszczacy akord (Cmaj9) + szum rosnacy + niski swell
    [523.25, 659.25, 783.99, 987.77, 1318.5, 1567.98].forEach((f, i) => { tone(f, t + i * 0.07, 1.6, { g: 0.07, a: 0.04, detune: -4 }); tone(f * 1.005, t + i * 0.07, 1.4, { type: 'triangle', g: 0.03, a: 0.04 }); });
    noise(t, 0.9, { f0: 600, f1: 7000, q: 0.8, g: 0.07, type: 'highpass' }); tone(130.8, t, 1.5, { g: 0.12, a: 0.5 }); tone(65.4, t, 1.8, { g: 0.1, a: 0.6 });
    return 1.8;
  },
  whoosh(t: number, { pan = 0 } = {}) { noise(t, 0.28, { f0: 700, f1: 3200, q: 1.5, g: 0.06, pan }); return 0.3; },
  tick(t: number) { tone(2600, t, 0.05, { g: 0.05, type: 'triangle' }); return 0.08; },
  grab(t: number) { tone(480, t, 0.1, { g: 0.12, to: 760 }); tone(960, t, 0.06, { g: 0.03 }); return 0.15; },
  release(t: number) { tone(760, t, 0.14, { g: 0.1, to: 420 }); return 0.2; },
  open(t: number) { tone(660, t, 0.35, { g: 0.1 }); tone(990, t + 0.05, 0.4, { g: 0.08 }); tone(2640, t + 0.08, 0.25, { g: 0.04, type: 'triangle' }); noise(t, 0.25, { f0: 1500, f1: 6000, g: 0.04, type: 'highpass' }); return 0.5; },
  dissolve(t: number) { noise(t, 1.0, { f0: 6000, f1: 300, q: 0.9, g: 0.12 }); [3000, 2400, 1900, 1500, 1100].forEach((f, i) => tone(f, t + i * 0.09, 0.4, { g: 0.04, type: 'triangle' })); tone(180, t, 0.9, { g: 0.1, to: 70 }); return 1.1; },
  listenOn(t: number) { tone(880, t, 0.1, { g: 0.07 }); tone(1320, t + 0.05, 0.12, { g: 0.05 }); return 0.2; },
  listenOff(t: number) { tone(1320, t, 0.08, { g: 0.05 }); tone(880, t + 0.05, 0.12, { g: 0.06 }); return 0.2; },
  toast(t: number) { tone(1046.5, t, 0.3, { g: 0.07 }); tone(1318.5, t + 0.09, 0.4, { g: 0.06 }); return 0.55; },
  close(t: number) { tone(520, t, 0.18, { g: 0.08, to: 300 }); return 0.25; },
};
export function sfx(name: keyof typeof SOUNDS, opt?: { pan?: number }) {
  const failed = (error: unknown) => console.warn('sfx', name, error);
  const play = () => {
    const duration = SOUNDS[name](ctx.currentTime + 0.01, opt) * 1000;
    restAfter(duration + TAIL_MS);
    onPlay?.(duration + 250);
  };
  try {
    open();
    if (!ctx) return;
    if (ctx.state === 'running' && !resting) return play();
    // The clock of a sleeping context stands, so the sound is laid out only when it runs: nothing of it is lost.
    const asked = performance.now();
    restAfter(LATE_MS + TAIL_MS);
    void ctx.resume().then(() => {
      if (performance.now() - asked > LATE_MS) return restAfter(0);
      resting = false;
      play();
    }).catch(failed);
  } catch (error) {
    failed(error);
  }
}
