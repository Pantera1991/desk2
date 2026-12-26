import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => new Map<string, string>());
vi.mock('expo-secure-store', () => ({
  getItemAsync: vi.fn(async (k: string) => store.get(k) ?? null),
  setItemAsync: vi.fn(async (k: string, v: string) => { store.set(k, v); }),
}));

import { loadOwnCallSpeaker, saveOwnCallSpeaker } from './callSpeakerPref';

describe('callSpeakerPref', () => {
  beforeEach(() => store.clear());

  it('defaults manual "Mów do Desk" calls to earpiece/headset (false) and remembers the user choice', async () => {
    expect(await loadOwnCallSpeaker()).toBe(false);
    await saveOwnCallSpeaker(true);
    expect(await loadOwnCallSpeaker()).toBe(true);
    await saveOwnCallSpeaker(false);
    expect(await loadOwnCallSpeaker()).toBe(false);
  });
});
