import { agentToShow, changeOf, clockAt, ownAnswer, spanText, swarmFill as fill, swarmOf, swarmRow, swarmTroubles, type AgentInfo, type FlowApproval, type FlowQuestion, type FlowRun, type SwarmAgent, type SwarmTone, type SwarmTrouble } from "@desk2/protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MessageSquare, Play, Square, SquareTerminal } from "lucide-react";
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useTr } from "@/dc/useTr";
import { api } from "@/lib/api";
import { agentName } from "@/lib/projectView";
import { swarmReady } from "@/lib/swarmReady";
import { useDesk } from "@/state/deskContext";
import { useCommand, useEditFlow, useNow, useOpenSession } from "./flowData";
import { SwarmBus, type SwarmTarget } from "./SwarmBus";
import { SwarmChange } from "./SwarmChange";
import { SwarmMark } from "./SwarmMark";
import { SwarmReplay, useReplay } from "./SwarmReplay";
import { dotOf, swarmFace, SwarmScene, SwarmStatus } from "./SwarmScene";
import { useSwarmWords } from "./swarmOpen";

const BADGE: Record<SwarmTone, string> = { work: "badge--accent", done: "badge--emerald", wait: "badge--amber", bad: "badge--rose", idle: "" };

/** What the picked agent does, what it was asked for, and the end of its terminal. */
function Panel({ run, agent: a, at, live, held, busy, onStop, onWrite, onOpen }: {
  run: FlowRun; agent: SwarmAgent; at: number | null; live: boolean; held: boolean; busy: boolean; onStop: (agent: SwarmAgent, stop: boolean) => void; onWrite: () => void; onOpen: (slug: string) => void;
}) {
  const tr = useTr();
  const can = swarmReady().stopOne;
  const later = can ? undefined : tr("Ta wersja Deska jeszcze tego nie umie.");
  const works = live && a.tone === "work";
  const seen = at == null && Boolean(a.role && a.slug);
  const { data: screen = "" } = useQuery({
    queryKey: ["flow-peek", run.id, a.role, a.slug],
    queryFn: () => api.flowPeek(run.id, a.role!),
    enabled: seen,
    refetchInterval: works ? 2_000 : 15_000,
    retry: false,
  });
  const account = a.limit != null && a.used != null
    ? `${fill(tr("Konto {n}: zajęte {m}%"), a.account, a.used)}, ${fill(tr("z tego tu {n}%"), a.limit)}`
    : a.limit != null
      ? fill(tr("Konto {n}: tu {m}% limitu"), a.account, a.limit)
      : a.used != null
        ? fill(tr("Konto {n}: zajęte {m}%, udziału tego agenta nie wiadomo"), a.account, a.used)
        : fill(tr("Konto {n}: zużycia nie wiadomo"), a.account);
  const when = a.since != null ? fill(tr("od {n}"), clockAt(a.since)) : a.worked ? fill(tr("razem {n}"), spanText(a.worked, tr)) : a.started ? "" : tr("jeszcze nie zaczął");
  return (
    <section className="fl-panel surface rj-panel" aria-label={tr("Wybrany agent")}>
      <div className="between wrap">
        <div className="row fl-title">
          <AgentAvatar id={a.agent} size="sm" state={live ? swarmFace(a) : "idle"} />
          <span className="section">{a.name}</span>
          <span className="muted">{[agentName(a.agent), a.model].filter(Boolean).join(", ")}</span>
          <span className="caption muted">{when}</span>
        </div>
        <div className="row">
          {live && a.role && !a.stopped && a.tone !== "done" && (
            <button type="button" className="btn-ghost btn-sm fl-stop" title={later} disabled={busy || !can} onClick={() => onStop(a, true)}>
              <Square size={12} aria-hidden="true" />
              {tr("Zatrzymaj")}
            </button>
          )}
          {live && a.role && a.stopped && !held && (
            <button type="button" className="btn-ghost btn-sm" title={later} disabled={busy || !can} onClick={() => onStop(a, false)}>
              <Play size={12} aria-hidden="true" />
              {tr("Wznów")}
            </button>
          )}
          {live && a.role && (
            <button type="button" className="btn-ghost btn-sm" onClick={onWrite}>
              <MessageSquare size={14} aria-hidden="true" />
              {tr("Dopisz")}
            </button>
          )}
          <button type="button" className="btn-ghost btn-sm" disabled={!a.slug} onClick={() => onOpen(a.slug!)}>
            <SquareTerminal size={14} aria-hidden="true" />
            {tr("Otwórz sesję")}
          </button>
        </div>
      </div>
      <div className="fl-panel-body" data-screen="true">
        <div className="stack fl-now">
          <div>{a.doing}</div>
          {a.task && a.task !== a.doing && <p className="fl-task muted">{a.task}</p>}
          <div className="row wrap fl-tags">
            {a.files.slice(0, 4).map((f) => (
              <span key={f} className="chip surface-2">
                {f}
              </span>
            ))}
            {a.files.length > 4 && <span className="caption muted" title={a.files.slice(4).join("\n")}>+{a.files.length - 4}</span>}
            <span className="caption muted">{account}</span>
            {a.before && <span className="caption muted">{a.before.limit == null ? fill(tr("wcześniej {n}"), a.before.account) : fill(tr("wcześniej {n}: {m}%"), a.before.account, a.before.limit)}</span>}
          </div>
        </div>
        <pre className="mono fl-terminal" aria-label={tr("Koniec terminala tego agenta")}>
          <code>{at != null ? tr("Terminal widać tylko na żywo.") : seen ? screen.trimEnd() || tr("Terminal jest jeszcze pusty.") : a.started ? tr("Sesja jest już zamknięta.") : tr("Terminal jest jeszcze pusty.")}</code>
        </pre>
      </div>
    </section>
  );
}

