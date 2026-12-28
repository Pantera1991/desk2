import { AlertTriangle, CheckCircle2, Clock, Info, Lock, Play, RotateCcw, ShieldAlert, Wrench } from "lucide-react";
import type { FrontRun, FrontSkipped } from "@desk2/protocol";
import type { FrontConsentChange } from "@/lib/api";
import {
  changedCleanWithOpenSentence,
  countViews,
  failedViewsSentence,
  frontReasonText,
  frontSkippedWhy,
  waitingViewsSentence,
  type FrontLang,
} from "./frontText";

export interface FrontAiLimitInfo {
  exhausted: boolean;
  resetsAt?: string;
  fallbackAccount?: string;
}

function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));
}

export function FrontFailedCard({
  run,
  hasPreviousResults,
  onAskAgentStart,
  onStartCheck,
  busyAskAgent = false,
  busyStart = false,
  error = null,
  tr,
  lang,
}: {
  run: FrontRun;
  hasPreviousResults: boolean;
  onAskAgentStart?: () => void;
  onStartCheck?: () => void;
  busyAskAgent?: boolean;
  busyStart?: boolean;
  error?: string | null;
  tr: (text: string) => string;
  lang: FrontLang;
}) {
  const reasonLine = run.reason
    ? frontReasonText(run.reason, lang)
    : tr("Front projektu się nie uruchamia");

  return (
    <section
      className={hasPreviousResults ? "fr-notice is-rose" : "fr-edge-card"}
      role="alert"
    >
      <div className="fr-edge-head">
        <span className="fr-edge-ico is-rose" aria-hidden="true">
          <AlertTriangle size={18} />
        </span>
        <div className="fr-grow">
          <h2>{tr("Front projektu się nie uruchamia")}</h2>
          <p>
            {reasonLine}
            {hasPreviousResults ? ` ${tr("Poprzednie wyniki są nadal widoczne poniżej.")}` : ""}
          </p>
        </div>
      </div>

      {run.log && (
        <details className="fr-log-details">
          <summary>{tr("Pokaż szczegóły z uruchomienia")}</summary>
          <pre className="fr-log">{run.log}</pre>
        </details>
      )}

      <div className="fr-actions">
        {onAskAgentStart && (
          <button type="button" className="fr-btn is-primary" disabled={busyAskAgent} onClick={onAskAgentStart}>
            <Wrench size={14} aria-hidden="true" />
            {tr("Niech agent to naprawi")}
          </button>
        )}
        {onStartCheck && (
          <button type="button" className="fr-btn is-ghost" disabled={busyStart} onClick={onStartCheck}>
            <RotateCcw size={13} aria-hidden="true" />
            {tr("Spróbuj ponownie")}
          </button>
        )}
        {error && (
          <span className="fr-action-err" role="alert">
            {error}
          </span>
        )}
      </div>
    </section>
  );
}

