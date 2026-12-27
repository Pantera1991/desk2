// The phone's voice for a call: the platform speech recognizer (expo-speech-recognition)
// and the platform voice for the reply (expo-speech), both in the language of the app. Kept behind a small
// interface so the call hook and its logic never touch the native modules directly.
import { Platform } from 'react-native';
import type { CallAlerts } from './callAlerts';

export const CALL_LANG = 'pl-PL';
/** The language to hear and to speak for the language of the app. */
export const speechLang = (locale: string) => (locale === 'en' ? 'en-US' : CALL_LANG);

/**
 * Normalizes the language passed to `expo-speech`.
 * On Android, `expo-speech` passes `language` to `Locale.Builder().setLanguage(...)`, which throws
 * `IllformedLocaleException` for BCP-47 tags containing a region (`pl-PL`, `en-US`) and falls back
 * to the system default locale. Passing the primary subtag (`pl`, `en`) selects the right voice.
 */
export function ttsLanguageForPlatform(lang: string, os: string = Platform.OS): string {
  const clean = lang.trim() || CALL_LANG;
  if (os === 'android') return clean.split(/[-_]/)[0] || 'pl';
  return clean;
}

/** Platform-specific `expo-speech` options so iOS shares the voice-processing audio session (AEC). */
export function ttsOptionsForPlatform(lang: string, os: string = Platform.OS): { language: string; useApplicationAudioSession?: boolean } {
  const language = ttsLanguageForPlatform(lang, os);
  return os === 'ios' ? { language, useApplicationAudioSession: true } : { language };
}

/** iOS AVAudioSession configuration shared by recognition and speech playback. */
export function iosAudioCategoryOptions(speaker: boolean): {
  category: 'playAndRecord';
  categoryOptions: Array<'defaultToSpeaker' | 'allowBluetooth'>;
  mode: 'voiceChat';
} {
  return {
    category: 'playAndRecord',
    categoryOptions: speaker ? ['defaultToSpeaker', 'allowBluetooth'] : ['allowBluetooth'],
    mode: 'voiceChat',
  };
}

/**
 * Ensures the iOS audio session is in `playAndRecord` (`voiceChat`, with `defaultToSpeaker` when
 * `speaker` is enabled) before `AVSpeechSynthesizer` starts speaking. Without this, TTS played
 * while muted or before recognition setup can fall back to `.soloAmbient` (silenced by the
 * hardware mute switch) or route to the quiet top earpiece.
 */
export function prepareAudioSessionForSpeech(
  recognition: {
    setCategoryIOS?: (opts: ReturnType<typeof iosAudioCategoryOptions>) => void;
    setAudioSessionActiveIOS?: (active: boolean) => void;
  },
  speaker: boolean,
  os: string = Platform.OS,
): void {
  if (os !== 'ios') return;
  try {
    recognition.setCategoryIOS?.(iosAudioCategoryOptions(speaker));
    recognition.setAudioSessionActiveIOS?.(true);
  } catch {
    // Best-effort: older builds or simulators may not support explicit category changes.
  }
}

export type SpeakErrorReason = 'failed' | 'no-voice' | 'timeout';

/** Checks whether the OS TTS engine has any voice matching the requested language subtag. */
export async function checkVoiceAvailability(
  speech: { getAvailableVoicesAsync?: () => Promise<Array<{ language?: string }>> },
  lang: string,
): Promise<'ok' | 'failed' | 'no-voice'> {
  if (typeof speech.getAvailableVoicesAsync !== 'function') return 'ok';
  try {
    const voices = await speech.getAvailableVoicesAsync();
    if (!Array.isArray(voices)) return 'ok';
    if (voices.length === 0) return 'failed';
    const wanted = (lang.trim() || CALL_LANG).split(/[-_]/)[0].toLowerCase();
    const hasMatch = voices.some((v) => {
      const tag = (v.language ?? '').trim().toLowerCase();
      return tag === wanted || tag.startsWith(`${wanted}-`) || tag.startsWith(`${wanted}_`);
    });
    return hasMatch ? 'ok' : 'no-voice';
  } catch {
    return 'ok';
  }
}

