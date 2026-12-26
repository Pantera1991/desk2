import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));

import {
  checkVoiceAvailability,
  createAndroidCallSpeechAdapter,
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
        requestMicrophonePermissionsAsync: vi.fn(async () => ({ granted: true })) as any,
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

  it('asks only for the microphone when the phone may not recognize speech', async () => {
    const recognition = {
      requestPermissionsAsync: vi.fn(async () => ({ granted: false })) as any,
      requestMicrophonePermissionsAsync: vi.fn(async () => ({ granted: true })) as any,
      addListener: vi.fn() as any, start: vi.fn(), stop: vi.fn(), abort: vi.fn(),
    };
    const voice = createCallVoice(recognition, { speak: vi.fn(), stop: vi.fn(async () => {}) });
    expect(await voice.requestPermissions(false)).toBe(true);
    expect(recognition.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(await voice.requestPermissions()).toBe(false);
  });

  it('Android call speech adapter plays chunks via DeskCalls USAGE_VOICE_COMMUNICATION TTS, queues, stops, checks voices and times out', async () => {
    vi.useFakeTimers();
    try {
      const listeners = new Map<string, Array<(p: any) => void>>();
      const emit = (ev: string, payload: any) => listeners.get(ev)?.forEach((fn) => fn(payload));
      const speakCall = vi.fn(async (_id: string, _text: string, _lang: string) => {});
      const stopCallSpeech = vi.fn(async () => {});
      const getCallSpeechVoices = vi.fn(async () => [{ language: 'pl-PL' }, { language: 'en-US' }]);
      const adapter = createAndroidCallSpeechAdapter({
        speakCall,
        stopCallSpeech,
        getCallSpeechVoices,
        addListener: (ev, fn) => {
          const list = listeners.get(ev) ?? [];
          list.push(fn);
          listeners.set(ev, list);
          return { remove: () => void list.splice(list.indexOf(fn), 1) };
        },
      });
      const recognition = {
        requestPermissionsAsync: vi.fn(async () => ({ granted: true })) as any,
        requestMicrophonePermissionsAsync: vi.fn(async () => ({ granted: true })) as any,
        addListener: vi.fn(() => ({ remove: vi.fn() })) as any,
        start: vi.fn(),
        stop: vi.fn(),
        abort: vi.fn(),
      };
      const voice = createCallVoice(recognition, adapter, {
        stopWaitMs: 50,
        speakTimeoutMs: () => 400,
      });

      // 1) Multi-chunk queueing with language choice and onDone after the final chunk.
      const onDone = vi.fn();
      const onError = vi.fn();
      voice.speak(['Pierwsze zdanie.', 'Drugie zdanie.'], onDone, 'pl-PL', { speaker: false, onError });
      await vi.advanceTimersByTimeAsync(0);
      expect(speakCall).toHaveBeenCalledTimes(1);
      expect(speakCall.mock.calls[0][1]).toBe('Pierwsze zdanie.');
      expect(speakCall.mock.calls[0][2]).toBe('pl-PL');
      emit('onCallSpeechDone', { id: speakCall.mock.calls[0][0] });
      expect(speakCall).toHaveBeenCalledTimes(2);
      expect(speakCall.mock.calls[1][1]).toBe('Drugie zdanie.');
      emit('onCallSpeechDone', { id: speakCall.mock.calls[1][0] });
      expect(onDone).toHaveBeenCalledTimes(1);
      expect(onError).not.toHaveBeenCalled();

      // 2) Native error surfaces 'failed' and calls onDone.
      const errDone = vi.fn();
      const errCb = vi.fn();
      voice.speak(['Błąd'], errDone, 'pl-PL', { onError: errCb });
      await vi.advanceTimersByTimeAsync(0);
      emit('onCallSpeechError', { id: speakCall.mock.calls[2][0] });
      expect(errCb).toHaveBeenCalledWith('failed');
      expect(errDone).toHaveBeenCalledTimes(1);

      // 3) Timeout stops native call speech and reports 'timeout'.
      const toDone = vi.fn();
      const toErr = vi.fn();
      voice.speak(['Cisza'], toDone, 'pl-PL', { onError: toErr });
      await vi.advanceTimersByTimeAsync(410);
      expect(toErr).toHaveBeenCalledWith('timeout');
      expect(toDone).toHaveBeenCalledTimes(1);
      expect(stopCallSpeech).toHaveBeenCalled();

      // 4) Missing language voice is still reported via getCallSpeechVoices.
      expect(await checkVoiceAvailability(adapter, 'de-DE')).toBe('no-voice');
      expect(await checkVoiceAvailability(adapter, 'pl-PL')).toBe('ok');
    } finally {
      vi.useRealTimers();
    }
  });
});
