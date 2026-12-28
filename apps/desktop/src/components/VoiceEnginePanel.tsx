import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { VoiceEngineStatus, VoiceEvents, VoiceModelInfo } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { voiceEngineView } from "@/lib/voiceEngine";
import { useTr } from "@/dc/useTr";
import { usePrefs, useT } from "@/state/prefs";
import { useToast } from "./ui/toast";
import { ReverbDownloadPanel } from "./ReverbDownloadPanel";

export function VoiceEnginePanel({ status, refresh, model }: { status?: VoiceEngineStatus; model?: VoiceModelInfo; refresh(): Promise<unknown> }) {
  const { lang } = usePrefs();
  const t = useT();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const view = voiceEngineView(status, lang);
  const fix = async () => {
    setBusy(true);
    try {
      if (isTauriRuntime()) await invoke("voice_tts_retry");
      await refresh();
    } catch (error) { toast(String(error)); }
    finally { setBusy(false); }
  };
  return <section className="surface card stack" role="status" aria-live="polite" style={{ gap: 10 }}>
    <div className="between wrap">
      <strong className="section">{view.label}</strong>
      {view.action && view.action !== "download" && <button className="btn-ghost btn-sm" disabled={busy} onClick={() => void fix()}>{t("glos.engineRetry")}</button>}
    </div>
    <span className="muted">{view.detail}</span>
    {view.action === "download" ? <ReverbDownloadPanel initial={model} onReady={() => void refresh()} /> : null}
  </section>;
}

/** A fallback or unheard retryable recording must be visible even when voice settings are closed. */
export function VoiceEngineNotice() {
  const { lang } = usePrefs();
  const tr = useTr();
  const toast = useToast();
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const offEngine = listen<VoiceEngineStatus>("voice://engine", ({ payload }) => {
      const signature = `${payload.engine}:${payload.reason}`;
      if (signature === last.current) return;
      last.current = signature;
      if (payload.engine !== "reverb") {
        const view = voiceEngineView(payload, lang);
        toast(`${view.label}. ${view.detail}`);
      }
    });
    const offError = listen<VoiceEvents["voice://error"]>("voice://error", ({ payload }) => {
      if (!payload.retryable) return;
      toast(payload.message, tr("Ponów ostatnie nagranie"), () => {
        void api.voiceRetryLast().catch((e) => toast(String(e)));
      });
    });
    return () => {
      void offEngine.then((unsubscribe) => unsubscribe()).catch(() => {});
      void offError.then((unsubscribe) => unsubscribe()).catch(() => {});
    };
  }, [lang, toast, tr]);
  return null;
}
