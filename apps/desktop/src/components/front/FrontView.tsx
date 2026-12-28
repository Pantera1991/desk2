import { useCallback, useMemo, useState } from "react";
import { Play, RotateCcw, Square, Wrench, Zap } from "lucide-react";
import type { FrontDataMode, FrontProblem, FrontSize, FrontView } from "@desk2/protocol";
import { useTr } from "@/dc/useTr";
import type { FrontConsentChange } from "@/lib/api";
import { usePrefs } from "@/state/prefs";
import {
  DEFAULT_FRONT_FILTERS,
  formatDuration,
  selectAllViews,
  selectCleanVerdict,
  selectDataModes,
  selectFilteredViews,
  selectOpenProblems,
  selectOpenProblemsByView,
  selectRunViews,
  selectScreenNames,
  selectSortedProblems,
  selectThemes,
  selectViewCounts,
  type FrontFilters,
  type FrontStoreState,
} from "./frontState";
import {
  changedCleanWithOpenSentence,
  checkedOutOfViewsLabel,
  checkedViewsLabel,
  countProblems,
  countViews,
  foundStatesLabel,
  frontDataModeLabel,
  frontKindWhy,
  frontLanguageLabel,
  frontSizeLabel,
  frontText,
  frontThemeLabel,
  groupedProblemsLabel,
  okViewsLabel,
  wallViewsLabel,
  type FrontLang,
} from "./frontText";
import { FrontDetect } from "./FrontDetect";
import {
  FrontAiLimitBanner,
  FrontChangedCleanWithOpenBanner,
  FrontCleanBanner,
  FrontConsentCard,
  FrontFailedCard,
  FrontIncompleteViewsBanner,
  FrontRepairedBanner,
  FrontSkippedNotice,
  FrontStoppedBanner,
  type FrontAiLimitInfo,
} from "./FrontEdgeState";
import { FrontProblemDetail } from "./FrontProblemDetail";
import { FrontViewDetail } from "./FrontViewDetail";
import { FrontWall } from "./FrontWall";
import type { FrontShotLoadFn } from "./frontShots";
import "./front.css";

export interface FrontActions {
  onAllowAndStart?: () => void | Promise<void>;
  onStartCheck?: () => void | Promise<void>;
  onStopCheck?: () => void | Promise<void>;
  onFixProblem?: (problemId: string) => void | Promise<void>;
  onFixAll?: (problemIds: string[]) => void | Promise<void>;
  onKeepProblem?: (problemId: string) => void | Promise<void>;
  onUndoKeep?: (problemId: string) => void | Promise<void>;
  onAskAgentStart?: () => void | Promise<void>;
  onPrepareSampleData?: () => void | Promise<void>;
  onSwitchAccount?: () => void | Promise<void>;
}

export interface FrontScreensViewProps {
  state: FrontStoreState;
  /** What changed since the owner allowed the project, when that consent expired. */
  consentChanged?: FrontConsentChange | null;
  /** Resolves an image URL strictly by shot.name / before.name (sync fast-path for demo/preview). */
  getShotImage?: (shotName: string) => string;
  /** Async shot loader backed by `api.frontShot` (thumb on wall, full in details). */
  loadShotImage?: FrontShotLoadFn;
  /** Cache scope key so a new run with the same shot name never reuses an old cached image. */
  shotCacheScope?: string;
  /** Called when a tile leaves the virtualized window so object URLs can be released. */
  onReleaseShotImage?: (shotName: string) => void;
  actions?: FrontActions;
  aiLimit?: FrontAiLimitInfo;
  /** Optional problem id to open directly in detail view (e.g. deep link or preview). */
  initialProblemId?: string | null;
  /** Optional language override (e.g. for preview or tests). */
  lang?: FrontLang;
  /** Optional translator override (e.g. for preview or tests). */
  tr?: (text: string) => string;
}

function errorSentence(err: unknown, tr: (s: string) => string): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  const cleaned = raw.trim();
  if (!cleaned) return tr("Nie udało się wykonać polecenia. Spróbuj ponownie.");
  return cleaned;
}

