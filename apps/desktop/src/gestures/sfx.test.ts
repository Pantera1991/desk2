import { afterEach, beforeEach, expect, it, vi } from "vitest";

const param = () => ({ value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() });
const starts: number[] = [];
const made: FakeContext[] = [];
/** Like a real one: it is created asleep, and `suspend` takes effect only after a moment. */
class FakeContext {
  state = "suspended";
  currentTime = 5;
  sampleRate = 100;
  destination = {};
  constructor() { made.push(this); }
  resume = vi.fn(async () => { await Promise.resolve(); this.state = "running"; });
  suspend = vi.fn(async () => { await Promise.resolve(); this.state = "suspended"; });
  private node = () => ({
    gain: param(), frequency: param(), detune: param(), pan: param(), Q: param(), connect: vi.fn(), stop: vi.fn(),
    start: (at: number) => { expect(this.state).toBe("running"); starts.push(at); },
  });
  createGain = this.node;
  createBiquadFilter = this.node;
  createOscillator = this.node;
  createStereoPanner = this.node;
}

const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  starts.length = made.length = 0;
  vi.stubGlobal("window", { AudioContext: FakeContext });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("holds the speaker only while it plays: a running context keeps the Mac awake", async () => {
  const { initSfx, sfx } = await import("./sfx");
  const mute = vi.fn();
  initSfx(mute);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(made).toHaveLength(0);

  sfx("release");
  await settle();
  expect(starts).toEqual([5.01]);
  expect(mute).toHaveBeenCalledExactlyOnceWith(450);
  // The next one, soon after, plays at once and moves the rest further.
  await vi.advanceTimersByTimeAsync(900);
  sfx("release");
  expect(starts).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1100);
  expect(made[0].state).toBe("running");
  await vi.advanceTimersByTimeAsync(2000);
  expect(made[0].state).toBe("suspended");

  sfx("tick");
  await settle();
  expect(starts).toHaveLength(3);
  expect(made).toHaveLength(1);
});

it("a sound asked for while the speaker is being let go wakes it first", async () => {
  const { sfx } = await import("./sfx");
  sfx("release");
  await settle();
  made[0].suspend.mockImplementationOnce(async () => {
    sfx("tick"); // `state` still says "running"
    made[0].state = "suspended";
  });
  await vi.advanceTimersByTimeAsync(3000);
  expect(made[0].resume).toHaveBeenCalledTimes(2);
  expect(starts).toHaveLength(2);
});
