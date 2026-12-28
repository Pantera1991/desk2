import { clockAt, ownAnswer, swarmFill as fill, swarmPosts, type FlowRun, type Swarm, type SwarmFilter, type SwarmSide, type SwarmWords } from "@desk2/protocol";
import { ArrowUp, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useTr } from "@/dc/useTr";
import { api } from "@/lib/api";
import { listMotion } from "@/lib/listMotion";
import { swarmReady } from "@/lib/swarmReady";

/** Whom the next words are for: everyone, one agent, the question of an agent, or a correction of the finished change. */
export type SwarmTarget = { kind: "all" } | { kind: "agent"; id: string } | { kind: "question"; id: number } | { kind: "fix" };

function Side({ side }: { side: SwarmSide }) {
  if (!side.agent) return <span className="muted">{side.name}</span>;
  return (
    <span className="row fl-side">
      <AgentAvatar id={side.agent} size={20} />
      {side.name}
    </span>
  );
}

/** One board for all the agents, the owner and Desk. */
export function SwarmBus({ run, swarm, words, at, open, target, busy, setTarget, perform, onClose }: {
  run: FlowRun; swarm: Swarm; words: SwarmWords; at: number | null; open: boolean; target: SwarmTarget; busy: boolean;
  setTarget: (t: SwarmTarget) => void; perform: (work: () => Promise<unknown>) => Promise<boolean>; onClose: () => void;
}) {
  const tr = useTr();
  const [filter, setFilter] = useState<SwarmFilter>("all");
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const [log] = useState(() => listMotion(".bus-msg", { settle: false }));
  const over = run.state === "done" || run.state === "stopped";
  // A finished change takes corrections until it is in main.
  const fixes = swarmReady().fix && run.state === "done" && Boolean(run.outcome) && run.main?.state !== "merged" && run.main?.state !== "testing";
  const shut = over && !fixes;
  const posts = swarmPosts(run, swarm, filter, words, at);
  const waiting = run.questions.filter((q) => q.answer == null).length;

  useEffect(() => {
    if (target.kind !== "all") input.current?.focus();
  }, [target]);

  const agent = target.kind === "agent" ? swarm.agents.find((a) => a.id === target.id) : undefined;
  // Its session has ended as the owner was writing: these words are not for everyone.
  const gone = target.kind === "agent" && !fixes && !agent?.role;
  const answer = (question: number, text: string) => perform(() => api.flowAnswer(run.id, question, text));
  const send = async () => {
    const text = draft.trim();
    if (!text || shut || busy || gone) return;
    const sent = fixes
      ? await perform(() => api.flowFix(run.id, text))
      : target.kind === "question"
        ? await answer(target.id, text)
        : await perform(() => api.flowSay(run.id, agent?.role ?? null, text));
    if (!sent) return;
    setDraft("");
    setTarget({ kind: "all" });
  };
  const hint = shut
    ? tr("Ten rój już się skończył")
    : fixes
      ? tr("Napisz, co poprawić…")
      : target.kind === "question"
        ? tr("Twoja odpowiedź…")
        : agent
          ? fill(tr("Napisz do: {n}"), agent.name)
          : tr("Napisz do wszystkich…");
  const filters: [SwarmFilter, string][] = [
    ["all", tr("Wszystko")],
    ["handover", tr("Przekazania")],
    ["question", waiting && at == null && !over ? `${tr("Pytania")} · ${waiting}` : tr("Pytania")],
  ];
  return (
    <aside className="fl-bus rj-bus" data-otwarte={open} aria-label={tr("Wiadomości agentów")} onKeyDown={(e) => e.key === "Escape" && open && onClose()}>
      <header className="stack">
        <div className="between">
          <h2 className="row heading">{tr("Wiadomości agentów")}</h2>
          <button type="button" className="icon-btn rj-zamknij" aria-label={tr("Zamknij wiadomości")} onClick={onClose}>
            <X size={15} aria-hidden="true" />
          </button>
        </div>
        <div className="seg" role="group" aria-label={tr("Filtr wiadomości")}>
          {filters.map(([id, name]) => (
            <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>
              {name}
            </button>
          ))}
        </div>
      </header>
      <div className="fl-log" ref={log}>
        <div role="log">
          {posts.map((m) => (
            <article key={m.seq} className="bus-msg" data-row={m.seq} data-kind={m.kind === "error" ? "error" : "note"}>
              <header>
                <span className="row fl-sides">
                  <Side side={m.from} />
                  <span className="subtle" aria-hidden="true">
                    →
                  </span>
                  <Side side={m.to} />
                </span>
                <time className="mono subtle">{clockAt(m.at)}</time>
              </header>
              <p>{m.text}</p>
              {m.items.length > 0 && (
                <ol className="fl-list">
                  {m.items.map((title, i) => (
                    <li key={i}>{title}</li>
                  ))}
                </ol>
              )}
              {m.kind === "question" && m.question && m.question.answer == null && at == null && !over && (
                <div className="row wrap fl-answers">
                  <span className="badge badge--amber">{tr("czeka na Ciebie")}</span>
                  {m.question.options.map((o) => (
                    <button key={o} type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => void answer(m.question!.id, o)}>
                      {o}
                    </button>
                  ))}
                  {ownAnswer(m.question) && (
                    <button type="button" className="btn-ghost btn-sm" onClick={() => setTarget({ kind: "question", id: m.question!.id })}>
                      {tr("Własna odpowiedź")}
                    </button>
                  )}
                </div>
              )}
            </article>
          ))}
          {!posts.length && <p className="muted fl-none">{filter === "question" ? tr("Nikt o nic nie pyta.") : tr("Jeszcze nic tu nie ma.")}</p>}
        </div>
      </div>
      <footer>
        {gone && !shut && (
          <p className="caption muted rj-poza" role="status">
            {fill(tr("{n} nie ma już otwartej sesji. Napisz do wszystkich albo wybierz innego agenta."), agent?.name ?? tr("Ten agent"))}
          </p>
        )}
        <form
          className="surface composer fl-composer"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <input
            ref={input}
            autoComplete="off"
            placeholder={hint}
            aria-label={hint}
            value={draft}
            disabled={shut}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // The Enter that ends a composed letter is not the end of the message.
              if (e.key === "Enter" && e.nativeEvent.isComposing) e.preventDefault();
              if (e.key === "Escape" && target.kind !== "all") {
                e.stopPropagation();
                setTarget({ kind: "all" });
              }
            }}
          />
          {(target.kind === "agent" || target.kind === "question") && !over && (
            <button type="button" className="icon-btn" aria-label={tr("Pisz znów do wszystkich")} title={tr("Pisz znów do wszystkich")} onClick={() => setTarget({ kind: "all" })}>
              <X size={15} aria-hidden="true" />
            </button>
          )}
          <button type="submit" className="fl-send" aria-label={tr("Wyślij")} disabled={shut || busy || gone || !draft.trim()}>
            <ArrowUp size={17} aria-hidden="true" />
          </button>
        </form>
      </footer>
    </aside>
  );
}
