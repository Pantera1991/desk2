import { useMemo, useState } from "react";
import { Play, RotateCcw, Square, Wrench, Zap } from "lucide-react";
import type { FrontProblem, FrontSize, FrontView } from "@desk2/protocol";
import { useTr } from "@/dc/useTr";
import {
  DEFAULT_FRONT_FILTERS,
  formatDuration,
  selectActiveProblems,
  selectActiveProblemsByView,
  selectFilteredViews,
  selectRunScope,
  selectScreenNames,
  selectSortedProblems,
  type FrontFilters,
  type FrontStoreState,
} from "./frontState";
import { FrontDetect } from "./FrontDetect";
import {
  FrontAiLimitBanner,
  FrontCleanBanner,
  FrontFailedCard,
  FrontSkippedNotice,
  FrontStoppedBanner,
  type FrontAiLimitInfo,
} from "./FrontEdgeState";
import { FrontProblemDetail } from "./FrontProblemDetail";
import { FrontWall } from "./FrontWall";
import "./front.css";

export interface FrontActions {
  onAllowAndStart?: () => void;
  onStartCheck?: () => void;
  onStopCheck?: () => void;
  onFixProblem?: (problemId: string) => void;
  onFixAll?: (problemIds: string[]) => void;
  onKeepProblem?: (problemId: string) => void;
  onUndoKeep?: (problemId: string) => void;
  onAskAgentStart?: () => void;
  onPrepareSampleData?: () => void;
  onSwitchAccount?: () => void;
}

export interface FrontScreensViewProps {
  state: FrontStoreState;
  getViewImage: (viewId: string, variant: "thumb" | "before" | "after") => string;
  actions?: FrontActions;
  aiLimit?: FrontAiLimitInfo;
  startErrorLog?: string;
  /** Optional problem id to open directly in detail view (e.g. deep link or preview). */
  initialProblemId?: string | null;
  /** Optional translator override (e.g. for preview or tests). */
  tr?: (text: string) => string;
}

function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));
}

function pluralViews(n: number, tr: (s: string) => string): string {
  if (n === 1) return tr("1 widok");
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 >= 2 && mod10 <= 4 && !(mod100 >= 12 && mod100 <= 14)) {
    return fill(tr("{n} widoki"), { n });
  }
  return fill(tr("{n} widoków"), { n });
}

function problemStatusBadge(p: FrontProblem, tr: (s: string) => string): { cls: string; text: string } {
  if (p.status === "fixed") return { cls: "is-emerald", text: tr("Naprawione") };
  if (p.status === "fixing") return { cls: "is-amber", text: tr("Naprawia…") };
  if (p.status === "checking") return { cls: "is-accent", text: tr("Sprawdza ponownie…") };
  if (p.status === "kept") return { cls: "", text: tr("To celowe") };
  if (p.status === "back") return { cls: "is-rose", text: tr("Wróciło") };
  const viewsText = pluralViews(p.places.length, tr);
  return { cls: p.severity === "high" ? "is-rose" : p.severity === "medium" ? "is-amber" : "", text: viewsText };
}

/**
 * Project "Ekrany" (Screens) view.
 * Built strictly from FrontStoreState (derived from FrontEvent stream) + external action callbacks.
 */
