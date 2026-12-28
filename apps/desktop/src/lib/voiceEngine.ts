import type { VoiceEngineStatus } from "@desk2/protocol";
import { translate, type Lang } from "@/i18n";

const VOICE_NAMES: Record<string, string> = {
  piotr: "Piotr",
  marek: "Marek",
  anna: "Anna",
  kasia: "Kasia",
};

export interface VoiceEngineView {
  label: string;
  detail: string;
  action: "download-zonos3" | "download-reverb" | "retry" | null;
  nonCommercial: boolean;
}

export function voiceEngineView(status: VoiceEngineStatus | undefined, lang: Lang): VoiceEngineView {
  const t = (key: Parameters<typeof translate>[1]) => translate(lang, key);
  if (!status) {
    return { label: t("glos.engineChecking"), detail: "", action: null, nonCommercial: false };
  }
  const voiceName = VOICE_NAMES[status.voice ?? "piotr"] ?? "Piotr";
  const label =
    status.engine === "zonos3"
      ? `ZONOS3-Mini · ${voiceName}`
      : status.engine === "reverb"
        ? "Reverb-TTS"
        : status.engine === "piper-pl"
          ? "Piper PL (Gosia)"
          : t(status.engine === "system" ? "glos.engineSystem" : "glos.engineNone");

  const reason = status.reason;
  const nonCommercial = status.engine === "reverb";
  const wantsZonos3 = status.zonos3 !== false && reason !== "unsupported_platform";

  if (status.engine === "zonos3") {
    return { label, detail: t("glos.engineZonos3Ready"), action: null, nonCommercial: false };
  }

  if (reason === "weights_missing") {
    if (wantsZonos3) {
      return {
        label,
        detail: t("glos.engineZonos3WeightsMissing"),
        action: "download-zonos3",
        nonCommercial,
      };
    }
    return {
      label,
      detail: t("glos.engineWeightsMissing"),
      action: "download-reverb",
      nonCommercial,
    };
  }
  if (reason === "helper_missing") {
    return {
      label,
      detail: wantsZonos3 ? t("glos.engineZonos3HelperMissing") : t("glos.engineHelperMissing"),
      action: "retry",
      nonCommercial,
    };
  }
  if (reason === "start_failed") {
    return {
      label,
      detail: wantsZonos3 ? t("glos.engineZonos3Failed") : t("glos.engineFailed"),
      action: "retry",
      nonCommercial,
    };
  }
  if (reason === "unsupported_platform") {
    return { label, detail: t("glos.engineUnsupported"), action: null, nonCommercial };
  }
  return { label, detail: t("glos.engineLocal"), action: null, nonCommercial };
}
