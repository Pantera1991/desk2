import { useEffect } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useTr } from "@/dc/useTr";
import { api, isTauriRuntime } from "@/lib/api";
import { dropFileDraft, useFileDrafts } from "@/lib/fileDrafts";

/** Tells Desk how many files wait for saving: it asks before it ends (M-42). */
export function UnsavedFilesCount() {
  const count = useFileDrafts().length;
  useEffect(() => {
    if (isTauriRuntime() && getCurrentWebview().label === "main") void api.filesUnsaved(count).catch(() => {});
  }, [count]);
  return null;
}

/** In the questions before Desk ends: which files are not saved and what becomes of their texts. */
export function UnsavedFiles() {
  const tr = useTr();
  const drafts = useFileDrafts();
  if (!drafts.length) return null;
  const hasLost = drafts.some((d) => !d.kept);
  const allLost = hasLost && drafts.every((d) => !d.kept);
  const note = !hasLost
    ? tr("Tych zmian nie ma jeszcze w plikach. Szkice wrócą po ponownym uruchomieniu Deska.")
    : allLost
      ? tr("Tych zmian nie ma jeszcze w plikach. Te szkice przepadną po zamknięciu.")
      : tr("Tych zmian nie ma jeszcze w plikach. Sprawdź poniżej, które szkice przepadną po zamknięciu.");
  return (
    <div className="surface card stack" role="group" aria-label={tr("Niezapisane zmiany")} style={{ gap: 6, border: "1px solid var(--amber)" }}>
      <div style={{ fontWeight: 600 }}>{tr("Niezapisane zmiany")}</div>
      <div className="muted caption">{note}</div>
      <div className="stack" style={{ gap: 4, maxHeight: "30vh", overflow: "hidden auto" }}>
        {drafts.map((d) => (
          <div key={`${d.project}\0${d.rel}`} className="row between" style={{ gap: 8 }}>
            <span className="mono caption" title={`${d.project}/${d.rel}`} style={{ overflowWrap: "anywhere" }}>
              {d.project.split(/[\\/]/).filter(Boolean).pop()}/{d.rel}
              {!d.kept && <span className="t-rose"> · {tr("przepadnie po zamknięciu")}</span>}
            </span>
            <button type="button" className="btn-ghost btn-sm" onClick={() => dropFileDraft(d.project, d.rel)}>{tr("Odrzuć zmiany")}</button>
          </div>
        ))}
      </div>
    </div>
  );
}