/** Quick-pick installed agents for an older stuck missing-agent question that had no `options` yet (N-13). */
function fallbackAgentOptions(q: FlowQuestion, agents: AgentInfo[], tr: (text: string) => string): string[] {
  if (q.options.length > 0) return q.options;
  if (!q.text.includes("nie jest zainstalowany") && !q.text.includes("is not installed")) return [];
  const has = (id: string) => (id === "gemini" ? agents.some((a) => (a.id === "antigravity" || a.id === "gemini") && a.installed) : agents.some((a) => a.id === id && a.installed));
  const out: string[] = [];
  if (has("claude")) out.push(tr("Użyj Claude Code"));
  if (has("codex")) out.push(tr("Użyj Codex"));
  if (has("gemini")) out.push(tr("Użyj Gemini"));
  return out;
}

function Trouble({ trouble: t, agent, agents, approval, busy, onAnswer, onApprove, onOwn, onPick, onOpen }: { trouble: SwarmTrouble; agent?: SwarmAgent; agents: AgentInfo[]; approval?: FlowApproval; busy: boolean; onAnswer: (text: string) => void; onApprove: (approval: FlowApproval, allow: boolean) => void; onOwn: () => void; onPick: () => void; onOpen: (slug: string) => void }) {
  const tr = useTr();
  const head = (
    <header>
      {agent && <AgentAvatar id={agent.agent} size={20} state={swarmFace(agent)} />}
      <span className="ui-strong rj-cut">{agent?.name ?? tr("Jedna zmiana")}</span>
      <SwarmStatus tone={t.tone === "bad" ? "bad" : "wait"} text={t.badge} asks={Boolean(t.question) || agent?.asks} />
      {!t.question && agent && (
        <button type="button" className="btn-ghost btn-sm" onClick={() => ((t.kind === "approval" || t.kind === "opening") && agent.slug ? onOpen(agent.slug) : onPick())}>
          {t.kind === "approval" || t.kind === "opening" ? tr("Otwórz sesję") : tr("Pokaż")}
        </button>
      )}
    </header>
  );
  if (!t.question)
    return (
      <article className="rj-klopot surface" data-tone={t.tone}>
        {head}
        <p>{t.title}</p>
        {t.text && <p className="muted">{t.text}</p>}
        {t.kind === "approval" && approval && (
          <>
            <pre className="mono rj-zgoda-kod">
              <code>{[approval.tool, approval.input].filter(Boolean).join("\n")}</code>
            </pre>
            <div className="row wrap rj-odpowiedzi">
              {approval.canAllow && (
                <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => onApprove(approval, true)}>
                  {tr("Zezwól")}
                </button>
              )}
              <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => onApprove(approval, false)}>
                {tr("Odmów")}
              </button>
            </div>
          </>
        )}
      </article>
    );
  const options = fallbackAgentOptions(t.question, agents, tr);
  return (
    <article className="rj-klopot surface" data-tone="wait">
      {head}
      <div className="rj-tresc">
        <p className="rj-pyt">{t.title}</p>
        {t.text && <p className="muted">{t.text}</p>}
      </div>
      <div className="row wrap rj-odpowiedzi">
        {options.map((o) => (
          <button key={o} type="button" className="btn-ghost btn-sm rj-odp" disabled={busy} onClick={() => onAnswer(o)}>
            {o}
          </button>
        ))}
        {ownAnswer(t.question) && (
          <button type="button" className="btn-ghost btn-sm" onClick={onOwn}>
            {tr("Własna odpowiedź")}
          </button>
        )}
      </div>
    </article>
  );
}