export interface SpeakOptions {
  speaker?: boolean;
  onError?: (reason: SpeakErrorReason) => void;
}

export interface ListenHandlers {
  onInterim(text: string): void;
  onFinal(text: string): void;
  /** `code` is the recognizer's error code (`no-speech`, `not-allowed`, ...). */
  onError(code: string, message: string): void;
  onEnd(): void;
  /** How loud the voice is now, 0 to 1. */
  onLevel?(level: number): void;
}

/** Recognition start options per platform: Android uses continuous streaming to avoid system start/stop beeps. */
export function listenOptionsForPlatform(
  opts: { speaker: boolean; lang?: string },
  os: string = Platform.OS,
) {
  return {
    lang: opts.lang ?? CALL_LANG,
    interimResults: true,
    volumeChangeEventOptions: { enabled: true, intervalMillis: 100 },
    // On Android 13+, `continuous: true` streams through ExpoAudioRecorder (EXTRA_AUDIO_SOURCE)
    // and avoids the system SpeechRecognizer start/stop chime on every turn.
    continuous: os === 'android',
    addsPunctuation: true,
    // Cancels the agent's own voice picked up by the microphone (barge-in by speaking).
    iosVoiceProcessingEnabled: true,
    iosCategory: iosAudioCategoryOptions(opts.speaker),
  };
}

export interface CallVoice {
  /** `recognition` false: only the microphone, for a call in which the computer listens. */
  requestPermissions(recognition?: boolean): Promise<boolean>;
  listen(handlers: ListenHandlers, opts: { speaker: boolean; lang?: string }): void;
  /** Ends the current utterance early so the recognizer emits `onFinal` without waiting for a long silence timer. */
  finishListening?(): void;
  /** True when the platform recognizer keeps one continuous mic session open (Android) so JS must not call `finishListening` after pauses. */
  continuousListening?: boolean;
  stopListening(): void;
  /** Speaks the pieces one after another; `onDone` fires after the last (or on an error), not after `stopSpeaking`. */
  speak(chunks: string[], onDone: () => void, lang: string, opts?: SpeakOptions): void;
  stopSpeaking(): void;
}

/** Longest time a batch of chunks can reasonably take before a lost native TTS callback is treated as done. */
const maxSpeakMs = (chunks: string[]) => Math.max(8000, chunks.reduce((n, c) => n + c.length, 0) * 180 + 4000);
/** Maximum time to wait for a previous `Speech.stop()` before proceeding anyway so a hung native stop never causes silence. */
export const STOP_WAIT_MS = 500;

export interface CallVoiceTimings {
  stopWaitMs?: number;
  speakTimeoutMs?: (chunks: string[]) => number;
}

