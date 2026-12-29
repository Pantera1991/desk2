/**
 * The two themes of the phone, Obsydian and Papier, with the values of the same roles on the computer (`desk-proto.css`).
 * Green works, amber waits for the owner or is about to end, red is an error. Nothing else has these colours.
 */
export type LookId = 'obsidian' | 'light';

const OBSIDIAN = {
  /** Behind everything; the screen; the inside of a conversation and of a well in a card; the bar of tabs. */
  stage: '#0A0A0B', bg: '#0E0E10', canvas: '#0E0E10', rail: '#121215',
  card: '#17171B', raised: '#1F1F24',
  line: 'rgba(255,255,255,0.08)', edge: 'rgba(255,255,255,0.15)',
  text: '#F2F2F5', muted: '#B8B8C2', subtle: '#9A9AA6',
  accent: '#8EA8CF', tint: 'rgba(142,168,207,0.13)', demo: 'rgba(142,168,207,0.13)',
  /** The one main thing to do on a screen. */
  cta: '#F2F2F5', ink: '#0A0A0B',
  waiting: '#DEB055', waitingTint: 'rgba(222,176,85,0.10)', waitingEdge: 'rgba(222,176,85,0.32)', waitingLine: 'rgba(222,176,85,0.50)', waitingRing: 'rgba(222,176,85,0.22)',
  done: '#5CC292', doneTint: 'rgba(92,194,146,0.13)', doneEdge: 'rgba(92,194,146,0.32)',
  minus: '#E5827E', minusTint: 'rgba(229,130,126,0.13)', minusEdge: 'rgba(229,130,126,0.32)',
  /** An empty part of a meter; what the user wrote; the field for writing. */
  track: '#2A2A31', mine: '#1F1F24', field: '#17171B',
  scrim: 'rgba(0,0,0,0.55)',
  /** The surfaces of a conversation: the page, a card, a thing inside of it, a second button; what the user wrote. */
  p0: '#0E0E10', p1: '#17171B', p2: '#1F1F24', p3: '#2A2A31', said: '#1F1F24',
  /** Green, red and the accent as small letters on those surfaces. */
  plusText: '#5CC292', minusText: '#E5827E', accentText: '#8EA8CF',
};

const PAPER: typeof OBSIDIAN = {
  stage: '#ECECEF', bg: '#F7F7F8', canvas: '#F7F7F8', rail: '#F1F1F4',
  card: '#FFFFFF', raised: '#EFEFF3',
  line: 'rgba(15,23,42,0.09)', edge: 'rgba(15,23,42,0.17)',
  text: '#111114', muted: '#44444D', subtle: '#5E5E68',
  accent: '#365694', tint: 'rgba(54,86,148,0.13)', demo: 'rgba(54,86,148,0.13)',
  cta: '#111114', ink: '#FFFFFF',
  waiting: '#7B4A04', waitingTint: 'rgba(123,74,4,0.08)', waitingEdge: 'rgba(123,74,4,0.32)', waitingLine: 'rgba(123,74,4,0.50)', waitingRing: 'rgba(123,74,4,0.20)',
  done: '#226845', doneTint: 'rgba(34,104,69,0.13)', doneEdge: 'rgba(34,104,69,0.32)',
  minus: '#AC2828', minusTint: 'rgba(172,40,40,0.13)', minusEdge: 'rgba(172,40,40,0.32)',
  track: '#DFDFE6', mine: '#EFEFF3', field: '#FFFFFF',
  scrim: 'rgba(17,17,19,0.35)',
  p0: '#F7F7F8', p1: '#FFFFFF', p2: '#EFEFF3', p3: '#E2E2E9', said: '#E9E9EE',
  plusText: '#226845', minusText: '#AC2828', accentText: '#365694',
};

export const LOOKS: Record<LookId, typeof OBSIDIAN> = { obsidian: OBSIDIAN, light: PAPER };

/** A terminal is dark in both themes, like on the computer. */
export const TERMINAL = { bg: '#060709', text: '#D4D4D8' };

let now: LookId = 'obsidian';

/** `ThemeProvider` calls it before it draws its children, so everything under it has the colours of one theme. */
export function setColors(look: LookId) { now = look; }

/** The colours of the theme that is on. Read while drawing, never when a file loads. */
export const C = Object.defineProperties({}, Object.fromEntries(
  Object.keys(OBSIDIAN).map((name) => [name, { enumerable: true, get: () => LOOKS[now][name as keyof typeof OBSIDIAN] }]),
)) as Readonly<typeof OBSIDIAN>;

/** A style sheet with colours in it: made once for each theme. */
export function themed<T extends object>(make: () => T): T {
  const made: Partial<Record<LookId, T>> = {};
  return new Proxy({} as T, { get: (_, name) => (made[now] ??= make())[name as keyof T] });
}
