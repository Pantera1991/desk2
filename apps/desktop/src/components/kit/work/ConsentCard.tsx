import { useState, type MouseEvent } from "react";
import type { BrakeHit } from "@desk2/protocol";
import { AgentAvatar } from "@/components/AgentAvatar";
import { D, Icon } from "@/components/chat/icons";
import { useTr } from "@/dc/useTr";
import { Mark } from "./bits";

/**
 * An agent asks for a right: the question, exactly what will happen, the answers in one row. Long requests scroll inside, so the
 * answers stay in sight, and no key says yes by itself (docs/UI.md, "Prośba o zgodę").
 */
export function ConsentCard({ avatar, title, place, request, raw, rawOpen = false, brake = [], always, enter, disabled, why, onAllow, onAlways, onDeny, onReview }: {
  avatar: string;
  /** `askTitle`. */
  title: string;
  /** The folder it would happen in. */
  place?: string;
  /** What is asked for, `approvalSummary`. */
  request: string;
  /** The request as the agent sent it, when `request` is not all of it. */
  raw?: string;
  /** It is open from the start, because `request` leaves something out (`askNeedsRaw`). */
  rawOpen?: boolean;
  /** What the safety brake stopped. */
  brake?: BrakeHit[];
  /** What "Zawsze" would allow from now on, in words (`alwaysText`). Without it the answer is not offered. */
  always?: string;
  /** It has just come to a conversation on the screen. */
  enter?: boolean;
  /** Nobody can take the answer now. */
  disabled?: boolean;
  /** Why not, when the person can change it. */
  why?: string;
  onAllow: (e: MouseEvent) => void;
  onAlways?: (e: MouseEvent) => void;
  onDeny: (e: MouseEvent) => void;
  /** Shows the changes made so far. */
  onReview?: () => void;
}) {
  const tr = useTr();
  const [open, setOpen] = useState(rawOpen);
  const more = raw && raw !== request;
  return (
    <section className="kw-card kw-consent" aria-label={title} data-new={enter || undefined}>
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
        <pre tabIndex={0} aria-label={tr("Czego dotyczy prośba")}>{request}</pre>
        {more && open && <pre tabIndex={0} aria-label={tr("Pełne żądanie")}>{raw}</pre>}
        {always && onAlways && <p className="kw-soft">{always}</p>}
      </div>
      <footer className="kw-answers">
        {why && <p className="kw-soft kw-why" role="status">{why}</p>}
        <button type="button" className="btn-primary" disabled={disabled} onClick={onAllow}>{tr("Zezwól")}</button>
        {always && onAlways && <button type="button" className="btn-ghost" disabled={disabled} onClick={onAlways}>{tr("Zawsze")}</button>}
        <button type="button" className="btn-ghost" disabled={disabled} onClick={onDeny}>{tr("Odrzuć")}</button>
        {(more || onReview) && (
          <span className="kw-aside">
            {more && <button type="button" className="kw-quiet" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? tr("Ukryj pełne żądanie") : tr("Pokaż pełne żądanie")}</button>}
            {onReview && <button type="button" className="kw-quiet" onClick={onReview}>{tr("Pokaż diff")}</button>}
          </span>
        )}
      </footer>
    </section>
  );
}

/** What is left of it in the conversation: one line that says how it was answered. */
export function ConsentAnswer({ allowed, text }: { allowed: boolean; text: string }) {
  return <p className="kw-answered" role="status"><Mark is={allowed ? "done" : "bad"} /><span>{text}</span></p>;
}
