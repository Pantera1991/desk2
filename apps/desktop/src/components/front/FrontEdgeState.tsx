import { AlertTriangle, CheckCircle2, Clock, Lock, Square, Wrench } from "lucide-react";
import type { FrontRun } from "@desk2/protocol";

export interface FrontAiLimitInfo {
  exhausted: boolean;
  resetsAt?: string;
  fallbackAccount?: string;
}

export interface FrontEdgeBannerProps {
  run: FrontRun | null;
  aiLimit?: FrontAiLimitInfo;
  startErrorLog?: string;
  onStartCheck?: () => void;
  onAskAgentStart?: () => void;
  onPrepareSampleData?: () => void;
  onSwitchAccount?: () => void;
  tr: (text: string) => string;
}

function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));
}

function skippedWhyLabel(why: FrontRun["skipped"][number]["why"], tr: (s: string) => string): string {
  if (why === "login") return tr("wymaga logowania");
  if (why === "server") return tr("wymaga serwera");
  if (why === "time") return tr("przekroczono czas");
  return tr("niedostępne");
}

/** Edge-state cards & notices: start failure, clean honest summary, skipped login/server, AI limit, stopped run. */
export function FrontFailedCard({
  run,
  startErrorLog,
  onAskAgentStart,
  onStartCheck,
  tr,
}: Pick<FrontEdgeBannerProps, "run" | "startErrorLog" | "onAskAgentStart" | "onStartCheck" | "tr">) {
  return (
    <section className="fr-edge-card" role="alert">
      <div className="fr-edge-head">
        <span className="fr-edge-ico is-rose" aria-hidden="true">
          <AlertTriangle size={20} />
        </span>
        <div className="fr-grow">
          <h2>{tr("Front projektu się nie uruchamia")}</h2>
          {run?.reason && <p>{run.reason}</p>}
        </div>
      </div>
      {startErrorLog && <pre className="fr-log">{startErrorLog}</pre>}
      <div className="fr-actions">
        {onAskAgentStart && (
          <button type="button" className="fr-btn is-primary is-lg" onClick={onAskAgentStart}>
            <Wrench size={14} aria-hidden="true" />
            {tr("Niech agent to naprawi")}
          </button>
        )}
        {onStartCheck && (
          <button type="button" className="fr-btn is-ghost is-lg" onClick={onStartCheck}>
            {tr("Spróbuj ponownie")}
          </button>
        )}
      </div>
    </section>
  );
}

export function FrontCleanBanner({
  run,
  tr,
}: {
  run: FrontRun;
  tr: (text: string) => string;
}) {
  return (
    <section className="fr-notice is-emerald" role="status">
      <div className="fr-notice-head">
        <CheckCircle2 size={18} aria-hidden="true" />
        <strong>{tr("Nic nie znaleziono")}</strong>
        <span className="fr-muted">{fill(tr("Wszystkie sprawdzone widoki ({n}) są w porządku."), { n: run.checked })}</span>
      </div>
      <p className="fr-notice-body">
        <strong>{tr("Czego Desk nie sprawdza")}: </strong>
        {tr("Desk nie ocenia gustu ani sensowności tekstów i nie testuje prawdziwych płatności ani logowania u zewnętrznych dostawców.")}
      </p>
    </section>
  );
}

export function FrontStoppedBanner({
  run,
  onStartCheck,
  tr,
}: {
  run: FrontRun;
  onStartCheck?: () => void;
  tr: (text: string) => string;
}) {
  const pct = run.views > 0 ? Math.min(100, Math.round((run.checked / run.views) * 100)) : 0;
  return (
    <section className="fr-notice is-amber" role="status">
      <div className="fr-notice-head">
        <Square size={16} aria-hidden="true" />
        <strong>{tr("Sprawdzanie przerwane")}</strong>
        <span className="fr-muted">
          {fill(tr("Zatrzymano przy {checked} z {views} widoków."), { checked: run.checked, views: run.views })}
        </span>
      </div>
      <p className="fr-notice-body">
        {run.reason ? `${run.reason} ` : ""}
        {tr("Wynik jest niepełny, dlatego Desk nie oznacza go jako „gotowe”.")}
      </p>
      <div className="fr-prog-track" aria-hidden="true">
        <i style={{ width: `${pct}%` }} />
      </div>
      {onStartCheck && (
        <div className="fr-actions">
          <button type="button" className="fr-btn is-primary" onClick={onStartCheck}>
            {tr("Dokończ od nowa")}
          </button>
        </div>
      )}
    </section>
  );
}

export function FrontAiLimitBanner({
  aiLimit,
  onSwitchAccount,
  tr,
}: {
  aiLimit: FrontAiLimitInfo;
  onSwitchAccount?: () => void;
  tr: (text: string) => string;
}) {
  if (!aiLimit.exhausted) return null;
  return (
    <section className="fr-notice is-amber" role="status">
      <div className="fr-notice-head">
        <Clock size={16} aria-hidden="true" />
        <strong>{tr("Limit AI wyczerpany — sprawdzanie działa dalej")}</strong>
        {aiLimit.resetsAt && (
          <span className="fr-badge">{fill(tr("Odnowi się: {time}"), { time: aiLimit.resetsAt })}</span>
        )}
      </div>
      <p className="fr-notice-body">
        {tr("Sprawdzanie ekranów nie używa AI, więc działa bez przerwy. Czeka tylko automatyczne naprawianie przez agenta.")}
      </p>
      {onSwitchAccount && (
        <div className="fr-actions">
          <button type="button" className="fr-btn is-ghost" onClick={onSwitchAccount}>
            {aiLimit.fallbackAccount ? `${tr("Przełącz konto")}: ${aiLimit.fallbackAccount}` : tr("Przełącz konto")}
          </button>
        </div>
      )}
    </section>
  );
}

export function FrontSkippedNotice({
  skipped,
  onPrepareSampleData,
  tr,
}: {
  skipped: FrontRun["skipped"];
  onPrepareSampleData?: () => void;
  tr: (text: string) => string;
}) {
  if (skipped.length === 0) return null;
  const hasLogin = skipped.some((s) => s.why === "login" || s.why === "server");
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
            <span className="fr-badge">{skippedWhyLabel(item.why, tr)}</span>
          </li>
        ))}
      </ul>
      {hasLogin && onPrepareSampleData && (
        <div className="fr-actions">
          <button type="button" className="fr-btn is-ghost" onClick={onPrepareSampleData}>
            {tr("Przygotuj dane pokazowe z agentem")}
          </button>
        </div>
      )}
    </section>
  );
}
