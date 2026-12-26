import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));

import {
  checkVoiceAvailability,
  iosAudioCategoryOptions,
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
});
