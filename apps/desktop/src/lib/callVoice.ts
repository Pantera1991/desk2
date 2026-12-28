import type { CallTimingEntry, CallVoiceStatus, Layout } from "@desk2/protocol";
import { isMac } from "./platform";

export type CallVoiceChoice = "auto" | "codex" | "local";
export type CallVoiceConsent = "" | "allow" | "deny";

export const CALL_VOICE_STATUS_KEY = ["call-voice-status"] as const;
export const CALL_VOICE_TIMINGS_KEY = ["call-voice-timings"] as const;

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
  return mac ? "Na tym Macu (TinyASR i ZONOS3-Mini)" : "Na tym komputerze (TinyASR i ZONOS3-Mini)";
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
      return tr("Teraz używany: ChatGPT słucha przez Codexa, odpowiada agent i mówi ZONOS3-Mini (brak głosu na żywo w tej wersji Codexa).");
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

function medianMs(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function formatSec(ms: number, decimalSep: string): string {
  const tenths = Math.max(0, Math.round(ms / 100));
  const whole = Math.floor(tenths / 10);
  const frac = tenths % 10;
  return `${whole}${decimalSep}${frac}`;
}

function formatClockTime(tsSec: number): string {
  const d = new Date(tsSec * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/**
 * Formats the last recorded voice-call reply timings and cut-in traces (up to 50) into one plain
 * summary line, e.g. "Zwykle 2,1 s: rozpoznanie 0,4, agent 1,3, głos 0,4 · Wejście w słowo 14:32:05: ucichło po 210 ms".
 */
export function callVoiceTimingsLine(
  entries: CallTimingEntry[] | undefined,
  tr: (text: string) => string,
): string {
  if (!entries || entries.length === 0) return "";
  const recent = entries.slice(-50);
  const replies = recent.filter((e) => e.kind !== "barge_in");
  const cutIns = recent.filter(
    (e) => e.kind === "barge_in" && Number.isFinite(e.totalMs) && e.totalMs >= 0 && Number.isFinite(e.ts),
  );

  let replyLine = "";
  const totals = replies.map((e) => e.totalMs).filter((n) => Number.isFinite(n) && n >= 0);
  const total = medianMs(totals);
  if (total !== null) {
    const isEn = tr("Zwykle") !== "Zwykle";
    const sep = isEn ? "." : ",";
    const stt = medianMs(replies.map((e) => e.sttMs).filter((n): n is number => typeof n === "number" && Number.isFinite(n)));
    const agent = medianMs(replies.map((e) => e.agentMs).filter((n): n is number => typeof n === "number" && Number.isFinite(n)));
    const tts = medianMs(replies.map((e) => e.ttsMs).filter((n): n is number => typeof n === "number" && Number.isFinite(n)));

    const parts: string[] = [];
    if (stt !== null) parts.push(`${tr("rozpoznanie")} ${formatSec(stt, sep)}`);
    if (agent !== null) parts.push(`${tr("agent")} ${formatSec(agent, sep)}`);
    if (tts !== null) parts.push(`${tr("głos")} ${formatSec(tts, sep)}`);

    const totalLabel = `${tr("Zwykle")} ${formatSec(total, sep)} s`;
    if (parts.length > 0) {
      replyLine = `${totalLabel}: ${parts.join(", ")}`;
    } else {
      const allCodex = replies.every((e) => e.route === "codex");
      replyLine = allCodex ? `${totalLabel} (${tr("ChatGPT przez Codexa")})` : totalLabel;
    }
  }

  let cutInLine = "";
  if (cutIns.length > 0) {
    const last = cutIns[cutIns.length - 1];
    const quietMs = Math.max(0, Math.round(last.totalMs));
    const med = medianMs(cutIns.map((e) => Math.max(0, Math.round(e.totalMs))));
    const base = `${tr("Wejście w słowo")} ${formatClockTime(last.ts)}: ${tr("ucichło po")} ${quietMs} ms`;
    cutInLine = cutIns.length > 1 && med !== null ? `${base} (${tr("zwykle")} ${med} ms)` : base;
  }

  return [replyLine, cutInLine].filter(Boolean).join(" · ");
}
