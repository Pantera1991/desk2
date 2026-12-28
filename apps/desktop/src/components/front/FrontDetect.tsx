import { Play, ShieldCheck, Terminal } from "lucide-react";
import type { FrontProject } from "@desk2/protocol";
import { detectSummarySentence, type FrontLang } from "./frontText";

export interface FrontDetectProps {
  project: FrontProject;
  onAllowAndStart: () => void;
  busy?: boolean;
  error?: string | null;
  tr: (text: string) => string;
  lang: FrontLang;
}

export function FrontDetect({ project, onAllowAndStart, busy = false, error = null, tr, lang }: FrontDetectProps) {
  const summary = detectSummarySentence(
    project.label,
    project.screens,
    project.themes.length,
    project.languages.length,
    lang,
  );

  return (
    <section className="fr-detect" aria-label={tr("Wykryto front projektu")}>
      <div className="fr-detect-head">
        <span className="fr-badge is-accent">{tr("Wykryto front projektu")}</span>
        <span className="fr-badge">{tr("Pierwsze uruchomienie")}</span>
      </div>

      <h1 className="fr-detect-title">{summary}</h1>
      <p className="fr-detect-lead">
        {tr(
          "Desk tworzy mapę na osobnej kopii projektu z danymi pokazowymi. Najpierw sprawdzi widok komputerowy. Aby sprawdzić inne warianty, wybierz potem „Sprawdź ponownie”.",
        )}
      </p>

      <div className="fr-detect-grid">
        <div className="fr-detect-box">
          <div className="fr-detect-box-head">
            <ShieldCheck size={16} aria-hidden="true" />
            <strong>{tr("Osobna kopia")}</strong>
          </div>
          <p>{tr("Bez zmian w Twoim folderze i gałęzi")}</p>
        </div>

        <div className="fr-detect-box">
          <div className="fr-detect-box-head">
            <Terminal size={16} aria-hidden="true" />
            <strong>{tr("Polecenie startowe")}</strong>
          </div>
          <code className="fr-mono">{project.start}</code>
        </div>

        <div className="fr-detect-box">
          <strong>{tr("1. Teraz — jedno kliknięcie")}</strong>
          <p>
            {tr(
              "Desk uruchomi projekt lokalnie, a agent jednorazowo przygotuje dane pokazowe, żeby ekrany nie były puste.",
            )}
          </p>
        </div>

        <div className="fr-detect-box">
          <strong>{tr("2. Potem — automatycznie")}</strong>
          <p>
            {tr(
              "Po każdej zmianie Desk sprawdza tylko dotknięte widoki w tle i oddaje błędy agentowi, zanim napisze „gotowe”.",
            )}
          </p>
        </div>
      </div>

      <div className="fr-detect-actions">
        <button type="button" className="fr-btn is-primary is-lg" disabled={busy} onClick={onAllowAndStart}>
          <Play size={14} aria-hidden="true" />
          {busy ? tr("Uruchamianie…") : tr("Uruchom i sprawdź ekrany")}
        </button>
        {error && (
          <span className="fr-action-err" role="alert">
            {error}
          </span>
        )}
      </div>
    </section>
  );
}
