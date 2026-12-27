import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Circle, Clock, HelpCircle, Play, Square, XCircle } from "lucide-react";
import type { ProofCheckRun, ProofOverall, ProofView } from "@desk2/protocol";
import {
  buildFrontProofModel,
  FrontProofBeforeAfter,
  FrontProofRowItem,
} from "@/components/front/FrontProofParts";
import { useTr } from "@/dc/useTr";
import { api } from "@/lib/api";
import { prefersReducedMotion } from "@/lib/chatMotion";
import { useFrontProject } from "@/lib/frontSource";
import { form } from "@/lib/notices";
import { clock, fill, type Tr } from "@/routes/startText";
import { usePrefs } from "@/state/prefs";
import "./proof.css";

/** State mark for Start/Morning "Gotowe" rows. Only Desk-verified passing checks get "done". */
export function proofMark(overall: ProofOverall | undefined): "done" | "bad" | "bez" | "work" {
  if (overall === "passed") return "done";
  if (overall === "failed") return "bad";
  if (overall === "running") return "work";
  return "bez";
}

function pluralChecks(n: number, tr: Tr): string {
  const forms: [string, string, string] = [
    tr("{n} sprawdzenie przeszło"),
    tr("{n} sprawdzenia przeszły"),
    tr("{n} sprawdzeń przeszło"),
  ];
  return fill(forms[form(n)], { n });
}

/** Short status line for the summary row of "Gotowe". */
export function proofSummaryText(view: ProofView | null | undefined, tr: Tr): string {
  if (!view) return tr("bez dowodu");
  let base: string;
  switch (view.overall) {
    case "passed": {
      const n = view.run?.checks.filter((c) => c.status === "passed").length ?? 0;
      base = n > 0 ? pluralChecks(n, tr) : tr("bez dowodu");
      break;
    }
    case "failed": {
      const bad = view.run?.checks.filter((c) => c.status === "failed").length ?? 0;
      base = bad > 1 ? fill(tr("nie przeszło ({n})"), { n: bad }) : tr("nie przeszło");
      break;
    }
    case "running":
      base = tr("Desk sprawdza…");
      break;
    case "stale":
      base = tr("nieaktualny (kod się zmienił)");
      break;
    case "aborted":
      base = view.run?.checks.some((c) => c.timedOut)
        ? tr("przerwane: za długo")
        : tr("przerwane");
      break;
    case "notRun":
    default:
      if (Object.keys(view.scriptChanges).length > 0) base = tr("skrypt zmieniony — wymaga potwierdzenia");
      else if (view.needsConfirmation) base = tr("wymaga potwierdzenia sprawdzeń");
      else base = tr("bez dowodu");
      break;
  }
  const warns = view.testAudit?.warnings.length ?? 0;
  return warns > 0 ? `${base} · ${tr("uwaga: zmienione testy")}` : base;
}