/** Builds a `CallVoice` over injected native modules (used by `loadCallVoice` and unit tests). */
export function createCallVoice(
  Recognition: Pick<
    typeof import('expo-speech-recognition').ExpoSpeechRecognitionModule,
    'requestPermissionsAsync' | 'requestMicrophonePermissionsAsync' | 'addListener' | 'start' | 'stop' | 'abort'
  > & {
    setCategoryIOS?: (opts: ReturnType<typeof iosAudioCategoryOptions>) => void;
    setAudioSessionActiveIOS?: (active: boolean) => void;
  },
  Speech: Pick<typeof import('expo-speech'), 'speak' | 'stop'> & {
    getAvailableVoicesAsync?: () => Promise<Array<{ language?: string }>>;
  },
  timings: CallVoiceTimings = {},
): CallVoice {
  const stopWaitMs = timings.stopWaitMs ?? STOP_WAIT_MS;
  const getSpeakTimeoutMs = timings.speakTimeoutMs ?? maxSpeakMs;

  let subs: { remove(): void }[] = [];
  const dropListeners = () => {
    subs.forEach((s) => s.remove());
    subs = [];
  };

  let speakGen = 0;
  let stopping: Promise<void> = Promise.resolve();
  let speakTimer: ReturnType<typeof setTimeout> | undefined;
  let stopWaitTimer: ReturnType<typeof setTimeout> | undefined;
  const voiceChecks = new Map<string, Promise<'ok' | 'failed' | 'no-voice'>>();
  const clearTimers = () => {
    if (speakTimer !== undefined) {
      clearTimeout(speakTimer);
      speakTimer = undefined;
    }
    if (stopWaitTimer !== undefined) {
      clearTimeout(stopWaitTimer);
      stopWaitTimer = undefined;
    }
  };

  const waitForStop = (pending: Promise<void>): Promise<void> =>
    new Promise((resolve) => {
      let done = false;
      const finishWait = () => {
        if (done) return;
        done = true;
        if (stopWaitTimer !== undefined) {
          clearTimeout(stopWaitTimer);
          stopWaitTimer = undefined;
        }
        resolve();
      };
      stopWaitTimer = setTimeout(finishWait, stopWaitMs);
      void pending.then(finishWait, finishWait);
    });

  return {
    async requestPermissions(recognition = true) {
      try {
        const res = await (recognition ? Recognition.requestPermissionsAsync() : Recognition.requestMicrophonePermissionsAsync());
        return res.granted === true;
      } catch {
        return false;
      }
    },

    listen(h, opts) {
      dropListeners();
      subs = [
        Recognition.addListener('result', (e) => {
          const text = e.results[0]?.transcript ?? '';
          if (!text.trim()) return;
          if (e.isFinal) h.onFinal(text);
          else h.onInterim(text);
        }),
        // From -2 to 10; below 0 nothing can be heard.
        Recognition.addListener('volumechange', (e) => h.onLevel?.(Math.min(1, Math.max(0, e.value / 10)))),
        Recognition.addListener('error', (e) => h.onError(e.error, e.message)),
        Recognition.addListener('end', () => {
          dropListeners();
          h.onEnd();
        }),
      ];
      try {
        Recognition.start(listenOptionsForPlatform(opts));
      } catch (e) {
        dropListeners();
        h.onError('unknown', e instanceof Error ? e.message : String(e));
        h.onEnd();
      }
    },

    finishListening() {
      try {
        Recognition.stop();
      } catch {
        // Already stopped.
      }
    },

    continuousListening: Platform.OS === 'android',

    stopListening() {
      dropListeners();
      try {
        Recognition.abort();
      } catch {
        // Already stopped.
      }
    },

    speak(chunks, onDone, lang, opts) {
      if (chunks.length === 0) {
        onDone();
        return;
      }
      clearTimers();
      const gen = ++speakGen;
      const baseOpts = ttsOptionsForPlatform(lang);
      const speaker = opts?.speaker ?? true;
      let settled = false;
      let errored = false;
      const reportError = (reason: SpeakErrorReason) => {
        if (errored || speakGen !== gen) return;
        errored = true;
        opts?.onError?.(reason);
      };
      const finish = () => {
        if (settled || speakGen !== gen) return;
        settled = true;
        clearTimers();
        onDone();
      };
      const failAndFinish = (reason: SpeakErrorReason) => {
        if (reason === 'timeout') {
          stopping = Speech.stop().catch(() => {});
        }
        reportError(reason);
        finish();
      };
      const langKey = (lang.trim() || CALL_LANG).split(/[-_]/)[0].toLowerCase();
      let check = voiceChecks.get(langKey);
      if (!check) {
        check = checkVoiceAvailability(Speech, lang);
        voiceChecks.set(langKey, check);
      }
      void check.then((status) => {
        if (status !== 'ok') reportError(status);
      });
      const speakAt = (index: number) => {
        if (settled || speakGen !== gen) return;
        if (index >= chunks.length) {
          finish();
          return;
        }
        const next = () => speakAt(index + 1);
        try {
          Speech.speak(chunks[index], {
            ...baseOpts,
            onDone: next,
            onStopped: finish,
            onError: () => failAndFinish('failed'),
          });
        } catch {
          failAndFinish('failed');
        }
      };
      // Wait briefly for any in-flight `Speech.stop()` so it never cancels the newly queued utterance,
      // but never hang forever if native `stop()` fails to resolve.
      void waitForStop(stopping).then(() => {
        if (settled || speakGen !== gen) return;
        prepareAudioSessionForSpeech(Recognition, speaker);
        speakTimer = setTimeout(() => failAndFinish('timeout'), getSpeakTimeoutMs(chunks));
        speakAt(0);
      });
    },

    stopSpeaking() {
      speakGen += 1;
      clearTimers();
      stopping = Speech.stop().catch(() => {});
    },
  };
}

