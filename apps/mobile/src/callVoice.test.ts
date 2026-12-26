import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));

import {
  checkVoiceAvailability,
  createCallVoice,
  iosAudioCategoryOptions,
  listenOptionsForPlatform,
  prepareAudioSessionForSpeech,
  ttsLanguageForPlatform,
  ttsOptionsForPlatform,
} from './callVoice';

describe('callVoice platform TTS options', () => {
  it('uses primary language subtag on Android so Locale.Builder().setLanguage does not throw', () => {
    expect(ttsLanguageForPlatform('pl-PL', 'android')).toBe('pl');
    expect(ttsLanguageForPlatform('en-US', 'android')).toBe('en');
    expect(ttsLanguageForPlatform('pl-PL', 'ios')).toBe('pl-PL');
    expect(ttsLanguageForPlatform('en-US', 'ios')).toBe('en-US');
  });

  it('enables useApplicationAudioSession on iOS to share the voice-processing AEC audio session', () => {
    expect(ttsOptionsForPlatform('pl-PL', 'ios')).toEqual({
      language: 'pl-PL',
      useApplicationAudioSession: true,
    });
    expect(ttsOptionsForPlatform('pl-PL', 'android')).toEqual({
      language: 'pl',
    });
  });

  it('configures iOS playAndRecord audio session with defaultToSpeaker when speaker is on', () => {
    const setCategoryIOS = vi.fn();
    const setAudioSessionActiveIOS = vi.fn();
    prepareAudioSessionForSpeech({ setCategoryIOS, setAudioSessionActiveIOS }, true, 'ios');
    expect(setCategoryIOS).toHaveBeenCalledWith(iosAudioCategoryOptions(true));
    expect(setCategoryIOS).toHaveBeenCalledWith({
      category: 'playAndRecord',
      categoryOptions: ['defaultToSpeaker', 'allowBluetooth'],
      mode: 'voiceChat',
    });
    expect(setAudioSessionActiveIOS).toHaveBeenCalledWith(true);

    setCategoryIOS.mockClear();
    prepareAudioSessionForSpeech({ setCategoryIOS, setAudioSessionActiveIOS }, false, 'ios');
    expect(setCategoryIOS).toHaveBeenCalledWith({
      category: 'playAndRecord',
      categoryOptions: ['allowBluetooth'],
      mode: 'voiceChat',
    });

    // No-op on Android.
    setCategoryIOS.mockClear();
    setAudioSessionActiveIOS.mockClear();
    prepareAudioSessionForSpeech({ setCategoryIOS, setAudioSessionActiveIOS }, true, 'android');
    expect(setCategoryIOS).not.toHaveBeenCalled();
    expect(setAudioSessionActiveIOS).not.toHaveBeenCalled();
  });

  it('detects missing TTS engine or missing voice for the requested language', async () => {
    expect(await checkVoiceAvailability({ getAvailableVoicesAsync: async () => [] }, 'pl-PL')).toBe('failed');
    expect(
      await checkVoiceAvailability(
        { getAvailableVoicesAsync: async () => [{ language: 'en-US' }, { language: 'de-DE' }] },
        'pl-PL',
      ),
    ).toBe('no-voice');
    expect(
      await checkVoiceAvailability(
        { getAvailableVoicesAsync: async () => [{ language: 'en-US' }, { language: 'pl-PL' }] },
        'pl-PL',
      ),
    ).toBe('ok');
    expect(
      await checkVoiceAvailability(
        { getAvailableVoicesAsync: async () => [{ language: 'pl' }] },
        'pl-PL',
      ),
    ).toBe('ok');
  });

  it('enables continuous microphone streaming on Android to avoid start/stop recognition beeps', () => {
    expect(listenOptionsForPlatform({ speaker: false, lang: 'pl-PL' }, 'android')).toMatchObject({
      lang: 'pl-PL',
      continuous: true,
      interimResults: true,
    });
    expect(listenOptionsForPlatform({ speaker: false, lang: 'pl-PL' }, 'ios')).toMatchObject({
      lang: 'pl-PL',
      continuous: false,
      iosVoiceProcessingEnabled: true,
      iosCategory: { category: 'playAndRecord', categoryOptions: ['allowBluetooth'], mode: 'voiceChat' },
    });
  });

  it('bounds waiting on a hung native Speech.stop() and stops hung speech on timeout', async () => {
    vi.useFakeTimers();
    try {
      const recognition = {
        requestPermissionsAsync: vi.fn(async () => ({ granted: true })) as any,
        addListener: vi.fn(() => ({ remove: vi.fn() })) as any,
        start: vi.fn(),
        stop: vi.fn(),
        abort: vi.fn(),
        setCategoryIOS: vi.fn(),
        setAudioSessionActiveIOS: vi.fn(),
      };
      // Native Speech.stop() never resolves on the first call, simulating a stuck OS bridge.
      const stop = vi.fn<() => Promise<void>>()
        .mockImplementationOnce(() => new Promise<void>(() => {}))
        .mockResolvedValue(undefined);
      const speak = vi.fn();
      const speech = {
        speak,
        stop,
        getAvailableVoicesAsync: vi.fn(async () => [{ language: 'pl-PL' }]),
      };
      const voice = createCallVoice(recognition, speech, {
        stopWaitMs: 300,
        speakTimeoutMs: () => 500,
      });

      voice.stopSpeaking();
      expect(stop).toHaveBeenCalledTimes(1);

      const onDone = vi.fn();
      const onError = vi.fn();
      voice.speak(['Wszystko gotowe.'], onDone, 'pl-PL', { speaker: true, onError });

      // Must not stay stuck waiting forever for the hung stop().
      await vi.advanceTimersByTimeAsync(299);
      expect(speak).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2);
      expect(speak).toHaveBeenCalledTimes(1);
      expect(speak.mock.calls[0][0]).toBe('Wszystko gotowe.');

      // If native TTS never fires onDone/onError, timeout reports error, calls onDone, and stops TTS.
      await vi.advanceTimersByTimeAsync(500);
      expect(onError).toHaveBeenCalledWith('timeout');
      expect(onDone).toHaveBeenCalledTimes(1);
      expect(stop).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
