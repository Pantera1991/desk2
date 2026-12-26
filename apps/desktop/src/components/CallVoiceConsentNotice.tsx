import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import type { CallVoiceStatus } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import {
  CALL_VOICE_STATUS_KEY,
  normalizeCallVoiceChoice,
  normalizeCallVoiceConsent,
} from "@/lib/callVoice";
import { useTr } from "@/dc/useTr";
import { useDesk } from "@/state/deskContext";
import { useToast } from "./ui/toast";

/**
 * One-time notice card shown in TopRightStack before any phone call audio is sent to OpenAI.
 * While unanswered, phone calls run immediately on the local voice so ringing never waits.
 * Uses the exact same top-right surface notice card style as UpdateNotice and WorktreeDiskNotice.
 */
export function CallVoiceConsentNotice({ locked }: { locked: boolean }) {
  const tr = useTr();
  const toast = useToast();
  const qc = useQueryClient();
  const { layout, updateLayout } = useDesk();

  const choice = normalizeCallVoiceChoice(layout?.callVoice);
  const consent = normalizeCallVoiceConsent(layout?.callVoiceConsent);
  const mayNeedAsk = !locked && choice !== "local" && consent === "";

  const { data: status } = useQuery<CallVoiceStatus>({
    queryKey: [...CALL_VOICE_STATUS_KEY, choice, consent],
    queryFn: () => api.callVoiceStatus(false),
    enabled: mayNeedAsk,
    staleTime: 60_000,
    retry: false,
  });

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const off = listen("call-voice://consent-needed", () => {
      if (active) void qc.invalidateQueries({ queryKey: CALL_VOICE_STATUS_KEY });
    });
    return () => {
      active = false;
      void off.then((fn) => fn()).catch(() => {});
    };
  }, [qc]);

  if (!mayNeedAsk || !status?.needsConsent) return null;

  const answer = (patch: { callVoice?: "local"; callVoiceConsent: "allow" | "deny" }) => {
    void updateLayout(patch)
      .then(() => qc.invalidateQueries({ queryKey: CALL_VOICE_STATUS_KEY }))
      .catch((e) => toast(String(e)));
  };

  return (
    <article
      className="surface"
      role="status"
      data-kind="call-voice-consent"
      style={{
        padding: "10px 12px",
        borderRadius: 12,
        background: "var(--elevated)",
        border: "1px solid var(--hairline-strong)",
        boxShadow: "var(--shadow-2xl)",
        pointerEvents: "auto",
      }}
    >
      <strong>{tr("Rozmowy przez ChatGPT")}</strong>
      <div className="muted" style={{ fontSize: 12 }}>
        {tr("Dźwięk rozmowy idzie do OpenAI i zużywa limit Codexa. Do czasu wyboru rozmowy działają na głosie na komputerze.")}
      </div>
      <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
        <button
          type="button"
          className="btn-primary btn-sm"
          onClick={() => answer({ callVoiceConsent: "allow" })}
        >
          {tr("Rozmawiaj przez ChatGPT")}
        </button>
        <button
          type="button"
          className="btn-ghost btn-sm"
          onClick={() => answer({ callVoice: "local", callVoiceConsent: "deny" })}
        >
          {tr("Zostań przy głosie na komputerze")}
        </button>
      </div>
    </article>
  );
}
