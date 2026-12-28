import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadCallVoice } from './callVoice';
import type { CallAudioHandle, DeskTransport } from './transport';

export type DictationSource = 'desk' | 'phone' | null;

export interface RemoteDictationConfig {
  transport?: Pick<DeskTransport, 'openDictationAudio'> | null;
  online?: boolean;
}

const REMOTE_FLUSH_MS = 450;

/**
 * Dictates into the active field:
 * - When connected to a Desk with TinyASR ready, streams encrypted audio to the computer and receives live text.
 * - Offline, when Desk has no model yet, or with an older Desk: falls back seamlessly to phone system recognition.
 * - Never loses already-recognized interim text if the connection drops or the user taps Stop.
 */
export function useDictation(
  enabled: boolean,
  onText: (text: string) => void,
  scope: string | null = null,
  remote?: RemoteDictationConfig,
) {
  const voice = useMemo(() => loadCallVoice(), []);
  const [recording, setRecording] = useState(false);
  const [interim, setInterim] = useState('');
  const [error, setError] = useState('');
  const [source, setSource] = useState<DictationSource>(null);
  const generation = useRef(0);
  const running = useRef(false);
  const interimRef = useRef('');
  const remoteHandle = useRef<CallAudioHandle | null>(null);
  const stoppingRemote = useRef(false);
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const current = useRef({ enabled, onText, remote });
  current.current = { enabled, onText, remote };

  const clearFlushTimer = useCallback(() => {
    if (flushTimer.current !== null) {
      clearTimeout(flushTimer.current);
      flushTimer.current = null;
    }
  }, []);

  const stop = useCallback((commitInterim = false) => {
    clearFlushTimer();
    stoppingRemote.current = false;
    generation.current += 1;
    const pending = commitInterim ? interimRef.current.trim() : '';
    interimRef.current = '';
    const handle = remoteHandle.current;
    remoteHandle.current = null;
    if (handle) {
      void handle.stop().catch(() => {});
    } else if (running.current) {
      voice?.stopListening();
    }
    running.current = false;
    setRecording(false);
    setInterim('');
    setSource(null);
    if (pending && current.current.enabled) current.current.onText(pending);
  }, [clearFlushTimer, voice]);

  useEffect(() => {
    if (!enabled) stop(false);
    return () => stop(false);
  }, [enabled, scope, stop]);

  const toggle = useCallback(async () => {
    if (running.current) {
      if (remoteHandle.current && !stoppingRemote.current) {
        const gen = generation.current;
        stoppingRemote.current = true;
        try {
          remoteHandle.current.bargeIn();
        } catch {
          stop(true);
          return;
        }
        clearFlushTimer();
        flushTimer.current = setTimeout(() => {
          if (generation.current === gen && running.current) stop(true);
        }, REMOTE_FLUSH_MS);
        return;
      }
      stop(Boolean(remoteHandle.current));
      return;
    }
    if (!current.current.enabled) return;
    const gen = ++generation.current;
    const valid = () => generation.current === gen && current.current.enabled;
    setError('');
    interimRef.current = '';
    setInterim('');
    running.current = true;
    setRecording(true);

    const r = current.current.remote;
    const canTryRemote = Boolean(r?.online !== false && r?.transport?.openDictationAudio);

    if (canTryRemote) {
      try {
        if (voice) {
          const micAllowed = await voice.requestPermissions(false);
          if (!valid()) return;
          if (!micAllowed) {
            setError('permission');
            stop(false);
            return;
          }
        }
        const handle = await r!.transport!.openDictationAudio!({
          onEvent: (ev) => {
            if (!valid()) return;
            if (ev.kind === 'interim') {
              const text = ev.text.trim();
              if (text) {
                interimRef.current = text;
                setInterim(text);
              }
              return;
            }
            if (ev.kind === 'final') {
              const text = ev.text.trim();
              const fallbackInterim = stoppingRemote.current ? interimRef.current.trim() : '';
              interimRef.current = '';
              setInterim('');
              if (text) {
                current.current.onText(text);
              } else if (fallbackInterim) {
                current.current.onText(fallbackInterim);
              }
              if (stoppingRemote.current) stop(false);
              return;
            }
            if (ev.kind === 'fallback' || (ev.kind === 'error' && ev.fatal)) {
              // Connection dropped mid-dictation: preserve everything recognized so far.
              stop(true);
            }
          },
        });
        if (!valid()) {
          void handle.stop().catch(() => {});
          return;
        }
        remoteHandle.current = handle;
        setSource('desk');
        return;
      } catch {
        // Older Desk (`no_call`), TinyASR model not downloaded yet (`unavailable`), offline, or locked:
        // fall back cleanly to the phone's system speech recognizer.
        if (!valid()) return;
      }
    }

    if (!voice) {
      setError('unavailable');
      stop(false);
      return;
    }
    try {
      const allowed = await voice.requestPermissions();
      if (!valid()) return;
      if (!allowed) {
        setError('permission');
        stop(false);
        return;
      }
      setSource('phone');
      let delivered = false;
      voice.listen(
        {
          onInterim: (text) => {
            if (!valid()) return;
            interimRef.current = text;
            setInterim(text);
          },
          onFinal: (text) => {
            if (!valid() || delivered || !text.trim()) return;
            delivered = true;
            interimRef.current = '';
            current.current.onText(text.trim());
            stop(false);
          },
          onError: () => {
            if (valid()) {
              setError('recognition');
              stop(false);
            }
          },
          onEnd: () => {
            if (valid()) stop(false);
          },
        },
        { speaker: false },
      );
    } catch {
      if (valid()) {
        setError('recognition');
        stop(false);
      }
    }
  }, [clearFlushTimer, stop, voice]);

  return { recording, interim, error, source, toggle };
}
