import { useState } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useTr } from "@/dc/useTr";
import { listMotion } from "@/lib/listMotion";
import { Mark } from "./bits";

export interface WaitingRow {
  id: string;
  avatar: string;
  name: string;
  /** Its project. */
  place: string;
  /** What it needs: the question or the title of the consent. */
  asks: string;
  /** "4 min", written out by the caller. */
  since: string;
}

const SHOWN = 4;

/** Every session that stands until the owner answers, from all projects, the one that waits longest first. */
export function WaitingList({ rows, onOpen }: { rows: WaitingRow[]; onOpen: (id: string) => void }) {
  const tr = useTr();
  const [all, setAll] = useState(false);
  const [motion] = useState(() => listMotion("[data-row]"));
  const rest = rows.length - SHOWN;
  if (!rows.length) return null;
  return (
    <section className="kw-waiting" aria-label={tr("Czeka na Ciebie")}>
      <header><Mark is="wait" /><b>{tr("Czeka na Ciebie")}</b><span className="kw-num kw-end">{rows.length}</span></header>
      <ul ref={motion}>
        {(all ? rows : rows.slice(0, SHOWN)).map((row) => (
          <li key={row.id} data-row={row.id}>
            <button type="button" className="kw-row" onClick={() => onOpen(row.id)}>
              <AgentAvatar id={row.avatar} size="sm" waitingForApproval />
              <span className="kw-two">
                <span className="kw-who" title={`${row.name}${row.place ? ` · ${row.place}` : ""}`}>
                  <b className="kw-line">{row.name}</b>
                  {row.since && <span className="kw-num kw-since">{row.since}</span>}
                </span>
                <span className="kw-asks kw-soft" title={row.asks}>{row.place ? `${row.place} · ` : ""}{row.asks}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {rest > 0 && <button type="button" className="kw-rest" aria-expanded={all} onClick={() => setAll(!all)}>{all ? tr("Pokaż mniej") : tr("Jeszcze {n}").replace("{n}", String(rest))}</button>}
    </section>
  );
}
