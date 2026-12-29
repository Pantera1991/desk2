import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { onboardingApi } from "@/lib/onboardingApi";
import { useTr } from "@/dc/useTr";

/**
 * In a live conversation that should see the screen and does not: why, and the way to the consent of macOS.
 * `text`: the reason that is already known. `wanted`: the conversation takes pictures of the screen, so a missing
 * consent shows before the first question.
 */
export function ScreenBlindNotice({ text, wanted = false }: { text?: string | null; wanted?: boolean }) {
  const tr = useTr();
  const [denied, setDenied] = useState(false);
  const ask = wanted || Boolean(text);
  useEffect(() => {
    if (!ask) return setDenied(false);
    let alive = true;
    const look = () => void api.screenPermissions().then((p) => alive && setDenied(p.supported && !p.screenRecording && (p.platform ?? "macos") === "macos")).catch(() => {});
    look();
    window.addEventListener("focus", look);
    return () => {
      alive = false;
      window.removeEventListener("focus", look);
    };
  }, [ask]);

  const why = text || (denied ? tr("Rozmówca nie widzi ekranu: macOS nie dał Deskowi zgody na Nagrywanie ekranu. Włącz ją i uruchom Deska ponownie.") : "");
  if (!why) return null;
  return (
    <div className="live-voice-error" role="alert">
      <span>{why}</span>
      {denied && (
        <button type="button" className="btn-ghost btn-sm" onClick={() => void onboardingApi.openPermission("screen").catch(() => {})}>
          {tr("Otwórz Ustawienia systemowe")}
        </button>
      )}
    </div>
  );
}
