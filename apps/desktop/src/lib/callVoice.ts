import type { CallVoiceStatus, Layout } from "@desk2/protocol";
import { isMac } from "./platform";

export type CallVoiceChoice = "auto" | "codex" | "local";
export type CallVoiceConsent = "" | "allow" | "deny";

export const CALL_VOICE_STATUS_KEY = ["call-voice-status"] as const;

export function normalizeCallVoiceChoice(raw?: string | null): CallVoiceChoice {
  if (raw === "codex" || raw === "local") return raw;
  return "auto";
}

export function normalizeCallVoiceConsent(raw?: string | null): CallVoiceConsent {
  if (raw === "allow" || raw === "deny") return raw;
  return "";
}

/** Platform-aware local option label: omits the word "Mac" on Windows and Linux. */
export function localCallVoiceLabel(mac: boolean = isMac()): string {
  return mac ? "Na tym Macu (Whisper i Reverb)" : "Na tym komputerze (Whisper i Reverb)";
}

/** Three settings choices in order: Auto (default), ChatGPT via Codex, Local. */
export function callVoiceOptions(
  tr: (text: string) => string,
  mac: boolean = isMac(),
): { id: CallVoiceChoice; label: string }[] {
  return [
    { id: "auto", label: tr("Automatycznie") },
    { id: "codex", label: tr("ChatGPT przez Codexa") },
    { id: "local", label: tr(localCallVoiceLabel(mac)) },
  ];
}

/**
 * Layout patch when the owner picks a call voice choice in settings.
 * - Manually choosing "ChatGPT przez Codexa" (where the OpenAI notice is shown) counts as consent.
 * - Choosing local voice ALSO revokes prior OpenAI consent so returning to "Automatycznie" asks again.
 * - Switching from denied local back to "Automatycznie" clears the denial so the owner can answer again.
 */
export function patchForCallVoiceChoice(
  next: CallVoiceChoice,
  currentConsent: CallVoiceConsent,
): Partial<Layout> {
  if (next === "codex") {
    return { callVoice: "codex", callVoiceConsent: "allow" };
  }
  if (next === "local") {
    return { callVoice: "local", callVoiceConsent: "" };
  }
  if (next === "auto" && currentConsent === "deny") {
    return { callVoice: "auto", callVoiceConsent: "" };
  }
  return { callVoice: next };
}

/** Layout patch for the explicit "Cofnij zgodę" action in settings. */
export function patchForRevokeCallVoiceConsent(
  currentChoice: CallVoiceChoice,
): Partial<Layout> {
  return {
    callVoice: currentChoice === "codex" ? "local" : currentChoice,
    callVoiceConsent: "",
  };
}

/** Short explanation shown under the selector: what is used right now and why. */
export function callVoiceStatusLine(
  status: CallVoiceStatus | undefined,
  choice: CallVoiceChoice,
  consent: CallVoiceConsent,
  tr: (text: string) => string,
  mac: boolean = isMac(),
): string {
  const localPlace = mac ? tr("głos na tym Macu") : tr("głos na tym komputerze");
  if (!status) {
    if (choice === "local") {
      return tr("Teraz używany: {voice} (wybrano na stałe w ustawieniach).").replace("{voice}", localPlace);
    }
    if (consent !== "allow") {
      return tr("Teraz używany: {voice} (czeka na zgodę na wysyłanie dźwięku do OpenAI).").replace("{voice}", localPlace);
    }
    return tr("Sprawdzanie dostępności Codexa…");
  }
  switch (status.reason) {
    case "codex_active":
      return tr("Teraz używany: ChatGPT przez Codexa (zalogowany planem ChatGPT, wolny limit).");
    case "codex_stt_fallback":
      return tr("Teraz używany: ChatGPT słucha przez Codexa, odpowiada agent i mówi Reverb (brak głosu na żywo w tej wersji Codexa).");
    case "choice_local":
      return tr("Teraz używany: {voice} (wybrano na stałe w ustawieniach).").replace("{voice}", localPlace);
    case "waiting_consent":
      return tr("Teraz używany: {voice} (czeka na zgodę na wysyłanie dźwięku do OpenAI).").replace("{voice}", localPlace);
    case "consent_denied":
      return tr("Teraz używany: {voice} (wybrano pozostanie przy głosie na komputerze).").replace("{voice}", localPlace);
    case "codex_missing":
      return tr("Teraz używany: {voice} (Codex nie jest zainstalowany).").replace("{voice}", localPlace);
    case "custom_endpoint":
      return tr("Teraz używany: {voice} (konfiguracja Codexa wskazuje adres spoza OpenAI).").replace("{voice}", localPlace);
    case "not_chatgpt_plan":
      return tr("Teraz używany: {voice} (Codex nie jest zalogowany planem ChatGPT).").replace("{voice}", localPlace);
    case "rate_limited":
      return tr("Teraz używany: {voice} (limit Codexa jest zużyty).").replace("{voice}", localPlace);
    case "realtime_unsupported":
      return tr("Teraz używany: {voice} (ta wersja Codexa nie obsługuje rozmowy na żywo).").replace("{voice}", localPlace);
    case "probe_failed":
      return tr("Teraz używany: {voice} (nie udało się sprawdzić stanu Codexa).").replace("{voice}", localPlace);
  }
}

export function fallbackCallVoiceStatus(
  choice: CallVoiceChoice,
  consent: CallVoiceConsent,
): CallVoiceStatus {
  if (choice === "local") {
    return {
      choice,
      consent,
      effective: "local",
      reason: "choice_local",
      needsConsent: false,
      codexReady: false,
    };
  }
  return {
    choice,
    consent,
    effective: "local",
    reason: consent === "deny" ? "consent_denied" : "codex_missing",
    needsConsent: false,
    codexReady: false,
  };
}
