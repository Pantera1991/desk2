import { useState, type ReactNode } from "react";
import { Fold, Toggle } from "@/components/chat/fold";
import { Chevron, D, Icon } from "@/components/chat/icons";
import { useTr } from "@/dc/useTr";
import { restOutOfView } from "@/lib/restOutOfView";
import { Sign, useArrived, type SignState } from "./bits";

/** Something a step dealt with: a file, a command. With `detail` it is a button that opens it under the step. */
export interface TrailItem {
  key: string;
  face: ReactNode;
  /** In words, for the hint. */
  name: string;
  detail?: ReactNode;
  open?: boolean;
  /** Too long to open with a motion. */
  instant?: boolean;
}

export interface TrailStep {
  key: string;
  /** What kind of step it is, for its icon and its colour. */
  kind: keyof typeof D;
  text: ReactNode;
  state: "run" | "done" | "bad";
  /** Files, addresses or phrases the step looked at. */
  sources?: string[];
  items?: TrailItem[];
  /** How long it took. */
  end?: ReactNode;
}

/** Sources of one step shown at once; the rest is behind a button that says how many there are. */
const SHOWN = 4;
/** A longer trail shows its last steps; the ones before are behind a button. */
const LAST = 5;
const KINDS = 5;

function Chips({ list, items, opened, toggle }: { list: string[]; items: TrailItem[]; opened: (item: TrailItem) => boolean; toggle: (item: TrailItem) => void }) {
  const tr = useTr();
  const [all, setAll] = useState(false);
  const rest = list.length - SHOWN;
  return (
    <ul className="kw-sources">
      {(all ? list : list.slice(0, SHOWN)).map((source, i) => <li key={i} className="kw-chip" title={source}>{source}</li>)}
      {rest > 0 && !all && <li><button type="button" className="kw-chip kw-more" onClick={() => setAll(true)}>{tr("Jeszcze {n}").replace("{n}", String(rest))}</button></li>}
      {items.map((item) => (
        <li key={item.key}>
          {item.detail
            ? <button type="button" className="kw-chip kw-item" title={item.name} aria-expanded={opened(item)} onClick={() => toggle(item)}>{item.face}<Chevron size={12} /></button>
            : <span className="kw-chip kw-item" title={item.name}>{item.face}</span>}
        </li>
      ))}
    </ul>
  );
}

function Step({ step, fresh, animate, alone }: { step: TrailStep; fresh?: true; animate: boolean; alone: boolean }) {
  const tr = useTr();
  const [chosen, choose] = useState<Record<string, boolean>>({});
  const { sources = [], items = [] } = step;
  const opened = (item: TrailItem) => chosen[item.key] ?? (item.open || alone);
  const breathes = step.state === "run" && typeof step.text === "string" && step.text.length < 80;
  return (
    <li data-state={step.state} data-kind={step.kind} data-new={fresh}>
      <span className="kw-knot"><Icon d={step.state === "bad" ? D.close : D[step.kind]} size={14} width={2} /></span>
      <div className="kw-step">
        <span className="kw-said">
          {breathes ? <span className="kw-now" data-text={step.text as string}>{step.text}</span> : step.text}
          {step.state === "bad" && <b className="kw-bad"> · {tr("błąd")}</b>}
          {step.state === "run" && <span className="sr-only"> · {tr("w toku")}</span>}
        </span>
        {(sources.length > 0 || items.length > 0) && <Chips list={sources} items={items} opened={opened} toggle={(item) => choose({ ...chosen, [item.key]: !opened(item) })} />}
        {items.map((item) => item.detail && <Fold key={item.key} open={opened(item)} animate={animate && !item.instant}><div className="kw-inside">{item.detail}</div></Fold>)}
      </div>
      {step.end && <span className="kw-num kw-took">{step.end}</span>}
    </li>
  );
}

/** What an agent did, on one thread (mockup "Własny UI 2", "Nić"). While it works the thread is open; done, it is one line that opens again. */
export function WorkTrail({ sign, agent, title, name, end, steps, keepOpen = false, animate = true }: {
  sign: SignState;
  /** Whose light it has: "claude", "codex"… */
  agent?: string;
  title: ReactNode;
  /** The title in words, when it holds a link: a link cannot be inside a button. */
  name?: string;
  /** After the title: the time or an error. */
  end?: ReactNode;
  steps: TrailStep[];
  /** Stays open when the work is done, as in the full view. */
  keepOpen?: boolean;
  animate?: boolean;
}) {
  const tr = useTr();
  const live = sign !== "done" && sign !== "bad";
  const [chosen, choose] = useState<boolean | null>(null);
  const [all, setAll] = useState(false);
  const open = chosen ?? (live || keepOpen);
  const arrived = useArrived(steps.map((s) => s.key), animate);
  const kinds = [...new Set(steps.map((s) => s.kind))].slice(0, KINDS);
  const hidden = all || steps.length <= LAST + 1 ? 0 : steps.length - LAST;
  // One file or one command is all there is behind the line, so it opens together with it.
  const alone = !live && steps.length === 1 && steps[0].items?.length === 1;
  return (
    <div className="kw-trail" data-live={(live && sign !== "wait") || undefined} data-waits={sign === "wait" || undefined} data-agent={agent} ref={live ? restOutOfView : undefined}>
      <Toggle className="kw-trail-head" name={name} open={open} toggle={() => choose(!open)}>
        <Sign is={sign} />
        <span className="kw-title">{title}</span>
        {!open && kinds.length > 1 && <span className="kw-kinds" aria-hidden="true">{kinds.map((kind) => <span key={kind} data-kind={kind}><Icon d={D[kind]} size={12} width={2} /></span>)}</span>}
        {end}
        <Chevron size={13} />
      </Toggle>
      <Fold open={open} animate={animate}>
        {/* What the person has touched does not close under their hands when the work ends. */}
        <div className="kw-thread" onClickCapture={() => { if (chosen === null) choose(true); }}>
          {hidden > 0 && <button type="button" className="kw-early" onClick={() => setAll(true)}>{tr("Wcześniejsze kroki: {n}").replace("{n}", String(hidden))}</button>}
          <ol className="kw-steps">
            {steps.slice(hidden).map((step) => <Step key={step.key} step={step} fresh={arrived(step.key)} animate={animate} alone={alone} />)}
          </ol>
        </div>
      </Fold>
    </div>
  );
}
