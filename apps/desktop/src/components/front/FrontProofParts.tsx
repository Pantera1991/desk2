import { useState } from "react";
import { CheckCircle2, Circle, Clock, ExternalLink, X, XCircle } from "lucide-react";
import type { FrontProblem, FrontShot, FrontStoreState, FrontView } from "@desk2/protocol";
import {
  selectAllViews,
  selectMostImportantChange,
  selectProblemAttribution,
  selectRunViews,
  selectViewCounts,
} from "@desk2/protocol";
import { useTr } from "@/dc/useTr";
import { getFrontDataSource, openProjectFront, useFrontProject, type FrontQueueInfo } from "@/lib/frontSource";
import { usePrefs } from "@/state/prefs";
import {
  countProblems,
  countViews,
  frontReasonText,
  frontText,
  frontWord,
  type FrontLang,
} from "./frontText";
import { useFrontShot } from "./frontShots";

export type FrontProofSection = "passed" | "failed" | "active" | "aborted" | "notRun";

export interface FrontProofModel {
  section: FrontProofSection;
  title: string;
  subtitle: string;
  shortLine: string;
  pair: { view: FrontView; before: FrontShot; after: FrontShot } | null;
  canOpenWall: boolean;
}

function durationText(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min ${s % 60} s`;
}

function countChangedViews(n: number, lang: FrontLang): string {
  return `${n} ${frontWord(lang, n, ["zmieniony", "zmienione", "zmienionych"], ["changed", "changed"])}`;
}

function preExistingNote(n: number, lang: FrontLang): string {
  if (n <= 0) return "";
  return lang === "en"
    ? `${countProblems(n, "en")} pre-existing in project (not from this change)`
    : `wcześniej w projekcie: ${countProblems(n, "pl")} (nie z tej zmiany)`;
}

/**
 * Pure honest derivation of the "Wygląd" row for ProofCard, Morning, and Evening.
 * Never returns section "passed" (green) when anything was skipped, failed to open, or is still waiting.
 * Pre-existing problems outside a changed-scope run are counted separately so they never look like the agent's fault.
 */
export function buildFrontProofModel(
  state: FrontStoreState | null,
  queue: FrontQueueInfo | null,
  autoFixed: readonly FrontProblem[],
  tr: (s: string) => string,
  lang: FrontLang,
): FrontProofModel | null {
  if (!state && !queue?.queued) return null;

  if (queue?.queued) {
    const why =
      (typeof queue.reason === "string" ? queue.reason : frontText(queue.reason, lang)) ||
      tr("czeka w kolejce…");
    return {
      section: "active",
      title: tr("Wygląd: czeka w kolejce"),
      subtitle: why,
      shortLine: `${tr("Wygląd: czeka w kolejce")} (${why})`,
      pair: null,
      canOpenWall: Boolean(state),
    };
  }

  if (!state) return null;
  const run = state.run;
  const changedView = selectMostImportantChange(state);
  const pair =
    changedView && changedView.before && changedView.shot
      ? { view: changedView, before: changedView.before, after: changedView.shot }
      : null;

  if (!run) {
    return {
      section: "notRun",
      title: tr("Wygląd: nie sprawdzono"),
      subtitle: state.project.allowed
        ? tr("Desk nie uruchomił jeszcze sprawdzania wyglądu.")
        : tr("Wymaga zgody na uruchomienie frontu projektu."),
      shortLine: tr("Wygląd: nie sprawdzono"),
      pair: null,
      canOpenWall: true,
    };
  }

  if (run.phase === "starting" || run.phase === "mapping" || run.phase === "checking") {
    const progress =
      run.views > 0
        ? `${run.checked} / ${run.views}`
        : `${run.states} ${frontWord(lang, run.states, ["stan", "stany", "stanów"], ["state", "states"])}`;
    return {
      section: "active",
      title: tr("Wygląd: trwa sprawdzanie…"),
      subtitle: `${progress} · ${durationText(run.ms)}`,
      shortLine: tr("Wygląd: trwa…"),
      pair,
      canOpenWall: true,
    };
  }

  if (run.phase === "stopped") {
    const why = run.reason ? frontReasonText(run.reason, lang) : tr("Sprawdzanie zostało zatrzymane.");
    return {
      section: "aborted",
      title: tr("Wygląd: przerwane"),
      subtitle: run.views > 0 ? `${why} (${run.checked} / ${run.views})` : why,
      shortLine: tr("Wygląd: przerwane"),
      pair,
      canOpenWall: true,
    };
  }

  if (run.phase === "failed") {
    const why = run.reason ? frontReasonText(run.reason, lang) : tr("Front projektu się nie uruchamia");
    const missing = run.reason === "packages" || run.reason === "command";
    const title = tr(missing ? "Wygląd: nie sprawdzono" : "Wygląd: nie wstało");
    return {
      section: missing ? "notRun" : "failed",
      title,
      subtitle: why,
      shortLine: `${title} (${why})`,
      pair,
      canOpenWall: true,
    };
  }

  // run.phase === "done"
  const { currentRun, preExisting } = selectProblemAttribution(state);
  const scopeViews = run.scope === "changed" ? selectRunViews(state) : selectAllViews(state);
  const counts = selectViewCounts(scopeViews);
  const totalChecked = run.checked || counts.ok + counts.problem;
  const changedCount = run.changed;
  const problemCount = currentRun.length;

  const baseTitle = `${tr("Wygląd")}: ${countViews(totalChecked, lang)} · ${countChangedViews(changedCount, lang)} · ${countProblems(problemCount, lang)}`;
  const hasUnchecked = counts.failed > 0 || counts.waiting > 0 || run.skipped.length > 0;

  const subParts: string[] = [];
  if (run.ms > 0) {
    subParts.push(
      lang === "en"
        ? `checked by Desk in ${durationText(run.ms)}`
        : `sprawdził Desk w ${durationText(run.ms)}`,
    );
  }
  if (autoFixed.length > 0) {
    subParts.push(
      lang === "en"
        ? `${autoFixed.length} fixed before “done”`
        : `${autoFixed.length} poprawione przed „gotowe”`,
    );
  }
  if (preExisting.length > 0) {
    subParts.push(preExistingNote(preExisting.length, lang));
  }

  if (problemCount > 0) {
    return {
      section: "failed",
      title: baseTitle,
      subtitle: subParts.join(" · "),
      shortLine: baseTitle,
      pair,
      canOpenWall: true,
    };
  }

  if (hasUnchecked) {
    const missingParts: string[] = [];
    if (run.skipped.length > 0) {
      missingParts.push(
        lang === "en" ? `${run.skipped.length} skipped` : `pominięte: ${run.skipped.length}`,
      );
    }
    if (counts.failed > 0) {
      missingParts.push(
        lang === "en" ? `${counts.failed} failed to open` : `nie otworzyło się: ${counts.failed}`,
      );
    }
    if (counts.waiting > 0) {
      missingParts.push(
        lang === "en" ? `${counts.waiting} not checked` : `niesprawdzone: ${counts.waiting}`,
      );
    }
    const subtitle = [tr("Nie wszystko sprawdzone"), ...missingParts, ...subParts].join(" · ");
    return {
      section: "notRun",
      title: baseTitle,
      subtitle,
      shortLine: `${tr("Wygląd: nie wszystko sprawdzone")} (${countViews(totalChecked, lang)})`,
      pair,
      canOpenWall: true,
    };
  }

  return {
    section: "passed",
    title: baseTitle,
    subtitle: subParts.join(" · "),
    shortLine: baseTitle,
    pair,
    canOpenWall: true,
  };
}

/** What the check of the look says about a project, for the places that show its proof. */
export function useFrontProof(projectPath: string | null): FrontProofModel | null {
  const tr = useTr();
  const { lang } = usePrefs();
  const entry = useFrontProject(projectPath);
  return buildFrontProofModel(entry.status === "ready" ? entry.state : null, entry.queue, entry.autoFixed, tr, lang);
}

export function FrontProofBeforeAfter({
  cwd,
  dir = "",
  runKey = "",
  pair,
  tr,
}: {
  cwd: string;
  dir?: string;
  runKey?: string;
  pair: { view: FrontView; before: FrontShot; after: FrontShot };
  tr: (s: string) => string;
}) {
  const [zoom, setZoom] = useState<{ label: string; shotName: string } | null>(null);
  const src = getFrontDataSource();
  const cacheScope = `${cwd}\0${dir}\0${runKey}`;
  const syncGetter = src.getShotUrl
    ? (name: string) => src.getShotUrl!(cwd, name, { thumb: true, dir }) ?? ""
    : undefined;
  const asyncLoader = src.loadShotUrl
    ? (name: string, opts: { thumb: boolean }) => src.loadShotUrl!(cwd, name, { thumb: opts.thumb, dir })
    : undefined;

  const beforeThumb = useFrontShot(pair.before.name, {
    thumb: true,
    cacheScope,
    getShotImage: syncGetter,
    loadShotImage: asyncLoader,
  });
  const afterThumb = useFrontShot(pair.after.name, {
    thumb: true,
    cacheScope,
    getShotImage: syncGetter,
    loadShotImage: asyncLoader,
  });
  const zoomFull = useFrontShot(zoom?.shotName, {
    thumb: false,
    cacheScope,
    getShotImage: src.getShotUrl ? (name: string) => src.getShotUrl!(cwd, name, { thumb: false, dir }) ?? "" : undefined,
    loadShotImage: asyncLoader,
  });

  return (
    <>
      <div className="dw-para">
        <figure>
          <button
            type="button"
            className="dw-shot-btn"
            aria-label={tr("Powiększ podgląd przed zmianą")}
            onClick={() => setZoom({ label: tr("Przed"), shotName: pair.before.name })}
          >
            {beforeThumb.status === "loading" ? (
              <span className="dw-shot-placeholder" role="status">{tr("Wczytuję zdjęcie…")}</span>
            ) : beforeThumb.status === "error" || !beforeThumb.src ? (
              <span className="dw-shot-placeholder is-error" role="alert">{tr("Nie udało się wczytać zdjęcia tego widoku.")}</span>
            ) : (
              <img src={beforeThumb.src} alt={tr("Przed")} data-shot-name={pair.before.name} />
            )}
          </button>
          <figcaption>{tr("Przed (kliknij, aby powiększyć)")}</figcaption>
        </figure>
        <figure>
          <button
            type="button"
            className="dw-shot-btn"
            aria-label={tr("Powiększ podgląd po zmianie")}
            onClick={() => setZoom({ label: tr("Po"), shotName: pair.after.name })}
          >
            {afterThumb.status === "loading" ? (
              <span className="dw-shot-placeholder" role="status">{tr("Wczytuję zdjęcie…")}</span>
            ) : afterThumb.status === "error" || !afterThumb.src ? (
              <span className="dw-shot-placeholder is-error" role="alert">{tr("Nie udało się wczytać zdjęcia tego widoku.")}</span>
            ) : (
              <img src={afterThumb.src} alt={tr("Po")} data-shot-name={pair.after.name} />
            )}
          </button>
          <figcaption>{tr("Po (kliknij, aby powiększyć)")}</figcaption>
        </figure>
      </div>

      {zoom && (
        <div
          className="dw-zoom-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={zoom.label}
          onClick={() => setZoom(null)}
        >
          <div className="dw-zoom-box" onClick={(e) => e.stopPropagation()}>
            <div className="dw-zoom-head">
              <strong>{zoom.label}</strong>
              <button
                type="button"
                className="dw-b is-text"
                aria-label={tr("Zamknij")}
                onClick={() => setZoom(null)}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
            {zoomFull.status === "loading" ? (
              <div className="dw-shot-placeholder" role="status">{tr("Wczytuję zdjęcie…")}</div>
            ) : zoomFull.status === "error" || !zoomFull.src ? (
              <div className="dw-shot-placeholder is-error" role="alert">{tr("Nie udało się wczytać zdjęcia tego widoku.")}</div>
            ) : (
              <img className="dw-zoom-img" src={zoomFull.src} alt={zoom.label} />
            )}
          </div>
        </div>
      )}
    </>
  );
}

export function FrontProofRowItem({
  cwd,
  model,
  stale,
  onOpenWall,
  tr,
}: {
  cwd: string;
  model: FrontProofModel;
  stale: boolean;
  onOpenWall?: () => void;
  tr: (s: string) => string;
}) {
  const icon =
    model.section === "passed" && !stale ? (
      <CheckCircle2 size={16} aria-hidden="true" />
    ) : model.section === "failed" ? (
      <XCircle size={16} aria-hidden="true" />
    ) : model.section === "active" ? (
      <Clock size={16} aria-hidden="true" />
    ) : (
      <Circle size={16} aria-hidden="true" />
    );

  return (
    <li>
      <div className="dw-item-row dw-front-row">
        {icon}
        <span className="dw-front-copy">
          <strong>{model.title}</strong>
          {model.subtitle && <small>{model.subtitle}</small>}
        </span>
        {model.canOpenWall && (
          <button
            type="button"
            className="dw-b is-text dw-open-wall"
            onClick={() => (onOpenWall ? onOpenWall() : openProjectFront(cwd))}
          >
            {tr("Otwórz ścianę")}
            <ExternalLink size={12} aria-hidden="true" />
          </button>
        )}
      </div>
    </li>
  );
}

/**
 * Collapsed row above the agent's reply when Desk caught and the agent fixed visual issues
 * before saying "gotowe". Renders nothing when no issues were auto-fixed.
 */
export function FrontAutoFixSummary({
  cwd,
  items: itemsProp,
}: {
  cwd: string;
  items?: FrontProblem[];
}) {
  const tr = useTr();
  const { lang } = usePrefs();
  const entry = useFrontProject(itemsProp ? null : cwd);
  const items = itemsProp ?? entry.autoFixed;

  if (!items || items.length === 0) return null;

  return (
    <details className="dw-autofix">
      <summary>
        <span className="dw-autofix-dot" aria-hidden="true" />
        <span>
          {tr("Desk sprawdził wygląd przed „gotowe” · poprawione: {n}").replace(
            "{n}",
            String(items.length),
          )}
        </span>
      </summary>
      <ul className="dw-autofix-list">
        {items.map((p) => (
          <li key={p.id}>
            <span>{frontText(p.title, lang)}</span>
            {p.file && <code>{p.file}</code>}
          </li>
        ))}
      </ul>
    </details>
  );
}