/** Asks for a new consent after an earlier run: Desk refuses to start the project until the owner gives it. */
export function FrontConsentCard({
  start,
  change,
  hasPreviousResults,
  onAllowAndStart,
  busy = false,
  error = null,
  tr,
}: {
  start: string;
  change?: FrontConsentChange | null;
  hasPreviousResults: boolean;
  onAllowAndStart?: () => void;
  busy?: boolean;
  error?: string | null;
  tr: (text: string) => string;
}) {
  const newStart = change?.currentStart ?? start;
  return (
    <section
      className={hasPreviousResults ? "fr-notice is-amber" : "fr-edge-card"}
      aria-label={tr("Potwierdź zgodę ponownie")}
    >
      <div className="fr-edge-head">
        <span className="fr-edge-ico is-amber" aria-hidden="true">
          <ShieldAlert size={18} />
        </span>
        <div className="fr-grow">
          <h2>{tr("Potwierdź zgodę ponownie")}</h2>
          <p>
            {change
              ? tr("Od ostatniej zgody zmieniło się to, co Desk uruchamia w tym projekcie. Przejrzyj zmiany, zanim pozwolisz.")
              : tr("Desk nie uruchamia projektu bez Twojej zgody.")}
          </p>
        </div>
      </div>

      <p className="fr-notice-body">
        <strong>{tr("Polecenie startowe")}:</strong>{" "}
        {change && change.previousStart !== newStart && (
          <>
            <code className="fr-mono">{change.previousStart}</code> →{" "}
          </>
        )}
        <code className="fr-mono">{newStart}</code>
      </p>
      {change && change.files.length > 0 && (
        <p className="fr-notice-body">
          <strong>{tr("Zmienione pliki")}:</strong> <span className="fr-mono">{change.files.join(", ")}</span>
        </p>
      )}
      {change?.diff && (
        <details className="fr-log-details">
          <summary>{tr("Pokaż zmiany")}</summary>
          <pre className="fr-log">{change.diff}</pre>
        </details>
      )}

      <div className="fr-actions">
        <button type="button" className="fr-btn is-primary" disabled={busy || !onAllowAndStart} onClick={onAllowAndStart}>
          <Play size={14} aria-hidden="true" />
          {busy ? tr("Uruchamianie…") : tr("Pozwól i uruchom")}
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

export function FrontCleanBanner({
  checkedCount,
  tr,
}: {
  checkedCount: number;
  tr: (text: string) => string;
}) {
  return (
    <section className="fr-notice is-emerald" role="status">
      <div className="fr-notice-head">
        <CheckCircle2 size={16} aria-hidden="true" />
        <strong>{tr("Nic nie znaleziono")}</strong>
        <span className="fr-muted">
          {fill(tr("Wszystkie sprawdzone widoki ({n}) są w porządku."), { n: checkedCount })}
        </span>
      </div>
      <p className="fr-notice-body">
        <strong>{tr("Czego Desk nie sprawdza")}:</strong>{" "}
        {tr(
          "Desk nie ocenia gustu ani sensowności tekstów i nie testuje prawdziwych płatności ani logowania u zewnętrznych dostawców.",
        )}
      </p>
    </section>
  );
}

export function FrontRepairedBanner({
  fixedCount,
  tr,
}: {
  fixedCount: number;
  tr: (text: string) => string;
}) {
  return (
    <section className="fr-notice is-emerald" role="status">
      <div className="fr-notice-head">
        <CheckCircle2 size={16} aria-hidden="true" />
        <strong>{fill(tr("Naprawione: {n}"), { n: fixedCount })}</strong>
      </div>
      <p className="fr-notice-body">
        {tr("Wszystkie zgłoszone problemy zostały naprawione i ponownie sprawdzone przez Desk.")}
      </p>
    </section>
  );
}

export function FrontChangedCleanWithOpenBanner({
  openCount,
  lang,
}: {
  openCount: number;
  lang: FrontLang;
}) {
  return (
    <section className="fr-notice is-amber" role="status">
      <div className="fr-notice-head">
        <Info size={16} aria-hidden="true" />
        <strong>{changedCleanWithOpenSentence(openCount, lang)}</strong>
      </div>
    </section>
  );
}

export function FrontIncompleteViewsBanner({
  failedCount,
  waitingCount,
  tr,
  lang,
}: {
  failedCount: number;
  waitingCount: number;
  tr: (text: string) => string;
  lang: FrontLang;
}) {
  const parts: string[] = [];
  if (failedCount > 0) parts.push(failedViewsSentence(failedCount, lang));
  if (waitingCount > 0) parts.push(waitingViewsSentence(waitingCount, lang));

  return (
    <section className="fr-notice is-amber" role="status">
      <div className="fr-notice-head">
        <AlertTriangle size={16} aria-hidden="true" />
        <strong>{tr("Wynik niepełny")}</strong>
      </div>
      <p className="fr-notice-body">{parts.join(" ")}</p>
    </section>
  );
}

export function FrontStoppedBanner({
  run,
  onStartCheck,
  busy = false,
  error = null,
  tr,
  lang,
}: {
  run: FrontRun;
  onStartCheck?: () => void;
  busy?: boolean;
  error?: string | null;
  tr: (text: string) => string;
  lang: FrontLang;
}) {
  return (
    <section className="fr-notice is-amber" role="status">
      <div className="fr-notice-head">
        <AlertTriangle size={16} aria-hidden="true" />
        <strong>{tr("Sprawdzanie przerwane")}</strong>
        <span className="fr-muted">
          {fill(tr("Zatrzymano przy {checked} z {total}."), {
            checked: run.checked,
            total: countViews(run.views, lang),
          })}
        </span>
      </div>
      <p className="fr-notice-body">
        {run.reason ? `${frontReasonText(run.reason, lang)} ` : ""}
        {tr("Wynik jest niepełny, dlatego Desk nie oznacza go jako „gotowe”.")}
      </p>
      {run.log && (
        <details className="fr-log-details">
          <summary>{tr("Pokaż szczegóły z uruchomienia")}</summary>
          <pre className="fr-log">{run.log}</pre>
        </details>
      )}
      {onStartCheck && (
        <div className="fr-actions">
          <button type="button" className="fr-btn is-ghost" disabled={busy} onClick={onStartCheck}>
            <RotateCcw size={13} aria-hidden="true" />
            {tr("Dokończ od nowa")}
          </button>
          {error && (
            <span className="fr-action-err" role="alert">
              {error}
            </span>
          )}
        </div>
      )}
    </section>
  );
}

export function FrontAiLimitBanner({
  aiLimit,
  onSwitchAccount,
  busy = false,
  error = null,
  tr,
}: {
  aiLimit: FrontAiLimitInfo;
  onSwitchAccount?: () => void;
  busy?: boolean;
  error?: string | null;
  tr: (text: string) => string;
}) {
  return (
    <section className="fr-notice is-amber" role="status">
      <div className="fr-notice-head">
        <Clock size={16} aria-hidden="true" />
        <strong>{tr("Limit AI wyczerpany — sprawdzanie działa dalej")}</strong>
        {aiLimit.resetsAt && (
          <span className="fr-badge">
            {fill(tr("Odnowi się: {time}"), { time: aiLimit.resetsAt })}
          </span>
        )}
      </div>
      <p className="fr-notice-body">
        {tr(
          "Sprawdzanie ekranów nie używa AI, więc działa bez przerwy. Czeka tylko automatyczne naprawianie przez agenta.",
        )}
      </p>
      {onSwitchAccount && (
        <div className="fr-actions">
          <button type="button" className="fr-btn is-ghost" disabled={busy} onClick={onSwitchAccount}>
            {aiLimit.fallbackAccount
              ? `${tr("Przełącz konto")}: ${aiLimit.fallbackAccount}`
              : tr("Przełącz konto")}
          </button>
          {error && (
            <span className="fr-action-err" role="alert">
              {error}
            </span>
          )}
        </div>
      )}
    </section>
  );
}

export function FrontSkippedNotice({
  skipped,
  onPrepareSampleData,
  busy = false,
  error = null,
  tr,
  lang,
}: {
  skipped: FrontSkipped[];
  onPrepareSampleData?: () => void;
  busy?: boolean;
  error?: string | null;
  tr: (text: string) => string;
  lang: FrontLang;
}) {
  if (skipped.length === 0) return null;

  return (
    <section className="fr-notice is-quiet" aria-label={tr("Pominięte części")}>
      <div className="fr-notice-head">
        <Lock size={15} aria-hidden="true" />
        <strong>{tr("Pominięte części")}</strong>
      </div>
      <ul className="fr-skip-list">
        {skipped.map((item, idx) => (
          <li key={`${item.what}-${idx}`}>
            <span>{item.what}</span>
            <span className="fr-badge">{frontSkippedWhy(item.why, lang)}</span>
          </li>
        ))}
      </ul>
      {onPrepareSampleData && (
        <div className="fr-actions">
          <button type="button" className="fr-btn is-ghost" disabled={busy} onClick={onPrepareSampleData}>
            {tr("Przygotuj dane pokazowe z agentem")}
          </button>
          {error && (
            <span className="fr-action-err" role="alert">
              {error}
            </span>
          )}
        </div>
      )}
    </section>
  );
}
