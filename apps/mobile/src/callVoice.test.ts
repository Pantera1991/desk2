import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));

import { ttsLanguageForPlatform, ttsOptionsForPlatform } from './callVoice';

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
});