export function useProof(cwd: string | null | undefined, baseRef?: string | null) {
  const [view, setView] = useState<ProofView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!cwd) {
      setView(null);
      return null;
    }
    try {
      const next = await api.proofView(cwd, baseRef);
      setView(next);
      return next;
    } catch {
      return null;
    }
  }, [cwd, baseRef]);

  useEffect(() => {
    let alive = true;
    if (!cwd) {
      setView(null);
      return;
    }
    void refresh();
    let off: (() => void) | null = null;
    void api
      .onProofChanged(() => {
        if (alive) void refresh();
      })
      .then((fn) => {
        if (alive) off = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      alive = false;
      off?.();
    };
  }, [cwd, refresh]);

  const confirm = useCallback(
    async (checkIds: string[]) => {
      if (!cwd) return null;
      setBusy(true);
      setError(null);
      try {
        const next = await api.proofConfirm(cwd, checkIds);
        if (next) setView(next);
        return next;
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [cwd],
  );

  const run = useCallback(
    async (force = false) => {
      if (!cwd) return null;
      setBusy(true);
      setError(null);
      try {
        const next = await api.proofRun(cwd, baseRef, force);
        if (next) setView(next);
        return next;
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [cwd, baseRef],
  );

  const cancel = useCallback(async () => {
    if (!cwd) return;
    setBusy(true);
    try {
      await api.proofCancel(cwd);
      await refresh();
    } finally {
      setBusy(false);
    }
  }, [cwd, refresh]);

  return { view, busy, error, refresh, confirm, run, cancel };
}

function durationShort(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min ${s % 60} s`;
}

function checkSubtitle(c: ProofCheckRun, tr: Tr): string {
  const parts: string[] = [];
  if (c.status === "passed") {
    parts.push(tr("uruchomił Desk"));
    if (c.finishedAtMs) parts.push(clock(c.finishedAtMs));
    if (c.durationMs > 0) parts.push(durationShort(c.durationMs));
  } else if (c.status === "failed") {
    parts.push(c.timedOut ? tr("przekroczono limit czasu") : c.exitCode !== null ? fill(tr("kod wyjścia {code}"), { code: c.exitCode }) : tr("błąd uruchomienia"));
    if (c.finishedAtMs) parts.push(clock(c.finishedAtMs));
  } else if (c.status === "aborted") {
    parts.push(c.timedOut ? tr("przerwane: za długo") : tr("przerwane"));
    if (c.finishedAtMs) parts.push(clock(c.finishedAtMs));
  } else if (c.status === "running") {
    parts.push(tr("trwa…"));
  } else if (c.status === "queued") {
    parts.push(c.waitingReason || tr("czeka w kolejce…"));
  } else if (c.notRunReason === "scriptChanged") {
    parts.push(tr("skrypt zmieniony — wymaga potwierdzenia"));
  } else if (c.notRunReason === "brakeBlocked") {
    parts.push(tr("zatrzymał hamulec bezpieczeństwa"));
  } else {
    parts.push(tr("nie uruchomiono"));
  }
  return parts.join(", ");
}

function headerStatus(view: ProofView, tr: Tr): { stan: string; title: string; subtitle: string } {
  const code = view.codeState.label;
  switch (view.overall) {
    case "passed":
      return {
        stan: "ok",
        title: tr("Sprawdzone przez Desk"),
        subtitle: `${proofSummaryText(view, tr)} · ${code}`,
      };
    case "failed":
      return {
        stan: "blad",
        title: tr("Sprawdzenie nie przeszło"),
        subtitle: `${proofSummaryText(view, tr)} · ${code}`,
      };
    case "running":
      return {
        stan: "sprawdza",
        title: tr("Desk sprawdza kod"),
        subtitle: code,
      };
    case "stale":
      return {
        stan: "nieaktualny",
        title: tr("Wynik nieaktualny"),
        subtitle: fill(tr("Kod zmienił się od sprawdzenia ({old} → {now})."), {
          old: view.run?.codeState.label ?? "",
          now: code,
        }),
      };
    case "aborted":
      return {
        stan: "przerwane",
        title: view.run?.checks.some((c) => c.timedOut)
          ? tr("Przerwane: za długo")
          : tr("Sprawdzenie przerwane"),
        subtitle: code,
      };
    case "notRun":
    default:
      return {
        stan: "brak",
        title: tr("Bez dowodu"),
        subtitle: `${proofSummaryText(view, tr)} · ${code}`,
      };
  }
}

export interface ProofCardProps {
  cwd: string;
  baseRef?: string | null;
  /** Render inside chat turns with its own surface card. */
  inChat?: boolean;
  /** Hide the top header when already shown in a collapsible "Gotowe" summary row. */
  showHeader?: boolean;
  /** Optional summary text of what the agent said (never treated as proof). */
  summary?: string;
  /** When true, automatically triggers confirmed checks once for the current code fingerprint. */
  autoRun?: boolean;
  /** External preloaded view (mainly for unit tests). */
  initialView?: ProofView | null;
  /** Optional handler when clicking "Otwórz ścianę". Defaults to opening Sessions → Ekrany. */
  onOpenWall?: () => void;
}

/** Desk-verified proof card for "Gotowe" (Start/Morning and Chat). Agents cannot write or alter its verdict. */
export function ProofCard({
  cwd,
  baseRef,
  inChat = false,
  showHeader = true,
  summary,
  autoRun = false,
  initialView,
  onOpenWall,
}: ProofCardProps) {
  const tr = useTr();
  const { lang } = usePrefs();
  const hook = useProof(initialView ? null : cwd, baseRef);
  const frontEntry = useFrontProject(cwd || null);
  const view = initialView ?? hook.view;
  const [selected, setSelected] = useState<string[]>([]);
  const autoTriggeredFor = useRef<string | null>(null);
  /** Whether this card slides in: decided once, when its first proof comes. */
  const freshCardRef = useRef<boolean | null>(null);

  useEffect(() => {
    if (!view) return;
    if (view.confirmed.length > 0) {
      setSelected(view.confirmed.map((c) => c.id));
    } else if (view.discovered.length > 0) {
      setSelected(view.discovered.filter((c) => c.source !== "AGENTS.md").map((c) => c.id));
    }
  }, [view?.projectRoot, view?.confirmed.length, view?.discovered.length]);

  useEffect(() => {
    if (!autoRun || !view || initialView) return;
    if (view.confirmed.length === 0 || Object.keys(view.scriptChanges).length > 0) return;
    const fp = view.codeState.fingerprint;
    if (autoTriggeredFor.current === fp) return;
    if (view.overall === "notRun" || view.overall === "stale") {
      autoTriggeredFor.current = fp;
      void hook.run(false);
    }
  }, [autoRun, view, initialView, hook.run]);

  if (!view) return null;

  const head = headerStatus(view, tr);
  const scriptChangeEntries = Object.entries(view.scriptChanges);
  const hasScriptChanges = scriptChangeEntries.length > 0;
  const checks = view.run?.checks ?? [];
  const frontModel = buildFrontProofModel(
    frontEntry.status === "ready" ? frontEntry.state : null,
    frontEntry.queue,
    frontEntry.autoFixed,
    tr,
    lang,
  );
  const passedChecks = checks.filter((c) => c.status === "passed");
  const failedChecks = checks.filter((c) => c.status === "failed");
  const activeChecks = checks.filter((c) => c.status === "running" || c.status === "queued");
  const abortedChecks = checks.filter((c) => c.status === "aborted");
  const notRunChecks = checks.filter((c) => c.status === "notRun");
  const hasAnyList = checks.length > 0 || Boolean(frontModel);

  const toggle = (id: string) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const confirmAndRun = async () => {
    const ids = selected.length > 0 ? selected : view.confirmed.map((c) => c.id);
    if (!ids.length) return;
    const updated = await hook.confirm(ids);
    if (updated) await hook.run(true);
  };

  const reconfirmChanged = async () => {
    const ids = view.confirmed.map((c) => c.id);
    const updated = await hook.confirm(ids);
    if (updated) await hook.run(true);
  };

  const finishedAt = view.run?.finishedAtMs ?? view.run?.startedAtMs;
  if (freshCardRef.current === null) {
    const recent = typeof finishedAt === "number" && Date.now() - finishedAt < 4000;
    freshCardRef.current = Boolean(inChat && !prefersReducedMotion() && (view.overall === "running" || recent));
  }

  return (
    <article
      className={`dw${inChat ? " dw-in-chat" : ""}${freshCardRef.current ? " dw-enter" : ""}`}
      data-stan={head.stan}
      aria-label={head.title}
    >
      {showHeader && (
        <header className="dw-h">
          <span className="dw-z" data-stan={head.stan} aria-hidden="true">
            {head.stan === "ok" ? (
              <CheckCircle2 size={20} />
            ) : head.stan === "blad" ? (
              <XCircle size={20} />
            ) : head.stan === "sprawdza" ? (
              <Clock size={20} />
            ) : (
              <HelpCircle size={20} />
            )}
          </span>
          <div>
            <h3>{head.title}</h3>
            <p className="dw-m">{head.subtitle}</p>
          </div>
          {finishedAt && <time>{clock(finishedAt)}</time>}
        </header>
      )}

      {summary && <p className="dw-co">{summary}</p>}

      {view.testAudit && view.testAudit.warnings.length > 0 && (
        <aside className="dw-warn" role="note" aria-label={tr("Ostrzeżenie o zmianach w istniejących testach")}>
          <p className="dw-warn-head">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>
              {fill(tr("Zmieniono istniejące testy ({n})"), { n: view.testAudit.warnings.length })}
            </span>
          </p>
          <p className="dw-m">
            {tr("Informacja z różnicy git — to nie jest blokada, bo zmiana testu bywa słuszna.")}
          </p>
          <ul>
            {view.testAudit.warnings.map((w) => {
              const kindLabel =
                w.kind === "deleted"
                  ? tr("usunięto")
                  : w.kind === "disabled"
                    ? tr("wyłączono")
                    : w.kind === "removed"
                      ? tr("usunięto test")
                      : tr("zmieniono");
              return (
                <li key={`${w.path}:${w.kind}`}>
                  <code>{w.path}</code> — <b>{kindLabel}</b> ({w.detail})
                </li>
              );
            })}
          </ul>
        </aside>
      )}

      {view.overall === "stale" && (
        <div className="dw-brak">
          <p>{tr("Wynik dotyczy wcześniejszego stanu kodu.")}</p>
          <p className="dw-m">
            {fill(tr("Sprawdzono {old}, teraz w folderze jest {now}. Po zmianie kodu wynik nie jest zielony."), {
              old: view.run?.codeState.label ?? "",
              now: view.codeState.label,
            })}
          </p>
        </div>
      )}

      {view.needsConfirmation && view.discovered.length > 0 && (
        <div className="dw-brak">
          <p>{tr("Potwierdź sprawdzenia projektu (raz na projekt).")}</p>
          <p className="dw-m">
            {tr("Desk uruchomi tylko polecenia, które potwierdzisz. Nigdy nie uruchamia skryptu zmienionego bez Twojej zgody.")}
          </p>
          <div className="dw-pick-list">
            {view.discovered.map((c) => (
              <label key={c.id} className="dw-pick">
                <input
                  type="checkbox"
                  checked={selected.includes(c.id)}
                  onChange={() => toggle(c.id)}
                />
                <span>
                  <b>{c.name}</b> <small>{c.command} ({c.source})</small>
                </span>
              </label>
            ))}
          </div>
        </div>
      )}

      {hasScriptChanges && (
        <div className="dw-brak">
          <p>
            <AlertTriangle size={14} aria-hidden="true" />{" "}
            {tr("Skrypt albo konfiguracja sprawdzenia zmieniły się w tej pracy.")}
          </p>
          <p className="dw-m">
            {tr("Desk nie uruchomi zmienionego polecenia testowego, dopóki nie obejrzysz zmian i nie potwierdzisz go ponownie.")}
          </p>
          {scriptChangeEntries.map(([id, change]) => {
            const check = view.confirmed.find((c) => c.id === id);
            return (
              <div key={id}>
                <small>
                  <b>{check?.name ?? id}</b>: {change.files.join(", ")}
                </small>
                {check && <pre className="dw-cmd">$ {check.command}</pre>}
                {change.diff && <pre className="dw-cmd">{change.diff}</pre>}
              </div>
            );
          })}
        </div>
      )}

      {frontModel?.pair && (
        <FrontProofBeforeAfter
          cwd={cwd}
          dir={frontEntry.dir}
          runKey={`${frontEntry.state?.run?.id ?? ""}:${frontEntry.state?.run?.startedAt ?? 0}:${frontEntry.seq}`}
          pair={frontModel.pair}
          tr={tr}
        />
      )}

      {!view.needsConfirmation && !hasScriptChanges && view.overall === "notRun" && !hasAnyList && (
        <div className="dw-brak">
          <p>{tr("Brak uruchomionych sprawdzeń.")}</p>
          <p className="dw-m">
            {view.confirmed.length === 0
              ? tr("W tym projekcie nie znaleziono potwierdzonych sprawdzeń. Brak sprawdzeń nie oznacza sukcesu.")
              : tr("Agent skończył odpowiedź, ale Desk nie uruchomił jeszcze sprawdzeń dla tego stanu kodu.")}
          </p>
        </div>
      )}

      {hasAnyList && (
        <div className="dw-listy">
          {(passedChecks.length > 0 || frontModel?.section === "passed") && (
            <section>
              <h4>{view.stale ? tr("Wcześniej przeszło (nieaktualne)") : tr("Sprawdzone")}</h4>
              <ul className={view.stale ? "is-nie" : "is-tak"}>
                {frontModel?.section === "passed" && (
                  <FrontProofRowItem cwd={cwd} model={frontModel} stale={view.stale} onOpenWall={onOpenWall} tr={tr} />
                )}
                {passedChecks.map((c) => (
                  <CheckRow key={c.id} c={c} tr={tr} stale={view.stale} />
                ))}
              </ul>
            </section>
          )}
          {(failedChecks.length > 0 || frontModel?.section === "failed") && (
            <section>
              <h4>{tr("Nie przeszło")}</h4>
              <ul className="is-blad">
                {frontModel?.section === "failed" && (
                  <FrontProofRowItem cwd={cwd} model={frontModel} stale={view.stale} onOpenWall={onOpenWall} tr={tr} />
                )}
                {failedChecks.map((c) => (
                  <CheckRow key={c.id} c={c} tr={tr} stale={view.stale} />
                ))}
              </ul>
            </section>
          )}
          {(activeChecks.length > 0 || frontModel?.section === "active") && (
            <section>
              <h4>{tr("W toku")}</h4>
              <ul className="is-nie">
                {frontModel?.section === "active" && (
                  <FrontProofRowItem cwd={cwd} model={frontModel} stale={false} onOpenWall={onOpenWall} tr={tr} />
                )}
                {activeChecks.map((c) => (
                  <CheckRow key={c.id} c={c} tr={tr} stale={false} />
                ))}
              </ul>
            </section>
          )}
          {(abortedChecks.length > 0 || frontModel?.section === "aborted") && (
            <section>
              <h4>{tr("Przerwane")}</h4>
              <ul className="is-nie">
                {frontModel?.section === "aborted" && (
                  <FrontProofRowItem cwd={cwd} model={frontModel} stale={false} onOpenWall={onOpenWall} tr={tr} />
                )}
                {abortedChecks.map((c) => (
                  <CheckRow key={c.id} c={c} tr={tr} stale={false} />
                ))}
              </ul>
            </section>
          )}
          {(notRunChecks.length > 0 || frontModel?.section === "notRun") && (
            <section>
              <h4>{tr("Niesprawdzone")}</h4>
              <ul className="is-nie">
                {frontModel?.section === "notRun" && (
                  <FrontProofRowItem cwd={cwd} model={frontModel} stale={false} onOpenWall={onOpenWall} tr={tr} />
                )}
                {notRunChecks.map((c) => (
                  <CheckRow key={c.id} c={c} tr={tr} stale={false} />
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      {hook.error && <p className="dw-err" role="alert">{hook.error}</p>}

      <div className="dw-dol">
        {view.overall === "running" ? (
          <button type="button" className="dw-b" disabled={hook.busy} onClick={() => void hook.cancel()}>
            <Square size={12} aria-hidden="true" />
            {tr("Przerwij")}
          </button>
        ) : view.needsConfirmation && view.discovered.length > 0 ? (
          <button
            type="button"
            className="dw-b is-main"
            disabled={hook.busy || selected.length === 0}
            onClick={() => void confirmAndRun()}
          >
            <Play size={12} aria-hidden="true" />
            {tr("Potwierdź i uruchom")}
          </button>
        ) : hasScriptChanges ? (
          <button type="button" className="dw-b is-main" disabled={hook.busy} onClick={() => void reconfirmChanged()}>
            <Play size={12} aria-hidden="true" />
            {tr("Potwierdź zmienione i uruchom")}
          </button>
        ) : view.confirmed.length > 0 ? (
          <button
            type="button"
            className={`dw-b${view.overall === "passed" ? "" : " is-main"}`}
            disabled={hook.busy}
            onClick={() => void hook.run(view.overall === "passed" || view.overall === "failed")}
          >
            <Play size={12} aria-hidden="true" />
            {view.overall === "passed" || view.overall === "failed" || view.overall === "stale"
              ? tr("Sprawdź ponownie")
              : tr("Uruchom sprawdzenia")}
          </button>
        ) : null}
      </div>
    </article>
  );
}

function CheckRow({ c, tr, stale }: { c: ProofCheckRun; tr: Tr; stale: boolean }) {
  return (
    <li>
      <div className="dw-item-row">
        {c.status === "passed" && !stale ? (
          <CheckCircle2 size={16} aria-hidden="true" />
        ) : c.status === "failed" ? (
          <XCircle size={16} aria-hidden="true" />
        ) : c.status === "running" || c.status === "queued" ? (
          <Clock size={16} aria-hidden="true" />
        ) : (
          <Circle size={16} aria-hidden="true" />
        )}
        <span>
          {c.name}
          <small>
            {checkSubtitle(c, tr)} · <code>{c.command}</code>
          </small>
        </span>
      </div>
      {c.output.trim() && (
        <details className="dw-log-details" open={c.status === "failed" || c.timedOut}>
          <summary>{tr("Pokaż wynik")}</summary>
          <pre className="dw-cmd">{c.output}</pre>
        </details>
      )}
    </li>
  );
}
