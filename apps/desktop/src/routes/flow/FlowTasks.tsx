import type { FlowDef } from "@desk2/protocol";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useTr } from "@/dc/useTr";
import { agentName } from "@/lib/projectView";
import { fill, relayNames } from "./flowModel";

/** The whole task of every session and of every part of a swarm: this is what they will be told. */
export function FlowTasks({ def }: { def: FlowDef }) {
  const tr = useTr();
  const parts = def.tasks ?? [];
  return (
    <details className="fl-tasks">
      <summary className="caption muted">{fill(tr("Zadania sesji ({n})"), def.roles.length + parts.length)}</summary>
      <ul>
        {def.roles.map((r) => (
          <li key={r.id}>
            <span className="row wrap">
              <AgentAvatar id={r.agent} size="xs" />
              <span className="section">{r.name}</span>
              <span className="caption muted">{[agentName(r.agent), r.model, r.account, r.access === "czyta" ? tr("tylko czyta") : tr("zmienia pliki"), r.relay?.length && fill(tr("przy limicie: {n}"), relayNames(r))].filter(Boolean).join(", ")}</span>
            </span>
            <p>{r.task}</p>
          </li>
        ))}
        {parts.map((t, i) => (
          <li key={`${i}-${t.title}`}>
            <span className="row wrap">
              <span className="section">{t.title}</span>
              <span className="caption muted">{[def.roles.find((r) => r.id === t.to)?.name ?? t.to, t.files.join(", ")].filter(Boolean).join(": ")}</span>
            </span>
            <p>{t.detail}</p>
          </li>
        ))}
      </ul>
    </details>
  );
}