/**
 * Adapts Android's `DeskCalls` module (`USAGE_VOICE_COMMUNICATION` + `CONTENT_TYPE_SPEECH`
 * TextToSpeech) to the `expo-speech` surface consumed by `createCallVoice`, preserving chunk
 * queueing, language selection, `stop()`, `onDone`, error reasons, and timeouts.
 */
export function createAndroidCallSpeechAdapter(
  alerts: Pick<CallAlerts, 'speakCall' | 'stopCallSpeech' | 'getCallSpeechVoices' | 'addListener'>,
): Pick<typeof import('expo-speech'), 'speak' | 'stop'> & {
  getAvailableVoicesAsync?: () => Promise<Array<{ language?: string }>>;
} {
  type Callbacks = { onDone?: () => void; onStopped?: () => void; onError?: (err: Error) => void };
  let seq = 0;
  let subscribed = false;
  const inflight = new Map<string, Callbacks>();

  const take = (payload: { id?: string } | undefined): Callbacks | undefined => {
    const id = payload?.id;
    if (!id) return undefined;
    const cb = inflight.get(id);
    if (cb) inflight.delete(id);
    return cb;
  };

  const ensureSubscribed = () => {
    if (subscribed || !alerts.addListener) return;
    subscribed = true;
    alerts.addListener('onCallSpeechDone', (p) => take(p)?.onDone?.());
    alerts.addListener('onCallSpeechStopped', (p) => take(p)?.onStopped?.());
    alerts.addListener('onCallSpeechError', (p) => take(p)?.onError?.(new Error('call speech error')));
  };

  return {
    speak(text, options) {
      ensureSubscribed();
      const id = `desk-call-tts-${++seq}`;
      const cb: Callbacks = {
        onDone: options?.onDone,
        onStopped: options?.onStopped,
        onError: options?.onError,
      };
      inflight.set(id, cb);
      const lang = options?.language ?? 'pl';
      void Promise.resolve(alerts.speakCall?.(id, text, lang)).catch((e) => {
        const active = take({ id });
        active?.onError?.(e instanceof Error ? e : new Error(String(e)));
      });
    },
    async stop() {
      inflight.clear();
      await alerts.stopCallSpeech?.();
    },
    getAvailableVoicesAsync: alerts.getCallSpeechVoices
      ? () => alerts.getCallSpeechVoices!()
      : undefined,
  };
}

/** Null when the native modules are not in this build (the demo keeps working). */
export function loadCallVoice(): CallVoice | null {
  let Recognition: typeof import('expo-speech-recognition').ExpoSpeechRecognitionModule;
  let Speech: typeof import('expo-speech');
  try {
    // Loaded lazily so a build without the modules still starts.
    Recognition = require('expo-speech-recognition').ExpoSpeechRecognitionModule;
    Speech = require('expo-speech');
  } catch {
    return null;
  }
  if (!Recognition || !Speech) return null;
  if (Platform.OS === 'android') {
    const { loadCallAlerts } = require('./callAlerts') as typeof import('./callAlerts');
    const alerts = loadCallAlerts();
    if (alerts?.speakCall && alerts.stopCallSpeech && alerts.addListener) {
      return createCallVoice(Recognition, createAndroidCallSpeechAdapter(alerts));
    }
  }
  return createCallVoice(Recognition, Speech);
}
