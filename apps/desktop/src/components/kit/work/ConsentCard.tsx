import type { BrakeHit } from "@desk2/protocol";
import { AgentAvatar } from "@/components/AgentAvatar";
import { D, Icon } from "@/components/chat/icons";
import { useTr } from "@/dc/useTr";
import { Mark } from "./bits";

/**
 * An agent asks for a right: the question, exactly what will happen, the answers in one row. Nothing of the request is left out
 * or folded, long ones scroll inside, and no key says yes by itself (docs/UI.md, "Prośba o zgodę").
 */
export function ConsentCard({ avatar, title, place, request, brake = [], rule, answered, onAllow, onAlways, onDeny }: {
  avatar: string;
  /** `title` of `approvalText`. */
  title: string;
  /** The folder it would happen in. */
  place?: string;
  /** The whole request, `approvalSummary`. */
  request: string;
  /** What the safety brake stopped. */
  brake?: BrakeHit[];
  /** What "Zawsze" would allow from now on. Without it the answer is not offered. */
  rule?: string;
  /** The answer was given: one line stays. */
  answered?: { allowed: boolean; text: string };
  onAllow: () => void;
  onAlways?: () => void;
  onDeny: () => void;
}) {
  const tr = useTr();
  if (answered) return <p className="kw-answered" role="status"><Mark is={answered.allowed ? "done" : "bad"} />{answered.text}</p>;
  const always = rule && onAlways;
  return (
    <section className="kw-card kw-consent" aria-label={title}>
      <header className="kw-ask">
        <AgentAvatar id={avatar} size="sm" waitingForApproval />
        <div className="kw-two">
          <b>{title}</b>
          {place && <span className="kw-soft kw-code">{place}</span>}
        </div>
        {brake.length > 0 && <span className="badge badge--amber"><Icon d={D.denied} size={12} />{tr("Hamulec")}</span>}
      </header>
      <div className="kw-what">
        {brake.length > 0 && (
          <>
            <h4>{tr("Co się stanie")}</h4>
            <ul>{brake.map((hit, i) => <li key={i}><span>{hit.what}</span><span className="kw-code">{hit.target}</span></li>)}</ul>
          </>
        )}
        <pre tabIndex={0} aria-label={tr("Pełne żądanie")}>{request}</pre>
        {always && <p className="kw-soft">{tr("„Zawsze” obejmie")}: <span className="kw-code">{rule}</span></p>}
      </div>
      <footer className="kw-answers">
        <button type="button" className="btn-primary" onClick={onAllow}>{tr("Zezwól")}</button>
        {always && <button type="button" className="btn-ghost" onClick={onAlways}>{tr("Zawsze")}</button>}
        <button type="button" className="btn-ghost" onClick={onDeny}>{tr("Odrzuć")}</button>
      </footer>
    </section>
  );
}
