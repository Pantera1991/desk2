import { useState } from "react";
import { api, isTauriRuntime } from "@/lib/api";
import {
  markReverbMigrationNoticeSeen,
  shouldShowReverbMigrationNotice,
  type TtsOutputMode,
} from "@/lib/voiceDefaults";
import { usePrefs } from "@/state/prefs";

export const REVERB_LICENSE_URL = "https://creativecommons.org/licenses/by-nc/4.0/";

export const REVERB_NON_COMMERCIAL_COPY = {
  pl: {
    badge: "Tylko do użytku niekomercyjnego",
    sentence: "Nie używaj tego głosu w pracy ani dla klientów. Do pracy wybierz ZONOS3-Mini.",
    licenseLink: "Zobacz licencję (CC BY-NC 4.0)",
    bannerTitle: "Używasz głosu Reverb-TTS",
    bannerBody: "Reverb-TTS zostaje włączony tak jak dotąd. Nie używaj tego głosu w pracy ani dla klientów. Do pracy wybierz ZONOS3-Mini.",
    switchBtn: "Przełącz na ZONOS3-Mini",
    keepBtn: "Zostaw Reverb (prywatnie)",
  },
  en: {
    badge: "Non-commercial use only",
    sentence: "Do not use this voice at work or for clients. For work, choose ZONOS3-Mini.",
    licenseLink: "View license (CC BY-NC 4.0)",
    bannerTitle: "You are using the Reverb-TTS voice",
    bannerBody: "Reverb-TTS stays on as before. Do not use this voice at work or for clients. For work, choose ZONOS3-Mini.",
    switchBtn: "Switch to ZONOS3-Mini",
    keepBtn: "Keep Reverb (personal use)",
  },
} as const;

export function ReverbNonCommercialNotice() {
  const { lang } = usePrefs();
  const copy = REVERB_NON_COMMERCIAL_COPY[lang];
  return (
    <div className="stack" style={{ gap: 6 }} data-reverb-non-commercial="true">
      <div className="row wrap" style={{ gap: 8 }}>
        <span className="badge badge--amber">{copy.badge}</span>
      </div>
      <p className="caption muted" style={{ margin: 0 }}>
        {copy.sentence}{" "}
        <a
          href={REVERB_LICENSE_URL}
          target="_blank"
          rel="noreferrer"
          onClick={(e) => {
            if (isTauriRuntime()) {
              e.preventDefault();
              void api.openExternal(REVERB_LICENSE_URL).catch(() => {});
            }
          }}
        >
          {copy.licenseLink}
        </a>
      </p>
    </div>
  );
}

/**
 * Shown once after updating for users who already have Reverb selected or active.
 * Keeps Reverb enabled until the user explicitly chooses to switch to ZONOS3-Mini.
 */
export function ReverbNonCommercialBanner({
  ttsMode,
  activeEngine,
  onSwitchToZonos3,
}: {
  ttsMode: TtsOutputMode;
  activeEngine?: string | null;
  onSwitchToZonos3(): void;
}) {
  const { lang } = usePrefs();
  const copy = REVERB_NON_COMMERCIAL_COPY[lang];
  const [dismissed, setDismissed] = useState(false);

  if (dismissed || !shouldShowReverbMigrationNotice({ ttsMode, activeEngine })) {
    return null;
  }

  const handleSwitch = () => {
    markReverbMigrationNoticeSeen();
    setDismissed(true);
    onSwitchToZonos3();
  };

  const handleKeep = () => {
    markReverbMigrationNoticeSeen();
    setDismissed(true);
  };

  return (
    <section
      className="surface card stack"
      role="status"
      aria-live="polite"
      data-reverb-migration-banner="true"
      style={{ gap: 8 }}
    >
      <div className="row wrap" style={{ gap: 8 }}>
        <span className="badge badge--amber">{copy.badge}</span>
        <strong className="section">{copy.bannerTitle}</strong>
      </div>
      <p className="muted" style={{ margin: 0 }}>
        {copy.bannerBody}{" "}
        <a
          href={REVERB_LICENSE_URL}
          target="_blank"
          rel="noreferrer"
          onClick={(e) => {
            if (isTauriRuntime()) {
              e.preventDefault();
              void api.openExternal(REVERB_LICENSE_URL).catch(() => {});
            }
          }}
        >
          {copy.licenseLink}
        </a>
      </p>
      <div className="row wrap" style={{ gap: 8 }}>
        <button type="button" className="btn-primary btn-sm" onClick={handleSwitch}>
          {copy.switchBtn}
        </button>
        <button type="button" className="btn-ghost btn-sm" onClick={handleKeep}>
          {copy.keepBtn}
        </button>
      </div>
    </section>
  );
}
