import { useState, type ReactNode } from "react";
import { Fold, Toggle, useOpen } from "@/components/chat/fold";
import { Chevron, D, Icon } from "@/components/chat/icons";
import { useTr } from "@/dc/useTr";
import { Mark, useArrived } from "./bits";

export interface TrailStep {
  key: string;
  /** What kind of step it is, for its icon. */
  kind: keyof typeof D;
  text: ReactNode;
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

/** What an agent did on the way to its answer: one line that opens into steps on a common thread, or into `children`. */
export function WorkTrail({ icon = "think", sign, title, name, end, steps = [], children, defaultOpen = false, animate = true }: {
  icon?: keyof typeof D;
  /** Stands for the icon, while the agent works on it. */
  sign?: ReactNode;
  /** "Myśli…", "Myślał 12 s" or what the steps were about. */
  title: ReactNode;
  /** The title in words, when it holds a link: a link cannot be inside a button. */
  name?: string;
  /** After the title: the time or an error. The caller has the clock, so that a chat has one and not one for each trail. */
  end?: ReactNode;
  steps?: TrailStep[];
  children?: ReactNode;
  defaultOpen?: boolean;
  animate?: boolean;
}) {
  const tr = useTr();
  const [open, toggle] = useOpen(defaultOpen);
  const arrived = useArrived(steps.map((s) => s.key), animate);
  const head = <>{sign ?? <Icon d={D[icon]} />}{title}{end}</>;
  if (!steps.length && !children) return <div className="kw-trail"><div className="kw-trail-head">{head}</div></div>;
  return (
    <div className="kw-trail">
      <Toggle className="kw-trail-head" name={name} open={open} toggle={toggle}>{head}<Chevron size={13} /></Toggle>
      <Fold open={open} animate={animate}>
        {steps.length > 0 && (
          <ol className="kw-steps">
            {steps.map((step) => (
              <li key={step.key} data-state={step.state} data-new={arrived(step.key)}>
                {step.state === "done" ? <span className="kw-mark"><Icon d={D[step.kind]} size={14} /></span> : <Mark is={step.state} />}
                <div className="kw-step">
                  <span className="kw-said">{step.text}{step.state === "bad" && <b className="kw-bad"> · {tr("błąd")}</b>}{step.state === "run" && <span className="sr-only"> · {tr("w toku")}</span>}</span>
                  {!!step.sources?.length && <Sources list={step.sources} />}
                </div>
              </li>
            ))}
          </ol>
        )}
        {children}
      </Fold>
    </div>
  );
}
