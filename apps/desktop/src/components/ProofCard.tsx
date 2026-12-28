import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Circle, Clock, HelpCircle, Play, Square, XCircle } from "lucide-react";
import type { ProofAbortReason, ProofCheckRun, ProofMode, ProofOverall, ProofScriptChange, ProofView } from "@desk2/protocol";
import {
  buildFrontProofModel,
  FrontProofBeforeAfter,
  FrontProofRowItem,
  type FrontProofModel,
} from "@/components/front/FrontProofParts";
import { useTr } from "@/dc/useTr";
import { api } from "@/lib/api";
import { prefersReducedMotion } from "@/lib/chatMotion";
import { useFrontProject } from "@/lib/frontSource";
import { form } from "@/lib/notices";
import { clock, fill, type Tr } from "@/routes/startText";
import { usePrefs } from "@/state/prefs";
import "./proof.css";

/**
 * The verdict of the commands and of the look together: passing tests are not "checked" while the look has a problem or
 * is still being looked at (M-27). A look that was not checked at all takes nothing away from the tests.
 */
export function overallWithFront(overall: ProofOverall, front: FrontProofModel | null | undefined): ProofOverall {
  if (overall !== "passed" && overall !== "passedWithWarning" && overall !== "noTests") return overall;
  return front?.section === "failed" ? "failed" : front?.section === "active" ? "running" : overall;
}

/** State mark for Start/Morning "Gotowe" rows. Only clean Desk-verified passing checks get "done". */
export function proofMark(overall: ProofOverall | undefined): "done" | "wait" | "bad" | "bez" | "work" {
  if (overall === "passed") return "done";
  if (overall === "passedWithWarning") return "wait";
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

/** A check could not be done here: its program or node_modules is missing. That is no mistake in the change. */
const toolMissing = (view: ProofView) => view.overall === "notRun" && !!view.run?.checks.some((c) => c.notRunReason === "toolMissing");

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
    case "passedWithWarning": {
      const n = view.run?.checks.filter((c) => c.status === "passed").length ?? 0;
      const passedText = n > 0 ? pluralChecks(n, tr) : tr("sprawdzone");
      base = `${passedText} · ${tr("uwaga: zmieniono sprawdzenie")}`;
      break;
    }
    case "failed": {
      const bad = view.run?.checks.filter((c) => c.status === "failed").length ?? 0;
      base = bad > 1 ? fill(tr("nie przeszło ({n})"), { n: bad }) : tr("nie przeszło");
      break;
    }
    case "noTests":
      base = tr("brak testów");
      break;
    case "running":
      base = tr("Desk sprawdza…");
      break;
    case "stale":
      base = tr("nieaktualny (kod się zmienił)");
      break;
    case "aborted":
      if (view.run?.abortReason === "newMessage") {
        const passed = view.run.checks.filter((c) => c.status === "passed").length;
        base = passed > 0
          ? `${tr("wstrzymane przez nową wiadomość")} · ${pluralChecks(passed, tr)}`
          : tr("wstrzymane przez nową wiadomość");
      } else {
        base = view.run?.checks.some((c) => c.timedOut)
          ? tr("przerwane: za długo")
          : tr("przerwane");
      }
      break;
    case "notRun":
    default:
      if (view.run?.checks.some((c) => c.notRunReason === "brakeBlocked")) {
        base = tr("zatrzymał hamulec bezpieczeństwa");
      } else if (toolMissing(view)) {
        base = tr("brak programu albo zależności");
      } else if (Object.keys(view.scriptChanges).length > 0) {
        base = tr("sprawdzenie zmienione — czeka na decyzję");
      } else if (view.run?.checks.some((c) => c.notRunReason === "noTests")) {
        base = tr("brak testów");
      } else if (view.needsConfirmation) {
        base = tr("wymaga potwierdzenia sprawdzeń");
      } else {
        base = tr("bez dowodu");
      }
      break;
  }
  const withPlace = view.placeLabel ? `${base} · ${view.placeLabel}` : base;
  const warns = view.testAudit?.warnings.length ?? 0;
  return warns > 0 ? `${withPlace} · ${tr("uwaga: zmienione testy")}` : withPlace;
}

