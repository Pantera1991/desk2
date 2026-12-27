import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ store: new Map<string, string>(), broken: false }));
vi.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => { if (env.broken) throw new Error('locked'); return env.store.get(k) ?? null; },
  setItemAsync: async (k: string, v: string) => { if (env.broken) throw new Error('full'); env.store.set(k, v); },
}));

/** The app as it is after a restart: nothing in memory. */
const start = async () => { vi.resetModules(); return import('./phoneEarsPref'); };

describe('recognition of speech by the phone in calls', () => {
  beforeEach(() => { env.store.clear(); env.broken = false; });

  it('is on until it is switched off, and stays off after a restart', async () => {
    const app = await start();
    expect(await app.loadPhoneEars()).toBe(true);
    expect(await app.savePhoneEars(false)).toBe(true);
    expect(await app.loadPhoneEars()).toBe(false);
    const again = await start();
    expect(await again.loadPhoneEars()).toBe(false);
    await again.savePhoneEars(true);
    expect(await (await start()).loadPhoneEars()).toBe(true);
  });

  it('a choice made while the old one is being read wins', async () => {
    const app = await start();
    const reading = app.loadPhoneEars();
    void app.savePhoneEars(false);
    expect(await reading).toBe(false);
  });

  it('does not listen when the setting cannot be read, and tells when it cannot be saved', async () => {
    const app = await start();
    await app.loadPhoneEars();
    env.broken = true;
    expect(await app.savePhoneEars(false)).toBe(false);
    expect(await app.loadPhoneEars()).toBe(true);
    expect(await (await start()).loadPhoneEars()).toBe(false);
  });
});

describe('the native side', () => {
  const read = (path: string) => readFileSync(resolve(import.meta.dirname, '../modules/desk-iroh', path), 'utf8');
  const kotlin = 'android/src/main/java/expo/modules/deskiroh/';

  it('makes no recognizer for a call in which it is off', () => {
    expect(read(`${kotlin}CallAudioEngine.kt`)).toContain('private val ears = if (phoneEars) PhoneEars(');
    expect(read(`${kotlin}DeskIrohModule.kt`)).toContain('phoneEars = phoneEars');
    expect(read('ios/CallAudioEngine.swift')).toContain('if phoneEars { ears = PhoneEars {');
    expect(read('ios/DeskIrohModule.swift')).toContain('phoneEars: phoneEars');
  });

  it('asks for the recognition on the device whenever the phone has the language', () => {
    const android = read(`${kotlin}PhoneEars.kt`);
    expect(android).toContain('answer(speaks(support.installedOnDeviceLanguages, language))');
    expect(android).toContain('if (place == EarPlace.DEVICE) SpeechRecognizer.createOnDeviceSpeechRecognizer(context) else SpeechRecognizer.createSpeechRecognizer(context)');
    expect(read('ios/PhoneEars.swift')).toContain('request.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition');
  });
});