export function FrontScreensView({
  state,
  getViewImage,
  actions = {},
  aiLimit,
  startErrorLog,
  initialProblemId = null,
  tr: trProp,
}: FrontScreensViewProps) {
  const defaultTr = useTr();
  const tr = trProp ?? defaultTr;

  const [filters, setFilters] = useState<FrontFilters>(DEFAULT_FRONT_FILTERS);
  const [selectedProblemId, setSelectedProblemId] = useState<string | null>(initialProblemId);
  const [selectedViewId, setSelectedViewId] = useState<string | null>(null);
  const [showRunOnly, setShowRunOnly] = useState(true);

  const run = state.run;
  const scope = useMemo(() => selectRunScope(state), [state]);
  const sortedProblems = useMemo(() => selectSortedProblems(state), [state]);
  const activeProblems = useMemo(() => selectActiveProblems(state), [state]);
  const activeByView = useMemo(() => selectActiveProblemsByView(state), [state]);
  const screenNames = useMemo(() => selectScreenNames(state), [state]);

  const effectiveRunOnly = scope.isIncremental && showRunOnly;
  const filteredViews = useMemo(
    () => selectFilteredViews(state, filters, effectiveRunOnly),
    [state, filters, effectiveRunOnly],
  );

  const selectedProblem = selectedProblemId ? state.problems[selectedProblemId] ?? null : null;

  // 1. First-time detection before project is allowed
  if (!state.project.allowed && !run) {
    return (
      <div className="fr-root">
        <FrontDetect
          project={state.project}
          onAllowAndStart={() => actions.onAllowAndStart?.()}
          tr={tr}
        />
      </div>
    );
  }

  // 2. Start failure edge state
  if (run?.phase === "failed") {
    return (
      <div className="fr-root">
        <FrontFailedCard
          run={run}
          startErrorLog={startErrorLog}
          onAskAgentStart={actions.onAskAgentStart}
          onStartCheck={actions.onStartCheck}
          tr={tr}
        />
      </div>
    );
  }

  const isMapping = run?.phase === "mapping" || run?.phase === "starting";
  const isRunning = run?.phase === "mapping" || run?.phase === "starting" || run?.phase === "checking";
  const aiExhausted = Boolean(aiLimit?.exhausted);

  const totalViewsDisplayed = effectiveRunOnly ? scope.runViews : state.viewOrder.length;
  const brokenViewIds = new Set(activeProblems.flatMap((p) => p.places.map((pl) => pl.view)));
  const okViewsCount = Math.max(0, (run?.checked ?? 0) - brokenViewIds.size);

  // Screen-reader announcement (concise, natural words)
  const srStatus = !run
    ? ""
    : isMapping
      ? `${tr("Mapowanie projektu")}: ${run.states} ${tr("znalezionych stanów")}.`
      : scope.isIncremental
        ? fill(tr("Sprawdzono {n} z {total} widoków (zmieniony plik: {files})."), {
            n: run.checked,
            total: scope.totalMappedViews,
            files: scope.changedFiles.join(", "),
          })
        : run.phase === "done"
          ? `${run.checked} ${tr("sprawdzonych widoków")}, ${activeProblems.length} ${tr("zgrupowanych problemów")}.`
          : run.phase === "stopped"
            ? fill(tr("Zatrzymano przy {checked} z {views} widoków."), { checked: run.checked, views: run.views })
            : `${run.checked} / ${run.views} ${tr("sprawdzonych widoków")}.`;

  const hasFilters =
    filters.screen !== "all" ||
    filters.size !== "all" ||
    filters.theme !== "all" ||
    filters.language !== "all" ||
    filters.onlyProblems;

  const handleSelectView = (view: FrontView) => {
    setSelectedViewId(view.id);
    const hit = activeByView.get(view.id)?.[0];
    if (hit) {
      setSelectedProblemId(hit.id);
      return;
    }
    const anyProb = sortedProblems.find((p) => p.places.some((pl) => pl.view === view.id));
    if (anyProb) setSelectedProblemId(anyProb.id);
  };

  return (
    <div className="fr-root">
      <div className="fr-sr" role="status" aria-live="polite">
        {srStatus}
      </div>

      {/* Top compact summary bar (tight vertical rhythm so all 6 rows fit cleanly at 1280px!) */}
      <header className="fr-hero">
        <div className="fr-metrics">
          {isMapping ? (
            <>
              <div className="fr-metric">
                <span className="fr-metric-val fr-nums">{run?.states ?? 0}</span>
                <span className="fr-metric-lbl">{tr("znalezionych stanów")}</span>
              </div>
              <div className="fr-metric">
                <span className="fr-metric-val fr-nums">{state.viewOrder.length}</span>
                <span className="fr-metric-lbl">{tr("widoków na ścianie")}</span>
              </div>
              <div className="fr-metric">
                <span className="fr-metric-val fr-mono">{formatDuration(run?.ms ?? 0)}</span>
                <span className="fr-metric-lbl">{tr("czas przebiegu")}</span>
              </div>
            </>
          ) : (
            <>
              <div className="fr-metric">
                <span className="fr-metric-val fr-nums">
                  {run?.checked ?? 0}
                  {run && run.views > 0 && <small> / {run.views}</small>}
                </span>
                <span className="fr-metric-lbl">
                  {scope.isIncremental
                    ? fill(tr("sprawdzonych z {total} widoków"), { total: scope.totalMappedViews })
                    : tr("sprawdzonych widoków")}
                </span>
              </div>
              <div className="fr-metric">
                <span className={`fr-metric-val fr-nums ${activeProblems.length > 0 ? "is-rose" : "is-emerald"}`}>
                  {activeProblems.length}
                </span>
                <span className="fr-metric-lbl">{tr("zgrupowanych problemów")}</span>
              </div>
              <div className="fr-metric">
                <span className="fr-metric-val is-emerald fr-nums">{okViewsCount}</span>
                <span className="fr-metric-lbl">{tr("widoków bez uwag")}</span>
              </div>
              <div className="fr-metric">
                <span className="fr-metric-val fr-mono">{formatDuration(run?.ms ?? 0)}</span>
                <span className="fr-metric-lbl">{tr("czas przebiegu")}</span>
              </div>
            </>
          )}
        </div>

        <div className="fr-actions">
          {!isMapping && activeProblems.length > 0 && actions.onFixAll && (
            <button
              type="button"
              className="fr-btn is-primary"
              disabled={aiExhausted}
              title={aiExhausted ? tr("Czeka na limit AI") : undefined}
              onClick={() => actions.onFixAll?.(activeProblems.map((p) => p.id))}
            >
              <Wrench size={14} aria-hidden="true" />
              {aiExhausted
                ? tr("Czeka na limit AI")
                : fill(tr("Napraw wszystkie ({n})"), { n: activeProblems.length })}
            </button>
          )}
          {isRunning && actions.onStopCheck ? (
            <button type="button" className="fr-btn is-ghost" onClick={actions.onStopCheck}>
              <Square size={12} aria-hidden="true" />
              {tr("Przerwij")}
            </button>
          ) : (
            actions.onStartCheck && (
              <button type="button" className="fr-btn is-ghost" onClick={actions.onStartCheck}>
                {run ? <RotateCcw size={13} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
                {tr("Sprawdź ponownie")}
              </button>
            )
          )}
        </div>
      </header>

      {/* Mapping explanation (shown only during first-time mapping; same calm aesthetic) */}
      {isMapping && (
        <section className="fr-notice is-accent" role="status">
          <div className="fr-notice-head">
            <span className="fr-dot is-accent is-live" aria-hidden="true" />
            <strong>{tr("Mapowanie projektu")}</strong>
          </div>
          <p className="fr-notice-body">
            {tr("Desk odkrywa stany projektu po raz pierwszy — to potrzebne tylko raz. Potem będzie sprawdzał już tylko zmienione ekrany.")}
          </p>
        </section>
      )}

      {/* Fast incremental run banner (e.g. 12 of 336 views because src/pages/Cart.tsx changed) */}
      {scope.isIncremental && run && (
        <section className="fr-notice is-accent" role="status">
          <div className="fr-notice-head">
            <Zap size={15} aria-hidden="true" />
            <strong>{tr("Szybki przebieg po zmianie")}</strong>
            <span className="fr-badge is-accent fr-nums">
              {scope.runViews} / {scope.totalMappedViews}
            </span>
          </div>
          <p className="fr-notice-body">
            {fill(
              run.phase === "done"
                ? tr("Sprawdzono {n} z {total} widoków (zmieniony plik: {files}).")
                : tr("Sprawdzam {n} z {total} widoków, bo tylko one używają zmienionego pliku: {files}."),
              {
                n: scope.runViews,
                total: scope.totalMappedViews,
                files: scope.changedFiles.join(", "),
              },
            )}
          </p>
          <div className="fr-actions">
            <button
              type="button"
              className="fr-pill"
              aria-pressed={showRunOnly}
              onClick={() => setShowRunOnly(true)}
            >
              {fill(tr("Pokaż tylko ten przebieg ({n})"), { n: scope.runViews })}
            </button>
            <button
              type="button"
              className="fr-pill"
              aria-pressed={!showRunOnly}
              onClick={() => setShowRunOnly(false)}
            >
              {fill(tr("Pokaż całą mapę ({total})"), { total: scope.totalMappedViews })}
            </button>
          </div>
        </section>
      )}

      {/* AI limit notice (checking still works!) */}
      {aiLimit?.exhausted && (
        <FrontAiLimitBanner aiLimit={aiLimit} onSwitchAccount={actions.onSwitchAccount} tr={tr} />
      )}

      {/* Interrupted run banner */}
      {run?.phase === "stopped" && (
        <FrontStoppedBanner run={run} onStartCheck={actions.onStartCheck} tr={tr} />
      )}

      {/* Clean result banner with honest statement of what Desk does not check */}
      {run?.phase === "done" && activeProblems.length === 0 && (
        <FrontCleanBanner run={run} tr={tr} />
      )}

      {/* Problem detail view OR split Problems + Virtualized Wall */}
      {selectedProblem ? (
        <FrontProblemDetail
          problem={selectedProblem}
          views={state.views}
          states={state.states}
          getViewImage={getViewImage}
          aiDisabled={aiExhausted}
          onBack={() => setSelectedProblemId(null)}
          onFix={(id) => actions.onFixProblem?.(id)}
          onKeep={(id) => actions.onKeepProblem?.(id)}
          onUndoKeep={(id) => actions.onUndoKeep?.(id)}
          tr={tr}
        />
      ) : (
        <div className="fr-split">
          {/* Left: Grouped problems list (compact so all 6 rows fit cleanly at 1280px!) */}
          <section className="fr-panel" aria-label={tr("Problemy od najważniejszych")}>
            <div className="fr-panel-head">
              <h2>{tr("Problemy od najważniejszych")}</h2>
              <span className="fr-badge">{tr("Ten sam błąd = 1 wiersz")}</span>
            </div>

            {sortedProblems.length === 0 ? (
              <p className="fr-empty-msg">
                {isMapping
                  ? tr("Odkrywam stany i buduję ścianę…")
                  : isRunning
                    ? tr("Na razie czysto — sprawdzam kolejne widoki…")
                    : tr("Nic nie znaleziono")}
              </p>
            ) : (
              <ul className="fr-prob-list">
                {sortedProblems.map((prob) => {
                  const badge = problemStatusBadge(prob, tr);
                  const dotCls =
                    prob.status === "fixed"
                      ? "is-emerald"
                      : prob.status === "fixing"
                        ? "is-amber is-live"
                        : prob.status === "checking"
                          ? "is-accent is-live"
                          : prob.status === "kept"
                            ? "is-muted"
                            : prob.severity === "high" || prob.status === "back"
                              ? "is-rose"
                              : "is-amber";
                  return (
                    <li key={prob.id}>
                      <button
                        type="button"
                        className={`fr-prob-item ${prob.status === "kept" ? "is-muted-row" : ""}`}
                        onClick={() => {
                          setSelectedProblemId(prob.id);
                          setSelectedViewId(prob.places[0]?.view ?? null);
                        }}
                      >
                        <div className="fr-prob-top">
                          <span className="fr-prob-title-wrap">
                            <i className={`fr-dot ${dotCls}`} aria-hidden="true" />
                            <span className="fr-prob-title">{prob.title}</span>
                          </span>
                          <span className={`fr-badge ${badge.cls} fr-nums`}>{badge.text}</span>
                        </div>
                        <div className="fr-prob-meta">
                          <span className="fr-prob-why">{prob.why}</span>
                          {prob.file && <code className="fr-mono fr-prob-file">{prob.file}</code>}
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Right: Filters + Virtualized Screen Wall */}
          <section className="fr-panel" aria-label={tr("Ściana widoków")}>
            <div className="fr-panel-head">
              <h2>
                {isMapping
                  ? fill(tr("Ściana rośnie na żywo ({shown} widoków)"), { shown: filteredViews.length })
                  : fill(tr("Pokazano {shown} z {total}"), { shown: filteredViews.length, total: totalViewsDisplayed })}
              </h2>
              {hasFilters && (
                <button
                  type="button"
                  className="fr-btn is-subtle"
                  onClick={() => setFilters(DEFAULT_FRONT_FILTERS)}
                >
                  {tr("Wyczyść filtry")}
                </button>
              )}
            </div>

            {!isMapping && (
              <div className="fr-filters" role="group" aria-label={tr("Ściana widoków")}>
                <select
                  className="fr-select"
                  aria-label={tr("Ekran: wszystkie")}
                  value={filters.screen}
                  onChange={(e) => setFilters((f) => ({ ...f, screen: e.target.value }))}
                >
                  <option value="all">{tr("Ekran: wszystkie")}</option>
                  {screenNames.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>

                <select
                  className="fr-select"
                  aria-label={tr("Urządzenie: wszystkie")}
                  value={filters.size}
                  onChange={(e) => setFilters((f) => ({ ...f, size: e.target.value as FrontFilters["size"] }))}
                >
                  <option value="all">{tr("Urządzenie: wszystkie")}</option>
                  {state.project.sizes.map((sz: FrontSize) => (
                    <option key={sz} value={sz}>
                      {sz === "phone" ? tr("Telefon") : sz === "tablet" ? tr("Tablet") : tr("Komputer")}
                    </option>
                  ))}
                </select>

                <select
                  className="fr-select"
                  aria-label={tr("Motyw: wszystkie")}
                  value={filters.theme}
                  onChange={(e) => setFilters((f) => ({ ...f, theme: e.target.value }))}
                >
                  <option value="all">{tr("Motyw: wszystkie")}</option>
                  {state.project.themes.map((th) => (
                    <option key={th} value={th}>
                      {th === "dark" ? tr("Ciemny") : th === "light" ? tr("Jasny") : th}
                    </option>
                  ))}
                </select>

                <select
                  className="fr-select"
                  aria-label={tr("Język: wszystkie")}
                  value={filters.language}
                  onChange={(e) => setFilters((f) => ({ ...f, language: e.target.value }))}
                >
                  <option value="all">{tr("Język: wszystkie")}</option>
                  {state.project.languages.map((lg) => (
                    <option key={lg} value={lg}>
                      {lg === "pl" ? tr("Polski") : lg === "de" ? tr("Niemiecki") : lg === "en" ? tr("Angielski") : lg.toUpperCase()}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  className="fr-filter-chip"
                  aria-pressed={filters.onlyProblems}
                  onClick={() => setFilters((f) => ({ ...f, onlyProblems: !f.onlyProblems }))}
                >
                  <i className="fr-dot is-rose" aria-hidden="true" />
                  {tr("Tylko z problemem")}
                </button>
              </div>
            )}

            <FrontWall
              views={filteredViews}
              states={state.states}
              activeProblemsByView={activeByView}
              selectedViewId={selectedViewId}
              getViewImage={getViewImage}
              onSelectView={handleSelectView}
              tr={tr}
              isMapping={isMapping}
            />
          </section>
        </div>
      )}

      {/* Honest skipped list (login / server / unreachable) */}
      {run && run.skipped.length > 0 && (
        <FrontSkippedNotice
          skipped={run.skipped}
          onPrepareSampleData={actions.onPrepareSampleData}
          tr={tr}
        />
      )}
    </div>
  );
}
