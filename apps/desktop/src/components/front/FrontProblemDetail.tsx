import { useEffect, useRef, useState } from "react";
import { ArrowLeft, CheckCircle2, ChevronLeft, ChevronRight, Wrench } from "lucide-react";
import type { FrontProblem, FrontRect, FrontShot, FrontState, FrontStep, FrontView } from "@desk2/protocol";
import {
  countViews,
  frontDataModeLabel,
  frontKindWhy,
  frontSizeLabel,
  frontText,
  frontThemeLabel,
  type FrontLang,
} from "./frontText";
import { useFrontShot, type FrontShotLoadFn } from "./frontShots";

export interface FrontProblemDetailProps {
  problem: FrontProblem;
  /** The view the person came from: the problem opens there, not at its first place. */
  viewId?: string | null;
  views: Record<string, FrontView>;
  states: Record<string, FrontState>;
  /** Resolves an image URL strictly by shot.name / before.name. */
  getShotImage?: (shotName: string) => string;
  /** Async full-size shot loader backed by `api.frontShot`. */
  loadShotImage?: FrontShotLoadFn;
  shotCacheScope?: string;
  showDataMode?: boolean;
  aiDisabled?: boolean;
  busyFix?: boolean;
  busyKeep?: boolean;
  actionError?: string | null;
  onBack: () => void;
  onFix: (problemId: string) => void;
  onKeep: (problemId: string) => void;
  onUndoKeep: (problemId: string) => void;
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

function sevBadge(severity: FrontProblem["severity"], tr: (s: string) => string): { cls: string; text: string } {
  if (severity === "high") return { cls: "is-rose", text: tr("Krytyczny") };
  if (severity === "medium") return { cls: "is-amber", text: tr("Ważny") };
  return { cls: "", text: tr("Drobny") };
}

function rectOverlayStyle(rect: FrontRect, shot: FrontShot): React.CSSProperties {
  // Coordinates of FrontRect are in CSS pixels of `shot.width` x `shot.height`.
  // Scaling horizontally by `shot.width` and vertically by `shot.height` keeps boxes aligned at any display width.
  const w = Math.max(1, shot.width);
  const h = Math.max(1, shot.height);
  return {
    left: `${(rect.x / w) * 100}%`,
    top: `${(rect.y / h) * 100}%`,
    width: `${(rect.width / w) * 100}%`,
    height: `${(rect.height / h) * 100}%`,
  };
}

function placeOptionLabel(
  idx: number,
  view: FrontView | undefined,
  st: FrontState | undefined,
  showDataMode: boolean,
  lang: FrontLang,
): string {
  if (!view) return `#${idx + 1}`;
  const screen = st ? (st.name ? `${st.screen} (${st.name})` : st.screen) : view.state;
  const parts = [
    `${idx + 1}. ${screen}`,
    frontSizeLabel(view.size, lang),
    frontThemeLabel(view.theme, lang),
    view.language.toUpperCase(),
  ];
  if (showDataMode || view.data !== "normal") {
    parts.push(frontDataModeLabel(view.data, lang));
  }
  return parts.join(" · ");
}

/**
 * Problem detail with:
 * - App-drawn highlight rectangles from `places[].rects` scaled by `shot.width`
 * - Tall-page vertical scrolling (auto-scrolled to the defect; synchronized before/after scroll)
 * - Full navigation across EVERY place of a problem (not capped at 5)
 * - Non-colliding Before/After labels and keyboard-accessible slider
 */
export function FrontProblemDetail({
  problem,
  viewId = null,
  views,
  states,
  getShotImage,
  loadShotImage,
  shotCacheScope,
  showDataMode = false,
  aiDisabled = false,
  busyFix = false,
  busyKeep = false,
  actionError = null,
  onBack,
  onFix,
  onKeep,
  onUndoKeep,
  tr,
  lang,
}: FrontProblemDetailProps) {
  const [placeIdx, setPlaceIdx] = useState(() => Math.max(0, problem.places.findIndex((pl) => pl.view === viewId)));
  const [sliderPos, setSliderPos] = useState(50);
  const scrollRef = useRef<HTMLDivElement | null>(null);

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

  const safeIdx = Math.min(placeIdx, Math.max(0, problem.places.length - 1));
  const activePlace = problem.places[safeIdx];
  const activeView = activePlace ? views[activePlace.view] : undefined;
  const activeState = activeView ? states[activeView.state] : undefined;

  const isFixed = problem.status === "fixed";
  const isKept = problem.status === "kept";
  const isFixing = problem.status === "fixing" || problem.status === "checking";
  const sev = sevBadge(problem.severity, tr);

  const shot = activeView?.shot;
  const beforeShot = activeView?.before;
  const showCompare = Boolean(beforeShot && shot && (isFixed || activeView?.changed));
  const displayShot = showCompare ? beforeShot! : shot;
  const loadedShot = useFrontShot(shot?.name, {
    thumb: false,
    cacheScope: shotCacheScope,
    getShotImage,
    loadShotImage,
  });
  const loadedBefore = useFrontShot(showCompare ? beforeShot?.name : undefined, {
    thumb: false,
    cacheScope: shotCacheScope,
    getShotImage,
    loadShotImage,
  });
  const rects = activePlace?.rects ?? [];
  const firstRectY = rects[0]?.y ?? null;

  // Auto-scroll tall screenshots to the first defect rect whenever problem or place changes
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !displayShot || firstRectY === null) return;
    const totalH = el.scrollHeight || (el.clientWidth * displayShot.height) / Math.max(1, displayShot.width);
    const viewH = el.clientHeight || 420;
    if (totalH <= viewH) {
      el.scrollTop = 0;
      return;
    }
    const targetPx = (firstRectY / Math.max(1, displayShot.height)) * totalH;
    el.scrollTop = Math.max(0, Math.round(targetPx - viewH * 0.3));
  }, [problem.id, safeIdx, displayShot?.name, displayShot?.height, displayShot?.width, firstRectY]);

  const title = frontText(problem.title, lang);
  const why = frontKindWhy(problem.kind, lang);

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

  const metaParts: string[] = [];
  if (activeView) {
    metaParts.push(frontSizeLabel(activeView.size, lang));
    metaParts.push(frontThemeLabel(activeView.theme, lang));
    metaParts.push(activeView.language.toUpperCase());
    if (showDataMode || activeView.data !== "normal") {
      metaParts.push(frontDataModeLabel(activeView.data, lang));
    }
  }

  return (
    <section className="fr-detail" aria-label={tr("Szczegół problemu")}>
      <div className="fr-detail-bar">
        <button type="button" className="fr-btn is-ghost" onClick={onBack}>
          <ArrowLeft size={14} aria-hidden="true" />
          {tr("Wróć do ściany")}
        </button>

        {problem.places.length > 1 && (
          <div className="fr-place-nav" role="group" aria-label={tr("Gdzie występuje")}>
            <button
              type="button"
              className="fr-btn is-ghost fr-btn-icon"
              aria-label={tr("Poprzednie miejsce")}
              disabled={safeIdx <= 0}
              onClick={() => setPlaceIdx((i) => Math.max(0, i - 1))}
            >
              <ChevronLeft size={14} aria-hidden="true" />
            </button>

            <select
              className="fr-select fr-place-select"
              aria-label={tr("Wybierz miejsce problemu")}
              value={safeIdx}
              onChange={(e) => setPlaceIdx(Number(e.target.value))}
            >
              {problem.places.map((pl, idx) => {
                const v = views[pl.view];
                const st = v ? states[v.state] : undefined;
                return (
                  <option key={`${pl.view}-${idx}`} value={idx}>
                    {placeOptionLabel(idx, v, st, showDataMode, lang)}
                  </option>
                );
              })}
            </select>

            <button
              type="button"
              className="fr-btn is-ghost fr-btn-icon"
              aria-label={tr("Następne miejsce")}
              disabled={safeIdx >= problem.places.length - 1}
              onClick={() => setPlaceIdx((i) => Math.min(problem.places.length - 1, i + 1))}
            >
              <ChevronRight size={14} aria-hidden="true" />
            </button>

            <span className="fr-badge fr-nums">
              {safeIdx + 1} / {problem.places.length}
            </span>
          </div>
        )}
      </div>

      <div className="fr-detail-grid">
        <div className="fr-stage-card">
          <header className="fr-stage-head">
            <div className="fr-grow">
              <strong className="fr-stage-title">
                {activeState
                  ? activeState.name
                    ? `${activeState.screen} (${activeState.name})`
                    : activeState.screen
                  : title}
              </strong>
              <span className="fr-caption fr-muted">
                {metaParts.length > 0 ? metaParts.join(" · ") : tr("Widok problemu")}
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

          {showCompare && beforeShot && shot ? (
            <div className="fr-ba-shell">
              {/* Labels live cleanly in their own bar above the stage so they never collide at 50% */}
              <div className="fr-ba-bar" aria-hidden="true">
                <span className="fr-badge is-rose">{tr("Przed")}</span>
                <span className="fr-caption fr-muted">{tr("Przeciągnij suwak albo użyj strzałek lewo/prawo.")}</span>
                <span className="fr-badge is-emerald">{tr("Po poprawce")}</span>
              </div>

              {/* Single scroll container keeps tall Before and After pages 100% scroll-locked together */}
              <div
                ref={scrollRef}
                className="fr-shot-scroll"
                style={{ ["--ba-pos" as string]: `${sliderPos}%` }}
              >
                <div
                  className="fr-ba-canvas"
                  style={{ aspectRatio: `${beforeShot.width} / ${beforeShot.height}`, maxWidth: beforeShot.width }}
                >
                  <div className="fr-shot-layer is-before">
                    {loadedBefore.status === "loading" ? (
                      <div className="fr-shot-placeholder" role="status">{tr("Wczytuję zdjęcie…")}</div>
                    ) : loadedBefore.status === "error" || !loadedBefore.src ? (
                      <div className="fr-shot-placeholder is-error" role="alert">{tr("Nie udało się wczytać zdjęcia tego widoku.")}</div>
                    ) : (
                      <img
                        className="fr-shot-img"
                        src={loadedBefore.src}
                        alt={`${tr("Przed")}: ${title}`}
                        data-shot-name={beforeShot.name}
                      />
                    )}
                    {rects.map((r, i) => (
                      <div
                        key={i}
                        className="fr-rect-mark"
                        style={rectOverlayStyle(r, beforeShot)}
                        aria-hidden="true"
                      />
                    ))}
                  </div>

                  <div className="fr-shot-layer is-after">
                    {loadedShot.status === "loading" ? (
                      <div className="fr-shot-placeholder" role="status">{tr("Wczytuję zdjęcie…")}</div>
                    ) : loadedShot.status === "error" || !loadedShot.src ? (
                      <div className="fr-shot-placeholder is-error" role="alert">{tr("Nie udało się wczytać zdjęcia tego widoku.")}</div>
                    ) : (
                      <img
                        className="fr-shot-img"
                        src={loadedShot.src}
                        alt={`${tr("Po poprawce")}: ${title}`}
                        data-shot-name={shot.name}
                      />
                    )}
                  </div>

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
            </div>
          ) : shot ? (
            <div ref={scrollRef} className="fr-shot-scroll">
              <div
                className="fr-shot-canvas"
                style={{ aspectRatio: `${shot.width} / ${shot.height}`, maxWidth: shot.width }}
              >
                {loadedShot.status === "loading" ? (
                  <div className="fr-shot-placeholder" role="status">{tr("Wczytuję zdjęcie…")}</div>
                ) : loadedShot.status === "error" || !loadedShot.src ? (
                  <div className="fr-shot-placeholder is-error" role="alert">{tr("Nie udało się wczytać zdjęcia tego widoku.")}</div>
                ) : (
                  <img
                    className="fr-shot-img"
                    src={loadedShot.src}
                    alt={title}
                    data-shot-name={shot.name}
                  />
                )}
                {!isFixed &&
                  rects.map((r, i) => (
                    <div
                      key={i}
                      className="fr-rect-mark"
                      style={rectOverlayStyle(r, shot)}
                      aria-hidden="true"
                    />
                  ))}
              </div>
            </div>
          ) : (
            <div className="fr-wall-empty">{tr("Widok problemu")}</div>
          )}
        </div>

        <aside className="fr-info-card" aria-label={tr("Szczegół problemu")}>
          <h2 className="fr-info-title">{title}</h2>

          <div className="fr-info-block">
            <span className="fr-info-lbl">{tr("Dlaczego to przeszkadza")}</span>
            <p>{why}</p>
          </div>

          <div className="fr-info-block">
            <span className="fr-info-lbl">{tr("Gdzie występuje")}</span>
            <p>
              {countViews(problem.places.length, lang)}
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
              <button type="button" className="fr-btn is-subtle" disabled={busyKeep} onClick={() => onUndoKeep(problem.id)}>
                {tr("Cofnij")}
              </button>
            </div>
          )}

          {actionError && (
            <p className="fr-action-err" role="alert">
              {actionError}
            </p>
          )}

          <div className="fr-info-acts">
            <button
              type="button"
              className="fr-btn is-primary is-lg"
              disabled={isFixed || isFixing || busyFix || aiDisabled}
              title={aiDisabled ? tr("Czeka na limit AI") : undefined}
              onClick={() => onFix(problem.id)}
            >
              <Wrench size={14} aria-hidden="true" />
              {isFixed
                ? tr("Naprawione")
                : busyFix || problem.status === "fixing"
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
                disabled={isFixing || busyKeep}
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