export function useProof(cwd: string | null | undefined, baseRef?: string | null, session?: string | null) {
  const [view, setView] = useState<ProofView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const targetCwdRef = useRef<string | null>(cwd ?? null);
  targetCwdRef.current = view?.cwd || cwd || null;

  const refresh = useCallback(async () => {
    if (!cwd) {
      setView(null);
      return null;
    }
    try {
      const next = await api.proofView(cwd, baseRef, session);
      setView(next);
      return next;
    } catch {
      return null;
    }
  }, [cwd, baseRef, session]);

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
      const target = targetCwdRef.current || cwd;
      if (!target) return null;
      setBusy(true);
      setError(null);
      try {
        const next = await api.proofConfirm(target, checkIds);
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
      const target = targetCwdRef.current || cwd;
      if (!target) return null;
      setBusy(true);
      setError(null);
      try {
        const next = await api.proofRun(target, baseRef, force);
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
    const target = targetCwdRef.current || cwd;
    if (!target) return;
    setBusy(true);
    try {
      await api.proofCancel(target);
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

function checkSubtitle(c: ProofCheckRun, tr: Tr, abortReason?: ProofAbortReason): string {
  const parts: string[] = [];
  if (c.status === "passed") {
    if (c.coveredBy) {
      parts.push(fill(tr("zawarte w {name}"), { name: c.coveredBy }));
    } else {
      parts.push(tr("uruchomił Desk"));
    }
    if (c.scriptChange) parts.push(tr("zmieniono sprawdzenie"));
    if (c.finishedAtMs) parts.push(clock(c.finishedAtMs));
    if (c.durationMs > 0) parts.push(durationShort(c.durationMs));
  } else if (c.status === "failed") {
    parts.push(c.timedOut ? tr("przekroczono limit czasu") : c.exitCode !== null ? fill(tr("kod wyjścia {code}"), { code: c.exitCode }) : tr("błąd uruchomienia"));
    if (c.scriptChange) parts.push(tr("zmieniono sprawdzenie"));
    if (c.finishedAtMs) parts.push(clock(c.finishedAtMs));
  } else if (c.status === "aborted") {
    parts.push(
      c.timedOut
        ? tr("przerwane: za długo")
        : abortReason === "newMessage"
          ? tr("przerwane nową wiadomością")
          : tr("przerwane"),
    );
    if (c.finishedAtMs) parts.push(clock(c.finishedAtMs));
  } else if (c.status === "running") {
    parts.push(tr("trwa…"));
  } else if (c.status === "queued") {
    parts.push(c.waitingReason || tr("czeka w kolejce…"));
  } else if (c.notRunReason === "scriptChanged") {
    parts.push(tr("sprawdzenie zmienione — czeka na decyzję"));
  } else if (c.notRunReason === "brakeBlocked") {
    parts.push(tr("zatrzymał hamulec bezpieczeństwa"));
  } else if (c.notRunReason === "toolMissing") {
    parts.push(tr("nie dało się sprawdzić: brak programu albo zależności"));
    if (c.finishedAtMs) parts.push(clock(c.finishedAtMs));
  } else if (c.notRunReason === "noTests") {
    parts.push(tr("nie znaleziono plików testów"));
    if (c.finishedAtMs) parts.push(clock(c.finishedAtMs));
  } else {
    parts.push(tr("nie uruchomiono"));
  }
  return parts.join(", ");
}

function headerStatus(view: ProofView, front: FrontProofModel | null, tr: Tr): { stan: string; title: string; subtitle: string } {
  const code = view.codeState.label;
  const place = view.placeLabel;
  const overall = overallWithFront(view.overall, front);
  if (front && overall !== view.overall) {
    return {
      stan: overall === "failed" ? "blad" : "sprawdza",
      title: overall === "failed" ? tr("Sprawdzenie nie przeszło") : tr("Desk sprawdza wygląd"),
      subtitle: [proofSummaryText(view, tr), front.shortLine, code].join(" · "),
    };
  }
  switch (view.overall) {
    case "passed":
      return {
        stan: "ok",
        title: tr("Sprawdzone przez Desk"),
        subtitle: `${proofSummaryText(view, tr)} · ${code}`,
      };
    case "passedWithWarning":
      return {
        stan: "uwaga",
        title: tr("Sprawdzone z uwagą"),
        subtitle: `${proofSummaryText(view, tr)} · ${code}`,
      };
    case "failed":
      return {
        stan: "blad",
        title: tr("Sprawdzenie nie przeszło"),
        subtitle: `${proofSummaryText(view, tr)} · ${code}`,
      };
    case "noTests":
      return {
        stan: "brak",
        title: tr("Brak testów"),
        subtitle: `${proofSummaryText(view, tr)} · ${code}`,
      };
    case "running":
      return {
        stan: "sprawdza",
        title: tr("Desk sprawdza kod"),
        subtitle: place ? `${place} · ${code}` : code,
      };
    case "stale": {
      const staleText = fill(tr("Kod zmienił się od sprawdzenia ({old} → {now})."), {
        old: view.run?.codeState.label ?? "",
        now: code,
      });
      return {
        stan: "nieaktualny",
        title: tr("Wynik nieaktualny"),
        subtitle: place ? `${place} · ${staleText}` : staleText,
      };
    }
    case "aborted":
      if (view.run?.abortReason === "newMessage") {
        const passed = view.run.checks.filter((c) => c.status === "passed").length;
        return {
          stan: "przerwane",
          title: tr("Wstrzymane przez nową wiadomość"),
          subtitle: [passed > 0 ? pluralChecks(passed, tr) : null, place, code].filter(Boolean).join(" · "),
        };
      }
      return {
        stan: "przerwane",
        title: view.run?.checks.some((c) => c.timedOut)
          ? tr("Przerwane: za długo")
          : tr("Sprawdzenie przerwane"),
        subtitle: place ? `${place} · ${code}` : code,
      };
    case "notRun":
    default:
      return {
        stan: "brak",
        title: toolMissing(view) ? tr("Nie dało się sprawdzić") : tr("Bez dowodu"),
        subtitle: `${proofSummaryText(view, tr)} · ${code}`,
      };
  }
}

export interface ProofCardProps {
  cwd: string;
  baseRef?: string | null;
  /** Session or chat slug so Desk can follow work done in another worktree of the same repo. */
  session?: string | null;
  /** Render inside chat turns with its own surface card. */
  inChat?: boolean;
  /** Hide the top header when already shown in a collapsible "Gotowe" summary row. */
  showHeader?: boolean;
  /** The answer above edited no file that the conversation knows of: the card is there only when Desk saw a change. */
  answerOnly?: boolean;
  /** Optional summary text of what the agent said (never treated as proof). */
  summary?: string;
  /** When true, automatically triggers confirmed checks once for the current code fingerprint. */
  autoRun?: boolean;
  /** User setting from Opcje → Agenci ("auto" | "ask" | "manual"). */
  proofMode?: ProofMode;
  /** External preloaded view (mainly for unit tests). */
  initialView?: ProofView | null;
  /** Optional handler when clicking "Otwórz ścianę". Defaults to opening Sessions → Ekrany. */
  onOpenWall?: () => void;
}

/** Desk-verified proof card for "Gotowe" (Start/Morning and Chat). Agents cannot write or alter its verdict. */
export function ProofCard({
  cwd,
  baseRef,
  session,
  inChat = false,
  showHeader = true,
  answerOnly = false,
  summary,
  autoRun = false,
  proofMode = "auto",
  initialView,
  onOpenWall,
}: ProofCardProps) {
  const tr = useTr();
  const { lang } = usePrefs();
  const hook = useProof(initialView ? null : cwd, baseRef, session);
  const view = initialView ?? hook.view;
  const frontEntry = useFrontProject(view?.cwd || cwd || null);
  const [selected, setSelected] = useState<string[]>([]);
  const [pickedProposed, setPickedProposed] = useState<string[]>([]);
  const [editingChecks, setEditingChecks] = useState(false);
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

  const proposedKey = (view?.proposed ?? []).map((p) => p.id).join("\n");
  useEffect(() => {
    if (!view?.proposed?.length) {
      setPickedProposed([]);
      return;
    }
    setPickedProposed(view.proposed.filter((c) => c.source !== "AGENTS.md").map((c) => c.id));
  }, [view?.projectRoot, proposedKey]);

  useEffect(() => {
    if (!autoRun || proofMode === "manual" || !view || initialView) return;
    if (view.confirmed.length === 0) return;
    if (proofMode === "ask" && Object.keys(view.scriptChanges).length > 0) return;
    const fp = view.codeState.fingerprint;
    if (autoTriggeredFor.current === fp) return;
    if (view.overall === "notRun" || view.overall === "stale") {
      autoTriggeredFor.current = fp;
      void hook.run(false);
    }
  }, [autoRun, proofMode, view, initialView, hook.run]);

  if (!view) return null;

  const checks = view.run?.checks ?? [];
  const combinedScriptChanges = new Map<string, ProofScriptChange>();
  for (const [id, change] of Object.entries(view.scriptChanges)) {
    combinedScriptChanges.set(id, change);
  }
  for (const c of checks) {
    if (c.scriptChange && !combinedScriptChanges.has(c.id)) {
      combinedScriptChanges.set(c.id, c.scriptChange);
    }
  }
  const scriptChangeEntries = [...combinedScriptChanges.entries()];
  const hasScriptChanges = scriptChangeEntries.length > 0;
  const proposed = view.proposed ?? [];
  const pausedForScriptChange =
    hasScriptChanges &&
    view.overall === "notRun" &&
    (proofMode === "ask" || checks.some((c) => c.notRunReason === "scriptChanged") || !view.run);
  // One rule for every state of the card: it is a proof of what the answer above changed. An answer that changed
  // nothing has none, whatever was checked in this folder or in a subsession (M-40). Only a changed check that waits
  // for the owner stays.
  if (answerOnly && !view.turnChanged && !pausedForScriptChange) return null;
  const hasBrakeBlocked = checks.some((c) => c.notRunReason === "brakeBlocked");
  const frontModel = buildFrontProofModel(
    frontEntry.status === "ready" ? frontEntry.state : null,
    frontEntry.queue,
    frontEntry.autoFixed,
    tr,
    lang,
  );
  const head = headerStatus(view, frontModel, tr);
  const passedChecks = checks.filter((c) => c.status === "passed");
  const failedChecks = checks.filter((c) => c.status === "failed");
  const activeChecks = checks.filter((c) => c.status === "running" || c.status === "queued");
  const abortedChecks = checks.filter((c) => c.status === "aborted");
  const notRunChecks = checks.filter((c) => c.status === "notRun");
  const hasAnyList = checks.length > 0 || Boolean(frontModel);

  const toggle = (id: string) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const toggleProposed = (id: string) =>
    setPickedProposed((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const confirmAndRun = async () => {
    const ids = selected.length > 0 ? selected : view.confirmed.map((c) => c.id);
    if (!ids.length) return;
    const updated = await hook.confirm(ids);
    setEditingChecks(false);
    if (updated && proofMode !== "manual") await hook.run(true);
  };

  const saveEditedChecks = async () => {
    if (!selected.length) return;
    const updated = await hook.confirm(selected);
    setEditingChecks(false);
    if (updated && proofMode !== "manual") await hook.run(true);
  };

  const addProposed = async () => {
    if (!pickedProposed.length) return;
    const ids = [...new Set([...view.confirmed.map((c) => c.id), ...pickedProposed])];
    const updated = await hook.confirm(ids);
    if (updated && proofMode !== "manual") await hook.run(true);
  };

  const dismissProposed = async () => {
    const ids = view.confirmed.map((c) => c.id);
    if (!ids.length) return;
    await hook.confirm(ids);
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
            ) : head.stan === "uwaga" ? (
              <AlertTriangle size={20} />
            ) : head.stan === "blad" ? (
              <XCircle size={20} />
            ) : head.stan === "sprawdza" || (head.stan === "przerwane" && view.run?.abortReason === "newMessage") ? (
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

      {!showHeader && view.placeLabel && (
        <p className="dw-m">{fill(tr("Sprawdzono w: {place}"), { place: view.placeLabel })}</p>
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

      {view.overall === "aborted" && view.run?.abortReason === "newMessage" && (
        <div className="dw-brak">
          <p>{tr("Sprawdzanie przerwała nowa wiadomość. Desk sprawdzi ponownie po tej turze.")}</p>
          {passedChecks.length > 0 && (
            <p className="dw-m">
              {fill(tr("Przeszło już: {names}. Desk nie będzie ich powtarzać dla tego samego kodu."), {
                names: passedChecks.map((c) => c.name).join(", "),
              })}
            </p>
          )}
        </div>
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

      {(view.needsConfirmation || editingChecks) && view.discovered.length > 0 && (
        <div className="dw-brak">
          <p>
            {view.needsConfirmation
              ? tr("Potwierdź sprawdzenia projektu (raz na projekt).")
              : tr("Wybierz sprawdzenia projektu")}
          </p>
          <p className="dw-m">
            {tr("Desk uruchomi wybrane polecenia po każdej pracy ze zmianą plików, we wszystkich worktree tego projektu.")}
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
          {editingChecks && !view.needsConfirmation && (
            <div className="dw-dol">
              <button
                type="button"
                className="dw-b is-main"
                disabled={hook.busy || selected.length === 0}
                onClick={() => void saveEditedChecks()}
              >
                {tr("Zapisz sprawdzenia")}
              </button>
              <button
                type="button"
                className="dw-b is-text"
                disabled={hook.busy}
                onClick={() => {
                  setEditingChecks(false);
                  setSelected(view.confirmed.map((c) => c.id));
                }}
              >
                {tr("Anuluj")}
              </button>
            </div>
          )}
        </div>
      )}

      {!view.needsConfirmation && !editingChecks && proposed.length > 0 && (
        <aside className="dw-warn" role="note" aria-label={tr("Nowe sprawdzenie w projekcie")}>
          <p className="dw-warn-head">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>{tr("Nowe sprawdzenie w projekcie")}</span>
          </p>
          <p className="dw-m">
            {tr("Tego polecenia nie było przy potwierdzeniu projektu. Nie uruchamia się samo — możesz je dodać albo pominąć.")}
          </p>
          <div className="dw-pick-list">
            {proposed.map((c) => (
              <label key={c.id} className="dw-pick">
                <input
                  type="checkbox"
                  checked={pickedProposed.includes(c.id)}
                  onChange={() => toggleProposed(c.id)}
                />
                <span>
                  <b>{c.name}</b> <small>{c.command} ({c.source})</small>
                </span>
              </label>
            ))}
          </div>
          <div className="dw-dol">
            <button
              type="button"
              className="dw-b is-main"
              disabled={hook.busy || pickedProposed.length === 0}
              onClick={() => void addProposed()}
            >
              <Play size={12} aria-hidden="true" />
              {proofMode === "manual" ? tr("Dodaj do sprawdzeń") : tr("Dodaj i uruchom")}
            </button>
            <button
              type="button"
              className="dw-b is-text"
              disabled={hook.busy}
              onClick={() => void dismissProposed()}
            >
              {tr("Pomiń")}
            </button>
          </div>
        </aside>
      )}

      {hasScriptChanges && (
        <aside
          className="dw-warn"
          role="note"
          aria-label={tr("Ostrzeżenie o zmianie skryptu lub konfiguracji sprawdzenia")}
        >
          <p className="dw-warn-head">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>{tr("Sprawdzenie zmienione w tej pracy")}</span>
          </p>
          <p className="dw-m">
            {pausedForScriptChange
              ? tr("Tryb „Pytaj, gdy zmieni się sprawdzenie” wstrzymał automatyczny bieg. Obejrzyj podgląd zmian poniżej i uruchom sprawdzenie ręcznie.")
              : tr("Desk uruchomił sprawdzenie mimo zmiany i oznaczył wynik uwagą. Sprawdź podgląd poniżej, czy test nadal sprawdza to, co powinien.")}
          </p>
          {scriptChangeEntries.map(([id, change]) => {
            const check = view.confirmed.find((c) => c.id === id) ?? checks.find((c) => c.id === id);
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
        </aside>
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
                  <CheckRow key={c.id} c={c} tr={tr} stale={false} abortReason={view.run?.abortReason} />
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
        ) : pausedForScriptChange ? (
          <button
            type="button"
            className="dw-b is-main"
            disabled={hook.busy}
            onClick={() => void hook.run(true)}
          >
            <Play size={12} aria-hidden="true" />
            {tr("Uruchom mimo zmiany")}
          </button>
        ) : view.confirmed.length > 0 ? (
          <button
            type="button"
            className={`dw-b${view.overall === "passed" || view.overall === "passedWithWarning" || view.overall === "noTests" || hasBrakeBlocked ? "" : " is-main"}`}
            disabled={hook.busy}
            onClick={() => void hook.run(true)}
          >
            <Play size={12} aria-hidden="true" />
            {view.overall === "passed" ||
            view.overall === "passedWithWarning" ||
            view.overall === "failed" ||
            view.overall === "noTests" ||
            view.overall === "stale"
              ? tr("Sprawdź ponownie")
              : tr("Uruchom sprawdzenia")}
          </button>
        ) : null}
        {!view.needsConfirmation && !editingChecks && view.discovered.length > 0 && view.overall !== "running" && (
          <button
            type="button"
            className="dw-b is-text"
            disabled={hook.busy}
            onClick={() => setEditingChecks(true)}
          >
            {tr("Zmień sprawdzenia")}
          </button>
        )}
      </div>
    </article>
  );
}

function CheckRow({ c, tr, stale, abortReason }: { c: ProofCheckRun; tr: Tr; stale: boolean; abortReason?: ProofAbortReason }) {
  const hasWarn = Boolean(c.scriptChange) || c.notRunReason === "brakeBlocked";
  return (
    <li>
      <div className="dw-item-row">
        {c.status === "passed" && !stale ? (
          c.scriptChange ? (
            <AlertTriangle size={16} className="dw-icon-warn" aria-hidden="true" />
          ) : (
            <CheckCircle2 size={16} aria-hidden="true" />
          )
        ) : c.status === "failed" ? (
          <XCircle size={16} aria-hidden="true" />
        ) : c.status === "running" || c.status === "queued" ? (
          <Clock size={16} aria-hidden="true" />
        ) : hasWarn ? (
          <AlertTriangle size={16} className="dw-icon-warn" aria-hidden="true" />
        ) : (
          <Circle size={16} aria-hidden="true" />
        )}
        <span>
          {c.name}
          <small>
            {checkSubtitle(c, tr, abortReason)} · <code>{c.command}</code>
          </small>
        </span>
      </div>
      {c.notRunReason === "brakeBlocked" && c.output.trim() ? (
        <p className="dw-brake-note">{c.output}</p>
      ) : (
        !c.coveredBy &&
        c.output.trim() && (
          <details className="dw-log-details" open={c.status === "failed" || c.timedOut}>
            <summary>{tr("Pokaż wynik")}</summary>
            <pre className="dw-cmd">{c.output}</pre>
          </details>
        )
      )}
    </li>
  );
}