function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));
}

function problemStatusBadge(
  p: FrontProblem,
  tr: (s: string) => string,
  lang: FrontLang,
): { cls: string; text: string } {
  if (p.status === "fixed") return { cls: "is-emerald", text: tr("Naprawione") };
  if (p.status === "fixing") return { cls: "is-amber", text: tr("Naprawia…") };
  if (p.status === "checking") return { cls: "is-accent", text: tr("Sprawdza ponownie…") };
  if (p.status === "kept") return { cls: "", text: tr("To celowe") };
  if (p.status === "back") return { cls: "is-rose", text: tr("Wróciło") };
  return {
    cls: p.severity === "high" ? "is-rose" : p.severity === "medium" ? "is-amber" : "",
    text: countViews(p.places.length, lang),
  };
}

/**
 * Project "Ekrany" (Screens) view.
 * Built strictly from FrontStoreState (hydrated from FrontSnapshot + FrontEvent stream)
 * and external action callbacks.
 */
export function FrontScreensView({
  state,
  consentChanged = null,
  getShotImage,
  loadShotImage,
  shotCacheScope,
  onReleaseShotImage,
  actions = {},
  aiLimit,
  initialProblemId = null,
  lang: langProp,
  tr: trProp,
}: FrontScreensViewProps) {
  const defaultTr = useTr();
  const prefs = usePrefs();
  const lang: FrontLang = langProp ?? prefs.lang;
  const tr = trProp ?? defaultTr;

  const [filters, setFilters] = useState<FrontFilters>(DEFAULT_FRONT_FILTERS);
  const [selectedProblemId, setSelectedProblemId] = useState<string | null>(initialProblemId);
  const [selectedViewId, setSelectedViewId] = useState<string | null>(null);
  const [inspectingViewId, setInspectingViewId] = useState<string | null>(null);
  const [returnFocusViewId, setReturnFocusViewId] = useState<string | null>(null);
  const [showRunOnly, setShowRunOnly] = useState(true);
  const [busyActions, setBusyActions] = useState<Record<string, boolean>>({});
  const [actionErrors, setActionErrors] = useState<Record<string, string>>({});

  const runAction = useCallback(
    async (key: string, fn: (() => void | Promise<void>) | undefined) => {
      if (!fn) return;
      setBusyActions((prev) => ({ ...prev, [key]: true }));
      setActionErrors((prev) => {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
      try {
        await fn();
      } catch (err) {
        setActionErrors((prev) => ({ ...prev, [key]: errorSentence(err, tr) }));
      } finally {
        setBusyActions((prev) => {
          if (!prev[key]) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
    },
    [tr],
  );

  const handleReturnFocusHandled = useCallback(() => {
    setReturnFocusViewId(null);
  }, []);

  const run = state.run;
  const isChangedRun = run?.scope === "changed";
  const allViews = useMemo(() => selectAllViews(state), [state]);
  const runViews = useMemo(() => selectRunViews(state), [state]);
  const sortedProblems = useMemo(() => selectSortedProblems(state), [state]);
  const openProblems = useMemo(() => selectOpenProblems(state), [state]);
  const openByView = useMemo(() => selectOpenProblemsByView(state), [state]);
  const screenNames = useMemo(() => selectScreenNames(state), [state]);
  const themes = useMemo(() => selectThemes(state), [state]);
  const dataModes = useMemo(() => selectDataModes(state), [state]);
  const verdict = useMemo(() => selectCleanVerdict(state), [state]);

  const showDataMode = dataModes.length > 1;
  const effectiveRunOnly = Boolean(isChangedRun && showRunOnly && runViews.length > 0);
  const filteredViews = useMemo(
    () => selectFilteredViews(state, filters, effectiveRunOnly),
    [state, filters, effectiveRunOnly],
  );

  // Real counts from view statuses (never checked - broken)
  const displayedScopeViews = effectiveRunOnly ? runViews : allViews;
  const viewCounts = useMemo(() => selectViewCounts(displayedScopeViews), [displayedScopeViews]);
  const selectedProblem = selectedProblemId ? state.problems[selectedProblemId] ?? null : null;
  const inspectedView = !selectedProblem && inspectingViewId ? state.views[inspectingViewId] ?? null : null;

  // 1. First-time detection before project is allowed and before any run
  if (!state.project.allowed && !run) {
    return (
      <div className="fr-root">
        <FrontDetect
          project={state.project}
          onAllowAndStart={() => void runAction("allow", actions.onAllowAndStart)}
          busy={Boolean(busyActions.allow)}
          error={actionErrors.allow ?? null}
          tr={tr}
          lang={lang}
        />
      </div>
    );
  }

  const hasPreviousResults = state.viewOrder.length > 0 || state.problemOrder.length > 0;

  // 2. Consent missing or expired after an earlier run: Desk would refuse every start, so ask first
  const needsConsent =
    !state.project.allowed && (run?.phase === "failed" || run?.phase === "done" || run?.phase === "stopped");
  if (needsConsent && !hasPreviousResults) {
    return (
      <div className="fr-root">
        <FrontConsentCard
          start={state.project.start}
          change={consentChanged}
          hasPreviousResults={false}
          onAllowAndStart={actions.onAllowAndStart ? () => void runAction("allow", actions.onAllowAndStart) : undefined}
          busy={Boolean(busyActions.allow)}
          error={actionErrors.allow ?? null}
          tr={tr}
        />
      </div>
    );
  }

  // 3. Failed run with NO prior results: show the failure card alone
  if (run?.phase === "failed" && !hasPreviousResults) {
    return (
      <div className="fr-root">
        <FrontFailedCard
          run={run}
          hasPreviousResults={false}
          onAskAgentStart={actions.onAskAgentStart ? () => void runAction("askAgent", actions.onAskAgentStart) : undefined}
          onStartCheck={actions.onStartCheck ? () => void runAction("start", actions.onStartCheck) : undefined}
          busyAskAgent={Boolean(busyActions.askAgent)}
          busyStart={Boolean(busyActions.start)}
          error={actionErrors.askAgent ?? actionErrors.start ?? null}
          tr={tr}
          lang={lang}
        />
      </div>
    );
  }

  const isMapping = run?.phase === "mapping" || run?.phase === "starting";
  const isRunning = run?.phase === "mapping" || run?.phase === "starting" || run?.phase === "checking";
  const aiExhausted = Boolean(aiLimit?.exhausted);

  const totalViewsDisplayed = displayedScopeViews.length;
  const totalProjectViews = state.viewOrder.length;
  const runViewCount = run?.views ?? runViews.length;

  // Screen-reader status summary in natural words
  const srStatus = !run
    ? ""
    : needsConsent
      ? tr("Potwierdź zgodę ponownie")
    : run.phase === "failed"
      ? tr("Front projektu się nie uruchamia")
      : isMapping
        ? `${tr("Mapowanie projektu")}: ${run.states} ${foundStatesLabel(run.states, lang)}.`
        : verdict.kind === "changed-clean-with-open"
          ? changedCleanWithOpenSentence(verdict.openCount, lang)
          : verdict.kind === "repaired"
            ? fill(tr("Naprawione: {n}"), { n: verdict.fixedCount })
            : run.phase === "done"
              ? `${countViews(run.checked, lang)}, ${countProblems(openProblems.length, lang)}.`
              : run.phase === "stopped"
                ? fill(tr("Zatrzymano przy {checked} z {total}."), {
                    checked: run.checked,
                    total: countViews(run.views, lang),
                  })
                : `${run.checked} / ${run.views} ${checkedViewsLabel(run.checked, lang)}.`;

  const omitted = run?.scope === "map" && run.phase === "done" && allViews.length ? [
    ...state.project.sizes.filter((x) => !allViews.some((v) => v.size === x)).map((x) => frontSizeLabel(x, lang)),
    ...state.project.themes.filter((x) => !allViews.some((v) => v.theme === x)).map((x) => frontThemeLabel(x, lang)),
    ...state.project.languages.filter((x) => !allViews.some((v) => v.language === x)).map((x) => frontLanguageLabel(x, lang)),
    ...state.project.dataModes.filter((x) => !allViews.some((v) => v.data === x)).map((x) => frontDataModeLabel(x, lang)),
  ] : [];

  const hasFilters =
    filters.screen !== "all" ||
    filters.size !== "all" ||
    filters.theme !== "all" ||
    filters.language !== "all" ||
    filters.data !== "all" ||
    filters.onlyProblems;

  const handleSelectView = (view: FrontView) => {
    setSelectedViewId(view.id);
    // Sorted, so of several problems of this view the most important open one comes first.
    const hit = sortedProblems.find((p) => p.places.some((pl) => pl.view === view.id));
    if (hit) {
      setInspectingViewId(null);
      setSelectedProblemId(hit.id);
    } else {
      setSelectedProblemId(null);
      setInspectingViewId(view.id);
    }
  };

  const handleBackToWall = () => {
    const returnTo = selectedViewId ?? inspectedView?.id ?? selectedProblem?.places[0]?.view ?? null;
    setSelectedProblemId(null);
    setInspectingViewId(null);
    if (returnTo) setReturnFocusViewId(returnTo);
  };

  const effectiveShotCacheScope =
    shotCacheScope ??
    `${state.project.root}\0${state.project.dir}\0${run?.id ?? ""}\0${run?.startedAt ?? 0}`;

  const heroActionError = actionErrors.fixAll ?? actionErrors.stop ?? actionErrors.start ?? null;

  return (
    <div className="fr-root">
      <div className="fr-sr" role="status" aria-live="polite">
        {srStatus}
      </div>

      {/* Failed run when previous results exist: banner at top, wall & problems stay visible below */}
      {needsConsent && (
        <FrontConsentCard
          start={state.project.start}
          change={consentChanged}
          hasPreviousResults={true}
          onAllowAndStart={actions.onAllowAndStart ? () => void runAction("allow", actions.onAllowAndStart) : undefined}
          busy={Boolean(busyActions.allow)}
          error={actionErrors.allow ?? null}
          tr={tr}
        />
      )}
      {run?.phase === "failed" && hasPreviousResults && !needsConsent && (
        <FrontFailedCard
          run={run}
          hasPreviousResults={true}
          onAskAgentStart={actions.onAskAgentStart ? () => void runAction("askAgent", actions.onAskAgentStart) : undefined}
          onStartCheck={actions.onStartCheck ? () => void runAction("start", actions.onStartCheck) : undefined}
          busyAskAgent={Boolean(busyActions.askAgent)}
          busyStart={Boolean(busyActions.start)}
          error={actionErrors.askAgent ?? actionErrors.start ?? null}
          tr={tr}
          lang={lang}
        />
      )}

      {/* Top compact summary bar */}
      <header className="fr-hero">
        <div className="fr-metrics">
          {isMapping ? (
            <>
              <div className="fr-metric">
                <span className="fr-metric-val fr-nums">{run?.states ?? 0}</span>
                <span className="fr-metric-lbl">{foundStatesLabel(run?.states ?? 0, lang)}</span>
              </div>
              <div className="fr-metric">
                <span className="fr-metric-val fr-nums">{totalProjectViews}</span>
                <span className="fr-metric-lbl">{wallViewsLabel(totalProjectViews, lang)}</span>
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
                  {run?.checked ?? viewCounts.ok + viewCounts.problem}
                  {run && run.views > 0 && <small> / {run.views}</small>}
                </span>
                <span className="fr-metric-lbl">
                  {isChangedRun && run?.phase !== "failed" && totalProjectViews > runViewCount
                    ? checkedOutOfViewsLabel(run?.checked ?? 0, totalProjectViews, lang)
                    : checkedViewsLabel(run?.checked ?? 0, lang)}
                </span>
              </div>
              <div className="fr-metric">
                <span className={`fr-metric-val fr-nums ${openProblems.length > 0 ? "is-rose" : "is-emerald"}`}>
                  {openProblems.length}
                </span>
                <span className="fr-metric-lbl">{groupedProblemsLabel(openProblems.length, lang)}</span>
              </div>
              <div className="fr-metric">
                <span className="fr-metric-val is-emerald fr-nums">{viewCounts.ok}</span>
                <span className="fr-metric-lbl">{okViewsLabel(viewCounts.ok, lang)}</span>
              </div>
              <div className="fr-metric">
                <span className="fr-metric-val fr-mono">{formatDuration(run?.ms ?? 0)}</span>
                <span className="fr-metric-lbl">{tr("czas przebiegu")}</span>
              </div>
            </>
          )}
        </div>

        <div className="fr-actions">
          {!isMapping && openProblems.length > 0 && actions.onFixAll && (
            <button
              type="button"
              className="fr-btn is-primary"
              disabled={aiExhausted || Boolean(busyActions.fixAll)}
              title={aiExhausted ? tr("Czeka na limit AI") : undefined}
              onClick={() => void runAction("fixAll", () => actions.onFixAll?.(openProblems.map((p) => p.id)))}
            >
              <Wrench size={14} aria-hidden="true" />
              {aiExhausted
                ? tr("Czeka na limit AI")
                : busyActions.fixAll
                  ? tr("Naprawia…")
                  : fill(tr("Napraw wszystkie ({n})"), { n: openProblems.length })}
            </button>
          )}
          {isRunning && actions.onStopCheck ? (
            <button
              type="button"
              className="fr-btn is-ghost"
              disabled={Boolean(busyActions.stop)}
              onClick={() => void runAction("stop", actions.onStopCheck)}
            >
              <Square size={12} aria-hidden="true" />
              {tr("Przerwij")}
            </button>
          ) : (
            actions.onStartCheck && (
              <button
                type="button"
                className="fr-btn is-ghost"
                disabled={Boolean(busyActions.start)}
                onClick={() => void runAction("start", actions.onStartCheck)}
              >
                {run ? <RotateCcw size={13} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
                {tr("Sprawdź ponownie")}
              </button>
            )
          )}
          {heroActionError && (
            <span className="fr-action-err" role="alert">
              {heroActionError}
            </span>
          )}
        </div>
      </header>

      {omitted.length > 0 && (
        <section className="fr-notice is-accent" role="status">
          <p className="fr-notice-body">
            {fill(tr("Mapowanie używa jednego widoku na stan. Pominięte warianty to {variants}. Wybierz „Sprawdź ponownie”, aby je uwzględnić."), { variants: omitted.join(", ") })}
          </p>
        </section>
      )}

      {/* Mapping explanation (shown only during first-time mapping) */}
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

      {/* Fast incremental run banner driven strictly by run.scope === "changed" and run.changedFiles */}
      {isChangedRun && run && run.phase !== "failed" && (
        <section className="fr-notice is-accent" role="status">
          <div className="fr-notice-head">
            <Zap size={15} aria-hidden="true" />
            <strong>{tr("Szybki przebieg po zmianie")}</strong>
            <span className="fr-badge is-accent fr-nums">
              {run.views} / {Math.max(totalProjectViews, run.views)}
            </span>
          </div>
          {run.changedFiles.length > 0 && (
            <p className="fr-notice-body">
              {fill(
                run.phase === "done"
                  ? tr("Sprawdzono {views} z {total} po zmianie w: {files}.")
                  : tr("Sprawdzam {views} z {total}, bo tylko na nie wpływa zmiana w: {files}."),
                {
                  views: countViews(run.views, lang),
                  total: Math.max(totalProjectViews, run.views),
                  files: run.changedFiles.join(", "),
                },
              )}
            </p>
          )}
          {totalProjectViews > runViews.length && runViews.length > 0 && (
            <div className="fr-actions">
              <button
                type="button"
                className="fr-pill"
                aria-pressed={showRunOnly}
                onClick={() => setShowRunOnly(true)}
              >
                {fill(tr("Pokaż tylko ten przebieg ({n})"), { n: runViews.length })}
              </button>
              <button
                type="button"
                className="fr-pill"
                aria-pressed={!showRunOnly}
                onClick={() => setShowRunOnly(false)}
              >
                {fill(tr("Pokaż całą mapę ({total})"), { total: totalProjectViews })}
              </button>
            </div>
          )}
        </section>
      )}

      {/* AI limit notice (checking still works!) */}
      {aiLimit?.exhausted && (
        <FrontAiLimitBanner
          aiLimit={aiLimit}
          onSwitchAccount={actions.onSwitchAccount ? () => void runAction("switchAccount", actions.onSwitchAccount) : undefined}
          busy={Boolean(busyActions.switchAccount)}
          error={actionErrors.switchAccount ?? null}
          tr={tr}
        />
      )}

      {/* Interrupted run banner */}
      {run?.phase === "stopped" && (
        <FrontStoppedBanner
          run={run}
          onStartCheck={actions.onStartCheck ? () => void runAction("start", actions.onStartCheck) : undefined}
          busy={Boolean(busyActions.start)}
          error={actionErrors.start ?? null}
          tr={tr}
          lang={lang}
        />
      )}

      {/* Honest top verdict banners */}
      {verdict.kind === "clean" && (
        <FrontCleanBanner checkedCount={run?.checked ?? viewCounts.ok} tr={tr} />
      )}
      {verdict.kind === "repaired" && (
        <FrontRepairedBanner fixedCount={verdict.fixedCount} tr={tr} />
      )}
      {verdict.kind === "changed-clean-with-open" && (
        <FrontChangedCleanWithOpenBanner openCount={verdict.openCount} lang={lang} />
      )}
      {verdict.kind === "incomplete-views" && (
        <FrontIncompleteViewsBanner
          failedCount={verdict.failedCount}
          waitingCount={verdict.waitingCount}
          tr={tr}
          lang={lang}
        />
      )}

      {/* Problem detail view OR clean View detail OR split Problems + Virtualized Wall */}
      {selectedProblem ? (
        <FrontProblemDetail
          problem={selectedProblem}
          viewId={selectedViewId}
          views={state.views}
          states={state.states}
          getShotImage={getShotImage}
          loadShotImage={loadShotImage}
          shotCacheScope={effectiveShotCacheScope}
          showDataMode={showDataMode}
          aiDisabled={aiExhausted}
          busyFix={Boolean(busyActions[`fix:${selectedProblem.id}`])}
          busyKeep={Boolean(busyActions[`keep:${selectedProblem.id}`] || busyActions[`undoKeep:${selectedProblem.id}`])}
          actionError={
            actionErrors[`fix:${selectedProblem.id}`] ??
            actionErrors[`keep:${selectedProblem.id}`] ??
            actionErrors[`undoKeep:${selectedProblem.id}`] ??
            null
          }
          onBack={handleBackToWall}
          onFix={(id) => void runAction(`fix:${id}`, () => actions.onFixProblem?.(id))}
          onKeep={(id) => void runAction(`keep:${id}`, () => actions.onKeepProblem?.(id))}
          onUndoKeep={(id) => void runAction(`undoKeep:${id}`, () => actions.onUndoKeep?.(id))}
          tr={tr}
          lang={lang}
        />
      ) : inspectedView ? (
        <FrontViewDetail
          view={inspectedView}
          state={state.states[inspectedView.state]}
          getShotImage={getShotImage}
          loadShotImage={loadShotImage}
          shotCacheScope={effectiveShotCacheScope}
          showDataMode={showDataMode}
          onBack={handleBackToWall}
          tr={tr}
          lang={lang}
        />
      ) : (
        <div className="fr-split">
          {/* Left: Grouped problems list */}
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
                  const badge = problemStatusBadge(prob, tr, lang);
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
                            <span className="fr-prob-title">{frontText(prob.title, lang)}</span>
                          </span>
                          <span className={`fr-badge ${badge.cls} fr-nums`}>{badge.text}</span>
                        </div>
                        <div className="fr-prob-meta">
                          <span className="fr-prob-why">{frontKindWhy(prob.kind, lang)}</span>
                          {prob.file && <code className="fr-mono fr-prob-file">{prob.file}</code>}
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Right: Accessible Filters + Virtualized Screen Wall */}
          <section className="fr-panel" aria-label={tr("Ściana widoków")}>
            <div className="fr-panel-head">
              <h2>
                {isMapping
                  ? fill(tr("Ściana rośnie na żywo ({views})"), { views: countViews(filteredViews.length, lang) })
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
                <label className="fr-filter-field">
                  <span className="fr-filter-lbl">{tr("Ekran")}</span>
                  <select
                    className="fr-select-bare"
                    aria-label={tr("Ekran")}
                    value={filters.screen}
                    onChange={(e) => setFilters((f) => ({ ...f, screen: e.target.value }))}
                  >
                    <option value="all">{tr("Wszystkie")}</option>
                    {screenNames.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="fr-filter-field">
                  <span className="fr-filter-lbl">{tr("Urządzenie")}</span>
                  <select
                    className="fr-select-bare"
                    aria-label={tr("Urządzenie")}
                    value={filters.size}
                    onChange={(e) => setFilters((f) => ({ ...f, size: e.target.value as FrontFilters["size"] }))}
                  >
                    <option value="all">{tr("Wszystkie")}</option>
                    {state.project.sizes.map((sz: FrontSize) => (
                      <option key={sz} value={sz}>
                        {frontSizeLabel(sz, lang)}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="fr-filter-field">
                  <span className="fr-filter-lbl">{tr("Motyw")}</span>
                  <select
                    className="fr-select-bare"
                    aria-label={tr("Motyw")}
                    value={filters.theme}
                    onChange={(e) => setFilters((f) => ({ ...f, theme: e.target.value }))}
                  >
                    <option value="all">{tr("Wszystkie")}</option>
                    {themes.map((th) => (
                      <option key={th} value={th}>
                        {frontThemeLabel(th, lang)}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="fr-filter-field">
                  <span className="fr-filter-lbl">{tr("Język")}</span>
                  <select
                    className="fr-select-bare"
                    aria-label={tr("Język")}
                    value={filters.language}
                    onChange={(e) => setFilters((f) => ({ ...f, language: e.target.value }))}
                  >
                    <option value="all">{tr("Wszystkie")}</option>
                    {state.project.languages.map((lg) => (
                      <option key={lg} value={lg}>
                        {frontLanguageLabel(lg, lang)}
                      </option>
                    ))}
                  </select>
                </label>

                {showDataMode && (
                  <label className="fr-filter-field">
                    <span className="fr-filter-lbl">{tr("Dane")}</span>
                    <select
                      className="fr-select-bare"
                      aria-label={tr("Dane")}
                      value={filters.data}
                      onChange={(e) =>
                        setFilters((f) => ({ ...f, data: e.target.value as FrontFilters["data"] }))
                      }
                    >
                      <option value="all">{tr("Wszystkie")}</option>
                      {dataModes.map((dm: FrontDataMode) => (
                        <option key={dm} value={dm}>
                          {frontDataModeLabel(dm, lang)}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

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
              openProblemsByView={openByView}
              selectedViewId={selectedViewId}
              returnFocusViewId={returnFocusViewId}
              onReturnFocusHandled={handleReturnFocusHandled}
              getShotImage={getShotImage}
              loadShotImage={loadShotImage}
              shotCacheScope={effectiveShotCacheScope}
              onReleaseShotImage={onReleaseShotImage}
              onSelectView={handleSelectView}
              tr={tr}
              lang={lang}
              showDataMode={showDataMode}
              isMapping={isMapping}
            />
          </section>
        </div>
      )}

      {/* Honest skipped list (login / server / time / unreachable) */}
      {run && run.skipped.length > 0 && (
        <FrontSkippedNotice
          skipped={run.skipped}
          onPrepareSampleData={
            actions.onPrepareSampleData ? () => void runAction("sampleData", actions.onPrepareSampleData) : undefined
          }
          busy={Boolean(busyActions.sampleData)}
          error={actionErrors.sampleData ?? null}
          tr={tr}
          lang={lang}
        />
      )}
    </div>
  );
}
