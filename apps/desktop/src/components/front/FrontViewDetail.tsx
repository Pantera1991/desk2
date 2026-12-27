import { useEffect, useState } from "react";
import { ArrowLeft, CheckCircle2 } from "lucide-react";
import type { FrontState, FrontStep, FrontView } from "@desk2/protocol";
import {
  frontDataModeLabel,
  frontLanguageLabel,
  frontSizeLabel,
  frontThemeLabel,
  type FrontLang,
} from "./frontText";
import { useFrontShot, type FrontShotLoadFn } from "./frontShots";

export interface FrontViewDetailProps {
  view: FrontView;
  state?: FrontState;
  getShotImage?: (shotName: string) => string;
  loadShotImage?: FrontShotLoadFn;
  shotCacheScope?: string;
  showDataMode?: boolean;
  onBack: () => void;
  tr: (text: string) => string;
  lang: FrontLang;
}

function stepLabel(step: FrontStep, tr: (s: string) => string): string {
  const act =
    step.act === "open"
      ? tr("Otwórz")
      : step.act === "click"
        ? tr("Kliknij")
        : step.act === "type"
          ? tr("Wpisz")
          : tr("Klawisz");
  return step.value ? `${act} „${step.target}”: ${step.value}` : `${act} ${step.target}`;
}

/**
 * Full-size view inspector for views without an open problem.
 * Shows the full screenshot, the steps Desk took to reach this state, and a "Przed | Po" switcher
 * when the view changed compared to the previous baseline.
 */
export function FrontViewDetail({
  view,
  state,
  getShotImage,
  loadShotImage,
  shotCacheScope,
  showDataMode = false,
  onBack,
  tr,
  lang,
}: FrontViewDetailProps) {
  const hasCompare = Boolean(view.changed && view.before && view.shot);
  const [compareSide, setCompareSide] = useState<"before" | "after">("after");
  const activeShot = hasCompare
    ? compareSide === "before"
      ? view.before
      : view.shot
    : view.shot;
  const loadedShot = useFrontShot(activeShot?.name, {
    thumb: false,
    cacheScope: shotCacheScope,
    getShotImage,
    loadShotImage,
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onBack();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onBack]);

  const title = state
    ? state.name
      ? `${state.screen} (${state.name})`
      : state.screen
    : view.state;

  const metaParts = [
    frontSizeLabel(view.size, lang),
    frontThemeLabel(view.theme, lang),
    frontLanguageLabel(view.language, lang),
  ];
  if (showDataMode || view.data !== "normal") {
    metaParts.push(frontDataModeLabel(view.data, lang));
  }

  const statusBadge =
    view.status === "ok"
      ? { cls: "is-emerald", text: tr("Bez uwag") }
      : view.status === "failed"
        ? { cls: "is-rose", text: tr("Nie udało się otworzyć") }
        : view.status === "checking"
          ? { cls: "is-accent", text: tr("Sprawdza ponownie…") }
          : { cls: "", text: tr("Czeka") };

  return (
    <section className="fr-detail" aria-label={tr("Podgląd widoku")}>
      <div className="fr-detail-bar">
        <button type="button" className="fr-btn is-ghost" onClick={onBack}>
          <ArrowLeft size={14} aria-hidden="true" />
          {tr("Wróć do ściany")}
        </button>

        {hasCompare && (
          <div className="fr-seg" role="group" aria-label={tr("Porównanie przed i po")}>
            <button
              type="button"
              className="fr-seg-btn"
              aria-pressed={compareSide === "before"}
              onClick={() => setCompareSide("before")}
            >
              {tr("Przed")}
            </button>
            <button
              type="button"
              className="fr-seg-btn"
              aria-pressed={compareSide === "after"}
              onClick={() => setCompareSide("after")}
            >
              {tr("Po")}
            </button>
          </div>
        )}
      </div>

      <div className="fr-detail-grid">
        <div className="fr-stage-card">
          <header className="fr-stage-head">
            <div className="fr-grow">
              <strong className="fr-stage-title">{title}</strong>
              <span className="fr-caption fr-muted">{metaParts.join(" · ")}</span>
            </div>
            <span className={`fr-badge ${statusBadge.cls}`}>{statusBadge.text}</span>
          </header>

          {activeShot ? (
            <div className="fr-shot-scroll">
              <div
                className="fr-shot-canvas"
                style={{
                  aspectRatio: `${activeShot.width} / ${activeShot.height}`,
                  maxWidth: activeShot.width,
                }}
              >
                {loadedShot.status === "loading" ? (
                  <div className="fr-shot-placeholder" role="status">
                    {tr("Wczytuję zdjęcie…")}
                  </div>
                ) : loadedShot.status === "error" || !loadedShot.src ? (
                  <div className="fr-shot-placeholder is-error" role="alert">
                    {tr("Nie udało się wczytać zdjęcia tego widoku.")}
                  </div>
                ) : (
                  <img
                    className="fr-shot-img"
                    src={loadedShot.src}
                    alt={
                      hasCompare
                        ? `${compareSide === "before" ? tr("Przed") : tr("Po")}: ${title}`
                        : title
                    }
                    data-shot-name={activeShot.name}
                  />
                )}
              </div>
            </div>
          ) : (
            <div className="fr-wall-empty">{tr("Brak zdjęcia tego widoku")}</div>
          )}
        </div>

        <aside className="fr-info-card" aria-label={tr("Szczegóły widoku")}>
          <h2 className="fr-info-title">{title}</h2>

          {view.status === "ok" && (
            <div className="fr-inline-status is-emerald" role="status">
              <CheckCircle2 size={16} aria-hidden="true" />
              <span>{tr("Widok sprawdzony bez uwag.")}</span>
            </div>
          )}

          {hasCompare && (
            <div className="fr-info-block">
              <span className="fr-info-lbl">{tr("Zmiana wyglądu")}</span>
              <p>{tr("Ten widok różni się od poprzedniego sprawdzenia. Przełącz „Przed | Po”, aby porównać.")}</p>
            </div>
          )}

          {state && state.steps.length > 0 && (
            <div className="fr-info-block">
              <span className="fr-info-lbl">{tr("Droga do tego widoku")}</span>
              <ol className="fr-step-list">
                {state.steps.map((s, i) => (
                  <li key={i}>{stepLabel(s, tr)}</li>
                ))}
              </ol>
            </div>
          )}

          {state && state.files.length > 0 && (
            <div className="fr-info-block">
              <span className="fr-info-lbl">{tr("Pliki tego ekranu")}</span>
              <div className="fr-row-wrap">
                {state.files.map((file) => (
                  <code key={file} className="fr-file-chip">
                    {file}
                  </code>
                ))}
              </div>
            </div>
          )}
        </aside>
      </div>
    </section>
  );
}
