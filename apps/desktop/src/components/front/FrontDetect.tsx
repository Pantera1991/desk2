import type { FrontProject } from "@desk2/protocol";

export interface FrontDetectProps {
  project: FrontProject;
  onAllowAndStart: () => void;
  tr: (text: string) => string;
}

function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));
}

function countPhrase(n: number, one: string, two: string, many: string, tr: (s: string) => string): string {
  if (n === 1) return tr(one);
  if (n === 2) return tr(two);
  return fill(tr(many), { n });
}

/** First-time detection card: one sentence summary, isolated copy + sample data, one click to start. */
export function FrontDetect({ project, onAllowAndStart, tr }: FrontDetectProps) {
  const themesText = countPhrase(project.themes.length, "jeden motyw", "dwa motywy", "{n} motywów", tr);
  const langsText = countPhrase(project.languages.length, "jeden język", "dwa języki", "{n} języków", tr);
  const headline = fill(tr("Front: {label}, {screens} ekranów, {themes}, {languages}."), {
    label: project.label,
    screens: project.screens,
    themes: themesText,
    languages: langsText,
  });

  return (
    <section className="fr-detect" aria-label={tr("Wykryto front projektu")}>
      <article className="fr-detect-card">
        <div className="fr-row-wrap">
          <span className="fr-badge is-accent">{tr("Wykryto front projektu")}</span>
          <span className="fr-badge">{tr("Pierwsze uruchomienie")}</span>
        </div>

        <h1 className="fr-detect-title">{headline}</h1>
        <p className="fr-detect-sub">
          {tr("Desk sprawdzi wszystko na osobnej kopii projektu i na zmyślonych danych pokazowych — Twoje pliki i prawdziwa baza zostają nietknięte.")}
        </p>

        <div className="fr-facts">
          <div className="fr-fact">
            <strong>{tr("Osobna kopia")}</strong>
            <span>{tr("Bez zmian w Twoim folderze i gałęzi")}</span>
          </div>
          <div className="fr-fact">
            <strong>{tr("Polecenie startowe")}</strong>
            <code className="fr-mono">{project.start}</code>
          </div>
        </div>

        <div className="fr-steps-two">
          <div className="fr-step-box">
            <strong>{tr("1. Teraz — jedno kliknięcie")}</strong>
            <p>{tr("Desk uruchomi projekt lokalnie, a agent jednorazowo przygotuje dane pokazowe, żeby ekrany nie były puste.")}</p>
          </div>
          <div className="fr-step-box">
            <strong>{tr("2. Potem — automatycznie")}</strong>
            <p>{tr("Po każdej zmianie Desk sprawdza tylko dotknięte widoki w tle i oddaje błędy agentowi, zanim napisze „gotowe”.")}</p>
          </div>
        </div>

        <div className="fr-actions">
          <button type="button" className="fr-btn is-primary is-lg" onClick={onAllowAndStart}>
            {tr("Uruchom i sprawdź ekrany")}
          </button>
        </div>
      </article>
    </section>
  );
}
