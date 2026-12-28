import { useState } from "react";
import { Chevron, D, Icon } from "@/components/chat/icons";
import { useTr } from "@/dc/useTr";
import { Mark, useArrived } from "./bits";

export interface TrailStep {
  key: string;
  /** What kind of step it is, for its icon. */
  kind: keyof typeof D;
  text: string;
  state: "run" | "done" | "bad";
  /** Files, addresses or phrases the step looked at. */
  sources?: string[];
}

/** Sources of one step shown at once; the rest is behind a button that says how many there are. */
const SHOWN = 4;

function Sources({ list }: { list: string[] }) {
  const tr = useTr();
  const [all, setAll] = useState(false);
  const rest = list.length - SHOWN;
  return (
    <ul className="kw-sources">
      {(all ? list : list.slice(0, SHOWN)).map((source, i) => <li key={i} className="kw-chip" title={source}>{source}</li>)}
      {rest > 0 && !all && <li><button type="button" className="kw-chip kw-more" onClick={() => setAll(true)}>{tr("Jeszcze {n}").replace("{n}", String(rest))}</button></li>}
    </ul>
  );
}

/** What an agent did on the way to its answer: one line that opens into steps on a common thread. */
export function WorkTrail({ title, time, steps, defaultOpen = false }: {
  /** "Myśli…" or "Myślał". */
  title: string;
  /** Already written out; the caller has the clock, so that a chat has one and not one for each trail. */
  time?: string;
  steps: TrailStep[];
  defaultOpen?: boolean;
}) {
  const tr = useTr();
  const [open, setOpen] = useState(defaultOpen);
  const arrived = useArrived(steps.map((s) => s.key));
  return (
    <div className="kw-trail">
      <button type="button" className="kw-trail-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon d={D.think} />
        <span>{title}</span>
        {time && <span className="kw-num">{time}</span>}
        <Chevron size={13} />
      </button>
      {open && (
        <ol className="kw-steps">
          {steps.map((step) => (
            <li key={step.key} data-state={step.state} data-new={arrived(step.key)}>
              {step.state === "done" ? <span className="kw-mark"><Icon d={D[step.kind]} size={14} /></span> : <Mark is={step.state} />}
              <div className="kw-step">
                <span>{step.text}{step.state === "bad" && <b className="kw-bad"> · {tr("błąd")}</b>}{step.state === "run" && <span className="sr-only"> · {tr("w toku")}</span>}</span>
                {!!step.sources?.length && <Sources list={step.sources} />}
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
