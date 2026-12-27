// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { hand, square } from "./fixtures";
import { Gestures } from "./gestures";
import type { LiveGestureId } from "./liveModel";
import type { Mode } from "./types";

const OPEN = hand("open");
const FIST = hand("rest");
const COVER = hand("open", 0, 0.5);
// Fingers half curled, the thumb away from them.
const CUP = hand("open").map((p, i) => ([8, 12, 16, 20].includes(i) ? { ...p, y: 0.6 - 0.15 } : p));

/** Plays poses, each for some milliseconds, and says what the engine did. */
function play(mode: Mode, poses: [typeof OPEN, number][], off: LiveGestureId[] = []) {
  const did: string[] = [];
  const none = () => undefined;
  const engine = new Gestures({ cardAt: none, focus: none, place: none }, { active: false, down: none, move: none, up: none }, {
    mode: () => mode, change: (next) => { did.push(next); }, gaze: () => null, error: vi.fn(), thumb: none, paused: () => false, pointer: () => false,
    coffee: () => did.push("coffee"), lock: () => did.push("lock"), enabled: (id) => !off.includes(id),
  });
  let now = 1000;
  for (const [landmarks, ms] of poses) {
    for (const end = now + ms; now < end; now += 50) engine.update([{ landmarks }], square, square, now, 0.05);
  }
  return did;
}

const CASES: [LiveGestureId, Mode, [typeof OPEN, number][], string][] = [
  ["C1", "asleep", [[OPEN, 700]], "desk"],
  ["C5", "desk", [[OPEN, 200], [FIST, 1200]], "asleep"],
  ["F1", "desk", [[FIST, 300], [CUP, 1200]], "coffee"],
  ["F2", "desk", [[COVER, 1200]], "lock"],
];

it.each(CASES)("%s works, and does nothing once it is turned off", (id, mode, poses, effect) => {
  expect(play(mode, poses)).toEqual([effect]);
  expect(play(mode, poses, [id])).toEqual([]);
  const others = CASES.map(([other]) => other).filter((other) => other !== id);
  expect(play(mode, poses, others)).toEqual([effect]);
});