const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/**
 * One swarm on one screen: who does what, who waits for whom, what went wrong and, at the end, one change.
 * `lead`: what stands before the name of the project; `title`: in place of the plain name; `agent`: the picked one, when the caller keeps it.
 */
export function SwarmScreen({ run, lead, title, extra, agent, onAgent }: { run: FlowRun; lead?: ReactNode; title?: ReactNode; extra?: ReactNode; agent?: string | null; onAgent?: (id: string) => void }) {
  const tr = useTr();
  const words = useSwarmWords();
  const { agents = [] } = useDesk();
  const qc = useQueryClient();
  const now = useNow();
  const openSession = useOpenSession();
  const editFlow = useEditFlow();
  const { busy, run: perform } = useCommand();
  const replay = useReplay(run, now);
  const { at } = replay;
  const [own, setOwn] = useState<string | null>(null);
  const [view, setView] = useState<"change" | "scene">("change");
  const [board, setBoard] = useState(false);
  const [target, setTarget] = useState<SwarmTarget>({ kind: "all" });
  const main = useRef<HTMLElement>(null);

  // Whole seconds of the replay: nothing on the screen is finer than that.
  const moment = at == null ? null : Math.round(at / 1_000) * 1_000;
  const current = useMemo(() => swarmOf(run, words, now), [run, words, now]);
  const swarm = useMemo(() => (moment == null ? current : swarmOf(run, words, now, moment)), [run, words, now, moment, current]);
  const change = useMemo(() => changeOf(run, words), [run, words]);
  const troubles = moment == null ? swarmTroubles(run, current, words) : [];
  const row = swarmRow(run, current, words, now);

  const wanted = onAgent ? agent : own;
  const picked = swarm.agents.find((a) => a.id === wanted) ?? swarm.agents.find((a) => a.id === agentToShow(swarm));
  const choose = onAgent ?? setOwn;
  const live = moment == null && !swarm.over;
  const hasApproval = live && troubles.some((t) => t.kind === "approval");
  const { data: approvals = [] } = useQuery({
    queryKey: ["flow-approvals", run.id],
    queryFn: () => api.flowApprovals(run.id),
    enabled: hasApproval,
    refetchInterval: 2_000,
    retry: false,
  });
  const approve = (approval: FlowApproval, allow: boolean) => {
    void perform(async () => {
      await api.flowApprove(run.id, approval.role, approval.requestId, allow);
      void qc.invalidateQueries({ queryKey: ["flow-approvals", run.id] });
      void qc.invalidateQueries({ queryKey: ["flows"] });
    });
  };
  const inChange = Boolean(change) && view === "change" && at == null;

  const latest = useRef({ run, perform });
  latest.current = { run, perform };
  // The same functions all the time, so that a card is drawn again only when its agent changes.
  const pickRef = useRef(choose);
  pickRef.current = choose;
  const pick = useCallback((id: string) => pickRef.current(id), []);
  const stop = useCallback((a: SwarmAgent, halt: boolean) => {
    const { run, perform } = latest.current;
    if (a.role) void perform(() => (halt ? api.flowStopSession(run.id, a.role!) : api.flowResumeSession(run.id, a.role!)));
  }, []);
  const write = (to: SwarmTarget) => {
    setTarget(to);
    setBoard(true);
  };
  const open = (slug: string) => void perform(() => openSession(slug));
  const edit = async () => {
    await editFlow(run.project, run.flowId, run.name, true);
  };
  const asks = troubles.filter((t) => t.question).length;
  const tone = moment != null ? "idle" : row.tone;

  return (
    <div className="fl rj" data-powtorka={moment != null} data-swarm={run.id}>
      <main className="fl-main" ref={main}>
        <header className="fl-header">
          <div className="between">
            <div className="row overline">
              {lead}
              <SwarmMark size={14} />
              {tr("Rój")}, {baseName(run.project)}
            </div>
            {!current.over && <span className="caption muted rj-koniec">{run.endAtMs ? fill(tr("Koniec: gdy całość sprawdzona, najpóźniej o {n}"), clockAt(run.endAtMs)) : tr("Koniec: gdy całość sprawdzona")}</span>}
          </div>
          <div className="between wrap">
            <div className="row wrap fl-name">
              {title ?? <h1 className="title">{run.name}</h1>}
              <span className={`badge ${BADGE[tone]}`} role="status">
                <span className={dotOf(tone, true)} aria-hidden="true" />
                {moment != null ? fill(tr("Powtórka, {n}"), clockAt(moment)) : row.badge}
              </span>
            </div>
            <div className="row wrap">
              {change && (
                <div className="seg rj-seg" role="group" aria-label={tr("Widok")}>
                  <button type="button" aria-pressed={inChange} onClick={() => (replay.go(null), setView("change"))}>
                    {tr("Zmiana")}
                  </button>
                  <button type="button" aria-pressed={!inChange} onClick={() => setView("scene")}>
                    {tr("Przebieg")}
                  </button>
                </div>
              )}
              {!current.over && (
                <>
                  <button type="button" className="btn-ghost" disabled={busy} onClick={() => void perform(edit)}>
                    <MessageSquare size={14} aria-hidden="true" />
                    {tr("Zmień słowami")}
                  </button>
                  {current.stopped ? (
                    <>
                      <button type="button" className="btn-ghost fl-stop" disabled={busy} title={tr("Rój się skończy i nie da się go już wznowić")} onClick={() => void perform(() => api.flowStop(run.id))}>
                        {tr("Zakończ rój")}
                      </button>
                      <button type="button" className="btn-primary" disabled={busy} onClick={() => void perform(() => api.flowResume(run.id))}>
                        <Play size={14} aria-hidden="true" />
                        {tr("Wznów wszystkich")}
                      </button>
                    </>
                  ) : (
                    <button type="button" className="btn-ghost fl-stop" disabled={busy} onClick={() => void perform(() => api.flowPause(run.id))}>
                      <Square size={13} aria-hidden="true" />
                      {tr("Zatrzymaj wszystkich")}
                    </button>
                  )}
                </>
              )}
              {extra}
              <button type="button" className="btn-ghost rj-pokaz-bus" aria-expanded={board} onClick={() => setBoard(!board)}>
                <MessageSquare size={14} aria-hidden="true" />
                {tr("Wiadomości")}
                {asks > 0 && ` · ${asks}`}
              </button>
            </div>
          </div>
          {run.reason && !change && <p className="caption muted">{run.reason}</p>}
        </header>
        {inChange && change ? (
          <SwarmChange
            run={run}
            swarm={current}
            change={change}
            busy={busy}
            perform={perform}
            onFix={() => write({ kind: "fix" })}
            onReplay={replay.possible ? () => (setView("scene"), replay.play()) : null}
            onAgent={(id) => {
              choose(id);
              setView("scene");
            }}
          />
        ) : (
          <>
            {troubles.length > 0 && (
              <section className="rj-klopoty" aria-label={tr("Kłopoty")} data-ile={troubles.length}>
                {troubles.map((t) => {
                  const matchedAgent = swarm.agents.find((a) => a.id === t.who);
                  const approval = t.kind === "approval" && matchedAgent?.role ? approvals.find((a) => a.role === matchedAgent.role) : undefined;
                  return (
                    <Trouble
                      key={t.key}
                      trouble={t}
                      agent={matchedAgent}
                      agents={agents}
                      approval={approval}
                      busy={busy}
                      onAnswer={(text) => void perform(() => api.flowAnswer(run.id, t.question!.id, text))}
                      onApprove={approve}
                      onOwn={() => write({ kind: "question", id: t.question!.id })}
                      onPick={() => t.who && choose(t.who)}
                      onOpen={open}
                    />
                  );
                })}
              </section>
            )}
            <section className="fl-stage dot-grid" aria-label={tr("Kto co robi")}>
              <SwarmScene swarm={swarm} picked={picked?.id ?? ""} live={live} busy={busy} onPick={pick} onStop={stop} onChange={change ? () => (replay.go(null), setView("change")) : undefined} />
              <SwarmReplay run={run} swarm={current} replay={replay} />
            </section>
            {picked && <Panel run={run} agent={picked} at={moment} live={live} held={swarm.stopped} busy={busy} onStop={stop} onWrite={() => write({ kind: "agent", id: picked.id })} onOpen={open} />}
          </>
        )}
      </main>
      <SwarmBus run={run} swarm={swarm} words={words} at={moment} open={board} target={target} busy={busy} setTarget={setTarget} perform={perform} onClose={() => setBoard(false)} />
    </div>
  );
}
