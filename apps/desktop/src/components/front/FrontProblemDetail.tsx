import { useState } from "react";
import { ArrowLeft, CheckCircle2, Wrench } from "lucide-react";
import type { FrontProblem, FrontState, FrontStep, FrontView } from "@desk2/protocol";

export interface FrontProblemDetailProps {
  problem: FrontProblem;
  views: Record<string, FrontView>;
  states: Record<string, FrontState>;
  getViewImage: (viewId: string, variant: "thumb" | "before" | "after") => string;
  aiDisabled?: boolean;
  onBack: () => void;
  onFix: (problemId: string) => void;
  onKeep: (problemId: string) => void;
  onUndoKeep: (problemId: string) => void;
  tr: (text: string) => string;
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

function sevBadge(severity: FrontProblem["severity"], tr: (s: string) => string): { cls: string; text: string } {
  if (severity === "high") return { cls: "is-rose", text: tr("Krytyczny") };
  if (severity === "medium") return { cls: "is-amber", text: tr("Ważny") };
  return { cls: "", text: tr("Drobny") };
}

/**
 * Problem detail + interactive before/after slider.
 * Fixes mockup self-critique #2: "Przed" and "Po poprawce" labels sit cleanly in the top bar
 * outside the clipped comparison region so they never collide at 50%.
 */
export function FrontProblemDetail({
  problem,
  views,
  states,
  getViewImage,
  aiDisabled = false,
  onBack,
  onFix,
  onKeep,
  onUndoKeep,
  tr,
}: FrontProblemDetailProps) {
  const [placeIdx, setPlaceIdx] = useState(0);
  const [sliderPos, setSliderPos] = useState(50);

  const safeIdx = Math.min(placeIdx, Math.max(0, problem.places.length - 1));
  const activePlace = problem.places[safeIdx];
  const activeView = activePlace ? views[activePlace.view] : undefined;
  const activeState = activeView ? states[activeView.state] : undefined;

  const isFixed = problem.status === "fixed";
  const isKept = problem.status === "kept";
  const isFixing = problem.status === "fixing" || problem.status === "checking";
  const showCompare = isFixed || Boolean(activeView?.changed);
  const sev = sevBadge(problem.severity, tr);

  const viewId = activePlace?.view ?? problem.id;
  const beforeSrc = getViewImage(viewId, "before");
  const afterSrc = getViewImage(viewId, "after");

  const screenList = [
    ...new Set(
      problem.places
        .map((pl) => {
          const v = views[pl.view];
          return v ? states[v.state]?.screen : undefined;
        })
        .filter((s): s is string => Boolean(s)),
    ),
  ];

  return (
    <section className="fr-detail" aria-label={tr("Szczegół problemu")}>
      <div className="fr-detail-bar">
        <button type="button" className="fr-btn is-ghost" onClick={onBack}>
          <ArrowLeft size={14} aria-hidden="true" />
          {tr("Wróć do ściany")}
        </button>
        {problem.places.length > 1 && (
          <div className="fr-row-wrap" role="group" aria-label={tr("Gdzie występuje")}>
            {problem.places.slice(0, 5).map((pl, idx) => {
              const v = views[pl.view];
              const st = v ? states[v.state] : undefined;
              const th = v ? (v.theme === "dark" ? tr("Ciemny") : tr("Jasny")) : "";
              const lbl = st && v
                ? `${st.screen} · ${th} · ${v.language.toUpperCase()}`
                : `#${idx + 1}`;
              return (
                <button
                  key={pl.view}
                  type="button"
                  className="fr-pill"
                  aria-pressed={idx === safeIdx}
                  onClick={() => setPlaceIdx(idx)}
                >
                  {lbl}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="fr-detail-grid">
        <div className="fr-stage-card">
          <header className="fr-stage-head">
            <div className="fr-grow">
              <strong className="fr-stage-title">
                {activeState ? `${activeState.screen} (${activeState.name})` : problem.title}
              </strong>
              <span className="fr-caption fr-muted">
                {activeView
                  ? `${activeView.size === "phone" ? tr("Telefon") : activeView.size === "tablet" ? tr("Tablet") : tr("Komputer")} · ${activeView.theme === "dark" ? tr("Ciemny") : tr("Jasny")} · ${activeView.language.toUpperCase()}`
                  : tr("Widok problemu")}
              </span>
            </div>
            <span className={`fr-badge ${isFixed ? "is-emerald" : isKept ? "" : sev.cls}`}>
              {isFixed
                ? tr("Naprawione")
                : isKept
                  ? tr("To celowe")
                  : problem.status === "back"
                    ? tr("Wróciło")
                    : sev.text}
            </span>
          </header>

          {showCompare ? (
            <div className="fr-ba-shell">
              {/* Labels live cleanly in their own bar above the stage so they never collide at 50% */}
              <div className="fr-ba-bar" aria-hidden="true">
                <span className="fr-badge is-rose">{tr("Przed")}</span>
                <span className="fr-caption fr-muted">{tr("Przeciągnij suwak albo użyj strzałek lewo/prawo.")}</span>
                <span className="fr-badge is-emerald">{tr("Po poprawce")}</span>
              </div>
              <div className="fr-ba-stage" style={{ ["--ba-pos" as string]: `${sliderPos}%` }}>
                <img className="fr-ba-img" src={beforeSrc} alt={`${tr("Przed")}: ${problem.title}`} />
                <img
                  className="fr-ba-img is-after"
                  src={afterSrc}
                  alt={`${tr("Po poprawce")}: ${problem.title}`}
                />
                <div className="fr-ba-line" aria-hidden="true">
                  <span className="fr-ba-knob">↔</span>
                </div>
                <input
                  type="range"
                  className="fr-ba-range"
                  min={0}
                  max={100}
                  value={sliderPos}
                  aria-label={tr("Suwak porównania przed i po")}
                  aria-valuetext={`${sliderPos}%`}
                  onChange={(e) => setSliderPos(Number(e.target.value))}
                />
              </div>
            </div>
          ) : (
            <div className="fr-shot-box">
              <img className="fr-shot-img" src={beforeSrc} alt={problem.title} />
            </div>
          )}
        </div>

        <aside className="fr-info-card" aria-label={tr("Szczegół problemu")}>
          <h2 className="fr-info-title">{problem.title}</h2>

          <div className="fr-info-block">
            <span className="fr-info-lbl">{tr("Dlaczego to przeszkadza")}</span>
            <p>{problem.why}</p>
          </div>

          <div className="fr-info-block">
            <span className="fr-info-lbl">{tr("Gdzie występuje")}</span>
            <p>
              {problem.places.length} {problem.places.length === 1 ? tr("1 widok").replace(/^1 /, "") : tr("{n} widoków").replace("{n} ", "")}
              {screenList.length > 0 ? ` · ${screenList.join(", ")}` : ""}
            </p>
          </div>

          {problem.file && (
            <div className="fr-info-block">
              <span className="fr-info-lbl">{tr("Plik w projekcie")}</span>
              <code className="fr-file-chip">
                {problem.line ? `${problem.file}:${problem.line}` : problem.file}
              </code>
            </div>
          )}

          {problem.steps && problem.steps.length > 0 && (
            <div className="fr-info-block">
              <span className="fr-info-lbl">{tr("Jak odtworzyć")}</span>
              <ol className="fr-step-list">
                {problem.steps.map((s, i) => (
                  <li key={i}>{stepLabel(s, tr)}</li>
                ))}
              </ol>
            </div>
          )}

          {isFixed && (
            <div className="fr-inline-status is-emerald" role="status">
              <CheckCircle2 size={16} aria-hidden="true" />
              <span>{tr("Naprawione i ponownie sprawdzone przez Desk.")}</span>
            </div>
          )}

          {isKept && (
            <div className="fr-inline-status is-quiet" role="status">
              <span>{tr("Zapamiętane jako celowe — Desk nie będzie tego zgłaszał.")}</span>
              <button type="button" className="fr-btn is-subtle" onClick={() => onUndoKeep(problem.id)}>
                {tr("Cofnij")}
              </button>
            </div>
          )}

          <div className="fr-info-acts">
            <button
              type="button"
              className="fr-btn is-primary is-lg"
              disabled={isFixed || isFixing || aiDisabled}
              title={aiDisabled ? tr("Czeka na limit AI") : undefined}
              onClick={() => onFix(problem.id)}
            >
              <Wrench size={14} aria-hidden="true" />
              {isFixed
                ? tr("Naprawione")
                : problem.status === "fixing"
                  ? tr("Naprawia…")
                  : problem.status === "checking"
                    ? tr("Sprawdza ponownie…")
                    : aiDisabled
                      ? tr("Czeka na limit AI")
                      : tr("Napraw")}
            </button>
            {!isKept && !isFixed && (
              <button
                type="button"
                className="fr-btn is-ghost is-lg"
                disabled={isFixing}
                onClick={() => onKeep(problem.id)}
              >
                {tr("To celowe")}
              </button>
            )}
          </div>
        </aside>
      </div>
    </section>
  );
}
