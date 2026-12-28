import { Fragment, memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { mapAvatarState, type AvatarState } from "@desk2/protocol";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useTr } from "@/dc/useTr";
import { answerParts, lasted, plural, previewRows, totals, within, type AnswerPart, type ChatView, type QuietStep } from "@/lib/answerParts";
import { hasCssTransition, MOTION_MS, useChatMotionActive } from "@/lib/chatMotion";
import { workedLabel, type Block, type CompactionBlock, type ShellTurn, type ToolStatus } from "@/lib/chatModel";
import { openChanges } from "@/lib/chatView";
import { splitSlugs } from "@/lib/sessionLinks";
import { tokenCount } from "@/lib/contextReport";
import { usePrefs } from "@/state/prefs";
import { Counts, DiffLine, FileName } from "./DiffLines";
import { Chevron, D, Icon } from "./icons";
import { PictureCard } from "./PictureCard";
import { RichMarkdown } from "./RichMarkdown";
import { ChatCardProvider, useChatCardEnv } from "./cards/ChatCardContext";
import { MentionedAt, SlugText } from "./SessionLink";
import "./parts.css";

/** What Claude says when there is nothing to condense yet. */
export const TOO_SHORT = "Not enough messages to compact.";

/** Very large file previews open and close immediately so huge diffs never stutter height layout. */
const MAX_ANIMATED_DIFF_ROWS = 24;

interface AnswerProps {
  chatId: string;
  turnId: string;
  blocks: Block[];
  view: ChatView;
  /** The folder of the conversation. */
  root: string;
  running: boolean;
  /** The answer only repeats its error. */
  noText?: boolean;
  nested?: boolean;
  /** When the answer was written, for the sessions it names; absent while it is written. */
  at?: number;
  /** True for an older turn: interactive chat cards become read-only. */
  stale?: boolean;
}

type Tr = (text: string) => string;
const Dots = () => <span className="typing" aria-hidden="true"><i /><i /><i /></span>;
const shorten = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** Soft moving light overlay on the single active label; fades out smoothly when work finishes. */
function ShimmerLabel({ text, active }: { text: string; active: boolean }) {
  return (
    <span className="cx-shimmer" data-shimmer={active ? "active" : "off"}>
      {text}
      <span className="cx-shimmer-glint" aria-hidden="true">{text}</span>
    </span>
  );
}

/** Tabular rolling seconds counter for active thinking; instant text under reduced motion. */
function RollingSeconds({ seconds, animate, unit = "s" }: { seconds: number; animate: boolean; unit?: string }) {
  const prevRef = useRef(seconds);
  const prev = prevRef.current;
  prevRef.current = seconds;
  const curStr = String(seconds);
  const prevStr = String(prev);
  const roll = animate && prev !== seconds && curStr.length === prevStr.length;
  return (
    <span className="cx-clock" aria-hidden="true">
      {curStr.split("").map((digit, i) => {
        const changed = roll && prevStr[i] !== digit;
        return (
          <span key={i} className="cx-dslot">
            {changed && <span key={`p-${prevStr[i]}-${seconds}`} className="cx-dprev">{prevStr[i]}</span>}
            <span key={`c-${digit}-${changed ? seconds : "s"}`} className={changed ? "cx-dcur is-roll" : "cx-dcur"}>{digit}</span>
          </span>
        );
      })}
      <span>{unit}</span>
    </span>
  );
}

/** True when `AnswerParts` itself already displays an active shimmer for this turn (enforces max 1 shimmer per chat). */
export function hasActivePartShimmer(blocks: Block[], view: ChatView, running: boolean): boolean {
  if (!running) return false;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i]!;
    if (b.kind === "tool" && b.status === "running") return true;
    if (b.kind === "thinking" && !b.to && view !== "normal") return true;
  }
  return false;
}

/**
 * Live thinking / working status line below `AnswerParts`:
 * carries the single soft shimmer when no step inside `AnswerParts` is shimmering, and rolls
 * fixed-width tabular digits for elapsed seconds so the line never jitters.
 */
export function WorkStatusLine({
  chatId,
  agent,
  avatarState,
  running,
  label,
  elapsedMs,
  showElapsed = false,
  allowShimmer,
}: {
  chatId: string;
  agent: string;
  avatarState: AvatarState;
  running: boolean;
  label: string;
  elapsedMs?: number;
  showElapsed?: boolean;
  allowShimmer: boolean;
}) {
  const motionActive = useChatMotionActive(chatId);
  const shimmer = running && allowShimmer && motionActive;
  const sec = Math.max(0, Math.round((elapsedMs ?? 0) / 1000));
  const useMin = sec >= 60;
  const num = useMin ? Math.round(sec / 60) : sec;
  const unit = useMin ? " min" : " s";
  return (
    <div className="row work-line">
      <AgentAvatar id={agent} size="xs" state={avatarState} working={running} />
      {shimmer ? <ShimmerLabel text={label} active /> : <span>{label}</span>}
      {showElapsed && (
        <span className="work-elapsed">
          {" · "}
          {motionActive ? <RollingSeconds seconds={num} animate unit={unit} /> : <span className="cx-clock">{workedLabel(elapsedMs ?? 0)}</span>}
        </span>
      )}
      <span className="typing" aria-hidden="true"><i /><i /><i /></span>
    </div>
  );
}

/** Smooth height disclosure via `grid-template-rows`; unmounts content after collapse finishes. */
function Fold({ open, animate, children }: { open: boolean; animate: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const prevOpenRef = useRef(open);
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(open);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (open === wasOpen) return;
    if (open) {
      setMounted(true);
      if (!animate || typeof requestAnimationFrame !== "function") {
        setShown(true);
        return;
      }
      // Start collapsed for 1 frame so opening transitions smoothly from 0fr -> 1fr.
      setShown(false);
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => setShown(true));
      });
      return () => {
        cancelAnimationFrame(raf1);
        cancelAnimationFrame(raf2);
      };
    }
    if (!animate || !hasCssTransition(ref.current)) {
      setShown(false);
      setMounted(false);
      return;
    }
    setShown(false);
    const timer = window.setTimeout(() => setMounted(false), MOTION_MS.enter + 40);
    return () => window.clearTimeout(timer);
  }, [open, animate]);

  if (!mounted) return null;
  const closing = !open;
  return (
    <div
      ref={ref}
      className="cx-fold"
      data-open={shown ? "true" : "false"}
      data-instant={animate ? undefined : "true"}
      aria-hidden={closing || undefined}
      // Keep closing content out of keyboard focus, selection and find-in-page.
      {...(closing ? { inert: true } : {})}
      onTransitionEnd={(e) => {
        if (closing && e.target === ref.current && e.propertyName === "grid-template-rows") setMounted(false);
      }}
    >
      <div className="cx-fold-in">{children}</div>
    </div>
  );
}

/** Whether a part is open. Until the person decides, it follows `start`. */
function useOpen(start: boolean): [boolean, () => void] {
  const [chosen, choose] = useState<boolean | null>(null);
  const open = chosen ?? start;
  return [open, () => choose(!open)];
}

/** The name of a row for the button that opens it, when the row holds a link to a session; else undefined. */
const linkedName = (text: string) => (splitSlugs(text).some((part) => part.slug) ? text : undefined);

/** A row that opens. A link cannot be inside a button: a row with one (`name`) has its button laid under it. */
function Toggle({ className, name, open, toggle, children }: { className: string; name?: string; open: boolean; toggle: () => void; children: ReactNode }) {
  if (!name) return <button type="button" className={className} aria-expanded={open} onClick={toggle}>{children}</button>;
  return (
    <div className={`${className} cx-linked`} data-open={open || undefined}>
      <button type="button" className="cx-over" aria-label={name} aria-expanded={open} onClick={toggle} />
      {children}
    </div>
  );
}

/** A card whose head opens what is under it; without that it is only a line. */
function Card({
  head,
  name,
  open: start = false,
  animateFold = true,
  enter = false,
  children,
}: {
  head: ReactNode;
  name?: string;
  open?: boolean;
  animateFold?: boolean;
  enter?: boolean;
  children?: ReactNode;
}) {
  const [open, toggle] = useOpen(start);
  const cls = enter ? "cx-card cx-part-enter" : "cx-card";
  if (!children) return <div className={cls}><div className="cx-head">{head}</div></div>;
  return (
    <div className={cls}>
      <Toggle className="cx-head" name={name} open={open} toggle={toggle}>{head}<Chevron /></Toggle>
      <Fold open={open} animate={animateFold}>{children}</Fold>
    </div>
  );
}

/** A quiet line that can open. */
function Line({
  icon,
  iconNode,
  text,
  name,
  end,
  open: start = false,
  animateFold = true,
  enter = false,
  children,
}: {
  icon: string;
  iconNode?: ReactNode;
  text: ReactNode;
  name?: string;
  end?: ReactNode;
  open?: boolean;
  animateFold?: boolean;
  enter?: boolean;
  children?: ReactNode;
}) {
  const [open, toggle] = useOpen(start);
  const body = <>{iconNode ?? <Icon d={icon} />}{text}{end}</>;
  const cls = enter ? "cx-steps cx-part-enter" : "cx-steps";
  return (
    <div className={cls}>
      {children
        ? <Toggle className="cx-step" name={name} open={open} toggle={toggle}>{body}<Chevron size={13} /></Toggle>
        : <div className="cx-step">{body}</div>}
      {children && <Fold open={open} animate={animateFold}><div className="cx-inner">{children}</div></Fold>}
    </div>
  );
}

/** Spinning arc while running, smoothly morphing into a checkmark once finished live. */
function StepStateIcon({ status, wasRunning }: { status: ToolStatus; wasRunning: boolean }) {
  const [spinMounted, setSpinMounted] = useState(status === "running");

  useEffect(() => {
    if (status === "running") {
      setSpinMounted(true);
      return;
    }
    if (!spinMounted) return;
    const timer = window.setTimeout(() => setSpinMounted(false), MOTION_MS.base);
    return () => window.clearTimeout(timer);
  }, [status, spinMounted]);

  if (status === "running") {
    return (
      <span className="cx-step-ico" data-state="running" aria-hidden="true">
        <svg className="cx-ico-spin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M21 12a9 9 0 1 1-6.2-8.56" /></svg>
        <svg className="cx-ico-check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={D.done} /></svg>
      </span>
    );
  }
  if (status === "ok" && wasRunning) {
    return (
      <span className="cx-step-ico" data-state="done" aria-hidden="true">
        {spinMounted && <svg className="cx-ico-spin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M21 12a9 9 0 1 1-6.2-8.56" /></svg>}
        <svg className="cx-ico-check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={D.done} /></svg>
      </span>
    );
  }
  return null;
}

function State({ status, tr, time, motionActive, wasRunning = false }: { status: ToolStatus; tr: Tr; time?: string; motionActive?: boolean; wasRunning?: boolean }) {
  if (status === "running") return motionActive ? <StepStateIcon status="running" wasRunning /> : <Dots />;
  if (status === "error") return <span className="cx-bad">{[tr("błąd"), time].filter(Boolean).join(" · ")}</span>;
  return (
    <>
      {motionActive && wasRunning && <StepStateIcon status="ok" wasRunning />}
      {time ? <span className="cx-ok">{time}</span> : null}
    </>
  );
}

/** What a step was about; a step about a session names it with a link. */
const StepText = ({ step, shimmer = false }: { step: QuietStep; shimmer?: boolean }) => (
  <>
    <span className="cx-verb">{shimmer ? <ShimmerLabel text={step.verb} active /> : step.verb}</span>
    {step.what && <span className="cx-what" title={step.what}>{step.kind === "session" ? <SlugText text={step.what} /> : step.what}</span>}
  </>
);

function Quiet({
  part,
  view,
  tr,
  shimmer,
  motionActive,
  enter,
}: {
  part: Extract<AnswerPart, { kind: "quiet" }>;
  view: ChatView;
  tr: Tr;
  shimmer: boolean;
  motionActive: boolean;
  enter: boolean;
}) {
  const { steps, line, running, failed } = part;
  const [first] = steps;
  const icon = D[first.kind];
  const everRanRef = useRef(running);
  if (running) everRanRef.current = true;
  const stepKeysRef = useRef<{ seen: Set<string>; entered: Set<string> } | null>(null);
  if (!stepKeysRef.current) {
    stepKeysRef.current = { seen: new Set(steps.map((s) => s.key)), entered: new Set() };
  } else {
    for (const s of steps) {
      if (!stepKeysRef.current.seen.has(s.key)) {
        stepKeysRef.current.seen.add(s.key);
        if (motionActive && running) stepKeysRef.current.entered.add(s.key);
      }
    }
  }

  if (view === "full") {
    const told = first.output.trim() || (first.kind === "mcp" || first.kind === "other" || first.kind === "denied" ? first.input.trim() : "");
    return (
      <Line
        icon={icon}
        text={<StepText step={first} shimmer={shimmer} />}
        name={first.kind === "session" ? linkedName(`${first.verb} ${first.what}`) : undefined}
        end={first.kind !== "denied" && <State status={first.status} tr={tr} motionActive={motionActive} wasRunning={everRanRef.current} />}
        animateFold={motionActive}
        enter={enter}
      >
        {told && <pre className="cx-out">{told}</pre>}
      </Line>
    );
  }
  const about = steps.some((step) => step.kind === "session");
  const activeStep = running ? steps.findLast((s) => s.status === "running") : undefined;
  const liveIcon = motionActive && (running || (everRanRef.current && failed === 0))
    ? <StepStateIcon status={running ? "running" : "ok"} wasRunning={everRanRef.current} />
    : undefined;
  return (
    <Line
      icon={icon}
      iconNode={liveIcon}
      text={about ? <span><SlugText text={line} /></span> : shimmer ? <ShimmerLabel text={line} active /> : <span>{line}</span>}
      name={about ? linkedName(line) : undefined}
      end={<>{failed > 0 && <span className="cx-bad">{failed > 1 ? tr("błędy: {n}").replace("{n}", String(failed)) : tr("błąd")}</span>}{running && !motionActive && <Dots />}</>}
      animateFold={motionActive}
      enter={enter}
    >
      {steps.map((step) => {
        const isFresh = stepKeysRef.current!.entered.has(step.key);
        return (
          <div key={step.key} className={isFresh ? "cx-step cx-step-enter" : "cx-step"}>
            <StepText step={step} shimmer={shimmer && activeStep?.key === step.key} />
            {step.status === "error" && step.kind !== "denied" && <State status="error" tr={tr} />}
          </div>
        );
      })}
    </Line>
  );
}

function ThinkingLine({
  part,
  tr,
  lang,
  shimmer,
  motionActive,
  enter,
}: {
  part: Extract<AnswerPart, { kind: "thinking" }>;
  tr: Tr;
  lang: string;
  shimmer: boolean;
  motionActive: boolean;
  enter: boolean;
}) {
  const [liveSec, setLiveSec] = useState(() => Math.max(1, Math.floor(part.ms / 1000)));
  useEffect(() => {
    if (!part.running) return;
    setLiveSec(Math.max(1, Math.floor(part.ms / 1000)));
    const id = window.setInterval(() => setLiveSec((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [part.running, part.ms]);

  const time = part.ms >= 1000 ? lasted(part.ms, lang) : "";
  const label = part.running ? tr("Myśli…") : time ? tr("Myślał {t}").replace("{t}", time) : tr("Myślał");
  return (
    <Line
      icon={D.think}
      text={shimmer ? <ShimmerLabel text={label} active /> : <span>{label}</span>}
      end={part.running ? <RollingSeconds seconds={liveSec} animate={motionActive} /> : undefined}
      open
      animateFold={motionActive}
      enter={enter}
    >
      {part.text && <div className="cx-think">{part.text}</div>}
    </Line>
  );
}

function File({
  part,
  chatId,
  turnId,
  root,
  view,
  tr,
  shimmer,
  motionActive,
  liveCounts,
  enter,
}: {
  part: Extract<AnswerPart, { kind: "file" }>;
  view: ChatView;
  tr: Tr;
  shimmer: boolean;
  motionActive: boolean;
  liveCounts: boolean;
  enter: boolean;
} & Pick<AnswerProps, "chatId" | "turnId" | "root">) {
  const { change, status, output } = part;
  const path = within(part.path, root);
  const { rows, more } = useMemo(() => (change ? previewRows(change, view === "full" ? 60 : 8) : { rows: [], more: false }), [change, view]);
  const everRanRef = useRef(status === "running");
  if (status === "running") everRanRef.current = true;
  const animateFold = motionActive && rows.length <= MAX_ANIMATED_DIFF_ROWS;
  const head = (
    <>
      <Icon d={D.edit} />
      {shimmer ? <ShimmerLabel text={path.split(/[\\/]/).filter(Boolean).at(-1) ?? path} active /> : <FileName path={path} kind={change?.kind} from={change?.moved && change.path} tr={tr} />}
      <span className="grow" />
      {change && status !== "error" && <Counts {...change} animate={liveCounts} />}
      <State status={status} tr={tr} motionActive={motionActive} wasRunning={everRanRef.current} />
    </>
  );
  if (status === "error") return <Card head={head} open={view === "full"} animateFold={motionActive} enter={enter}>{output.trim() && <pre className="cx-out">{output}</pre>}</Card>;
  return (
    <Card head={head} open={part.preview} animateFold={animateFold} enter={enter}>
      {rows.length > 0 && (
        <>
          <div className="cx-diff"><div className="cx-lines">{rows.map((row, i) => <DiffLine key={i} row={row} path={path} numbers={[row.now ?? row.old]} />)}</div></div>
          {/* The pane shows what is done; a step that still runs is not there yet. */}
          {more && status === "ok" && <button type="button" className="cx-more" onClick={() => openChanges(chatId, turnId, part.path)}>{tr("Pokaż całość")}</button>}
        </>
      )}
    </Card>
  );
}

function Command({
  part,
  view,
  tr,
  lang,
  shimmer,
  motionActive,
  enter,
}: {
  part: Extract<AnswerPart, { kind: "command" }>;
  view: ChatView;
  tr: Tr;
  lang: string;
  shimmer: boolean;
  motionActive: boolean;
  enter: boolean;
}) {
  const { command, output, status, ms } = part;
  const long = command.includes("\n") || command.length > 90;
  const told = [long ? `$ ${command}` : "", output.replace(/\s+$/, "")].filter(Boolean).join("\n\n");
  const firstLine = command.trim().split("\n")[0] ?? "";
  const everRanRef = useRef(status === "running");
  if (status === "running") everRanRef.current = true;
  const head = (
    <>
      <Icon d={D.shell} />
      <span className="cx-what cx-command" title={shorten(command, 600)}>{shimmer ? <ShimmerLabel text={firstLine} active /> : firstLine}</span>
      <span className="grow" />
      <State status={status} tr={tr} time={lasted(ms, lang)} motionActive={motionActive} wasRunning={everRanRef.current} />
    </>
  );
  return <Card head={head} open={view === "full"} animateFold={motionActive} enter={enter}>{told && <pre className="cx-out">{told}</pre>}</Card>;
}

/** Owner-run "!" shell command card reusing the exact command card look, with live output, exit code, and Stop. */
export const OwnerShellCard = memo(function OwnerShellCard({
  turn,
  chatId,
  onStop,
}: {
  turn: ShellTurn;
  chatId: string;
  onStop?: () => void;
}) {
  const tr = useTr();
  const { lang } = usePrefs();
  const motionActive = useChatMotionActive(chatId);
  const { command, output, status, exitCode, stopped, ms } = turn;
  const long = command.includes("\n") || command.length > 90;
  const trimmedOut = output.replace(/\s+$/, "");
  const told = [long ? `$ ${command}` : "", trimmedOut].filter(Boolean).join("\n\n");
  const firstLine = command.trim().split("\n")[0] ?? "";
  const everRanRef = useRef(status === "running");
  if (status === "running") everRanRef.current = true;
  const duration = ms ? lasted(ms, lang) : "";
  const running = status === "running";
  const statusLabel = stopped
    ? [tr("zatrzymano"), duration].filter(Boolean).join(" · ")
    : exitCode !== null
      ? [tr("kod {code}").replace("{code}", String(exitCode)), duration].filter(Boolean).join(" · ")
      : [tr("błąd"), duration].filter(Boolean).join(" · ");
  const [open, toggle] = useOpen(true);
  const hasBody = Boolean(told);
  const head = (
    <>
      <Icon d={D.shell} />
      <span className="cx-tag">!</span>
      <span className="cx-what cx-command" title={shorten(command, 600)}>
        {running && motionActive ? <ShimmerLabel text={firstLine} active /> : firstLine}
      </span>
      <span className="grow" />
      {running ? (
        <>
          {motionActive ? <StepStateIcon status="running" wasRunning /> : <Dots />}
          {onStop && (
            <button type="button" className="sbtn cx-head-act" onClick={onStop}>
              {tr("Zatrzymaj")}
            </button>
          )}
        </>
      ) : (
        <>
          {status === "ok" && motionActive && everRanRef.current && <StepStateIcon status="ok" wasRunning />}
          <span className={status === "ok" ? "cx-ok" : "cx-bad"}>{statusLabel}</span>
        </>
      )}
    </>
  );
  if (!hasBody) {
    return (
      <div className="cx-card">
        <div className="cx-head">{head}</div>
      </div>
    );
  }
  return (
    <div className="cx-card">
      <Toggle className="cx-head" name={firstLine} open={open} toggle={toggle}>
        {head}
        <Chevron />
      </Toggle>
      <Fold open={open} animate={motionActive}>
        <pre className="cx-out">{told}</pre>
      </Fold>
    </div>
  );
});

function Peer({ part, root, tr, motionActive, enter }: { part: Extract<AnswerPart, { kind: "peer" }>; root: string; tr: Tr; motionActive: boolean; enter: boolean }) {
  const { sent, status, output } = part;
  const who = part.who || tr("inna sesja");
  const head = (
    <>
      <Icon d={D.peer} />
      <span className="muted">{sent ? tr("Do:") : tr("Od:")}</span>
      <span className="cx-name" title={who}><SlugText text={who} /></span>
      <span className="grow" />
      <State status={status} tr={tr} motionActive={motionActive} />
    </>
  );
  return (
    <Card head={head} name={linkedName(`${sent ? tr("Do:") : tr("Od:")} ${who}`)} open animateFold={motionActive} enter={enter}>
      <div className="cx-agent">
        <div className="say"><RichMarkdown text={part.text} root={root} /></div>
        {output.trim() && <pre className="cx-out">{output}</pre>}
      </div>
    </Card>
  );
}

const PLAN = { done: { state: "done", icon: D.done }, running: { state: "now", icon: D.now }, pending: { state: "todo", icon: D.todo } };

function Plan({ steps, tr, enter }: { steps: Extract<AnswerPart, { kind: "plan" }>["steps"]; tr: Tr; enter: boolean }) {
  const done = steps.filter((step) => step.status === "done").length;
  return (
    <div className={enter ? "cx-card cx-part-enter" : "cx-card"}>
      <div className="cx-head"><Icon d={D.plan} /><span className="cx-name">{tr("Plan")}</span><span className="muted">{tr("{done} z {all}").replace("{done}", String(done)).replace("{all}", String(steps.length))}</span></div>
      <ul className="cx-plan">
        {steps.map((step, i) => <li key={i} data-state={PLAN[step.status].state}><Icon d={PLAN[step.status].icon} size={14} width={2} /><span>{step.text}</span></li>)}
      </ul>
    </div>
  );
}

const brandOf = (agent: string) => (/gemini|antigravity|agy/i.test(agent) ? "antigravity" : /codex|gpt/i.test(agent) ? "codex" : "claude");

function SubAgent({ part, view, root, tr, motionActive, enter, ...ids }: { part: Extract<AnswerPart, { kind: "agent" }>; tr: Tr; motionActive: boolean; enter: boolean } & Pick<AnswerProps, "chatId" | "turnId" | "root" | "view">) {
  const { card, children } = part;
  const running = card.status === "running";
  const said = children.some((b) => b.kind === "text" && b.text.trim() === card.result.trim());
  const result = said ? "" : card.result.trim();
  const head = (
    <>
      <AgentAvatar id={brandOf(card.agent)} size="xs" state={mapAvatarState({ status: running ? "running" : "done", working: running })} />
      <span className="cx-name cx-task" title={card.task || undefined}>{card.task || tr("Sub-agent")}</span>
      <span className="muted cx-role">{card.agent}</span>
      {running && card.step && <span className="cx-dir" title={card.step} aria-live="polite">{card.step}</span>}
      <span className="grow" />
      {running ? <Dots /> : card.status === "failed" ? <span className="cx-bad">{tr("błąd")}</span> : <span className="cx-ok">{tr("gotowe")}</span>}
    </>
  );
  const body = children.length > 0 || result;
  return (
    <Card head={head} open={view === "full"} animateFold={motionActive} enter={enter}>
      {body && (
        <div className="cx-agent">
          {children.length > 0 && <AnswerParts {...ids} blocks={children} view={view} root={root} running={running} nested />}
          {result && <div className="say"><RichMarkdown text={shorten(result, 6000)} root={root} /></div>}
        </div>
      )}
    </Card>
  );
}

function compactionText({ state, before, after }: CompactionBlock, tooShort: boolean, tr: Tr, lang: "pl" | "en"): string {
  if (state === "running") return tr("Kondensuję rozmowę…");
  if (state === "failed") return tr(tooShort ? "Rozmowa jest jeszcze za krótka, żeby ją skondensować." : "Nie udało się skondensować rozmowy.");
  if (!before || after === undefined) return tr("Rozmowa skondensowana");
  return tr("Rozmowa skondensowana: {before} → {after} tokenów").replace("{before}", tokenCount(before, lang)).replace("{after}", tokenCount(after, lang));
}

function Changes({
  part,
  chatId,
  turnId,
  root,
  tr,
  enter,
  liveCounts,
}: {
  part: Extract<AnswerPart, { kind: "changes" }>;
  tr: Tr;
  enter: boolean;
  liveCounts: boolean;
} & Pick<AnswerProps, "chatId" | "turnId" | "root">) {
  const { files } = part;
  const title = tr("Zmieniono {n} {w}").replace("{n}", String(files.length)).replace("{w}", plural(files.length, tr("plik"), tr("pliki"), tr("plików")));
  return (
    <div className={enter ? "cx-card cx-part-enter" : "cx-card"}>
      <div className="cx-head">
        <Icon d={D.changes} /><span className="cx-name">{title}</span><Counts {...totals(files)} animate={liveCounts} />
        <span className="grow" />
        <button type="button" className="sbtn" onClick={() => openChanges(chatId, turnId)}>{tr("Pokaż zmiany")}</button>
      </div>
      {files.map((file) => {
        const path = file.moved ?? file.path;
        return (
          <button key={path} type="button" className="cx-sum-row" onClick={() => openChanges(chatId, turnId, path)}>
            <FileName path={within(path, root)} kind={file.kind} from={file.moved && file.path} tr={tr} /><span className="grow" /><Counts {...file} animate={liveCounts} />
          </button>
        );
      })}
    </div>
  );
}

/** At most one moving light sheen is active at a time in one conversation. */
function activeShimmerKey(parts: AnswerPart[], running: boolean, motionActive: boolean): string | null {
  if (!running || !motionActive) return null;
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i]!;
    if (p.kind === "thinking" && p.running) return p.key;
    if (p.kind === "quiet" && p.running) return p.key;
    if ((p.kind === "command" || p.kind === "file") && p.status === "running") return p.key;
    if (p.kind === "picture" && p.drawing) return p.key;
  }
  return null;
}

/** What the agent said and did, in the order in which it happened. */
export const AnswerParts = memo(function AnswerParts({ chatId, turnId, blocks, view, root, running, noText, nested, at, stale = false }: AnswerProps) {
  const tr = useTr();
  const { lang } = usePrefs();
  const motionActive = useChatMotionActive(chatId);
  const parentCardEnv = useChatCardEnv();
  const parts = useMemo(() => answerParts(blocks, { view, root, running, tr, noText, nested }), [blocks, view, root, running, tr, noText, nested]);
  const tooShort = blocks.some((b) => b.kind === "text" && b.text.trim() === TOO_SHORT);
  const ids = { chatId, turnId };

  // Record keys present on mount and lock which later parts entered with motion so hiding/showing a tile
  // or minimizing/restoring the window never toggles `cx-part-enter` back on or remounts parts.
  const turnKey = `${chatId}:${turnId}`;
  const mountRef = useRef<{ turnKey: string; seen: Set<string>; entered: Set<string>; wasRunning: boolean } | null>(null);
  if (!mountRef.current || mountRef.current.turnKey !== turnKey) {
    mountRef.current = { turnKey, seen: new Set(parts.map((p) => p.key)), entered: new Set(), wasRunning: running };
  } else {
    if (running) mountRef.current.wasRunning = true;
    for (const p of parts) {
      if (!mountRef.current.seen.has(p.key)) {
        mountRef.current.seen.add(p.key);
        if (motionActive && mountRef.current.wasRunning) mountRef.current.entered.add(p.key);
      }
    }
  }

  const cardEnv = useMemo(
    () => ({
      ...parentCardEnv,
      threadId: chatId,
      turnId,
      root,
      stale: stale || parentCardEnv.stale,
      streaming: running,
      animate: motionActive && mountRef.current!.wasRunning,
    }),
    [parentCardEnv, chatId, turnId, root, stale, running, motionActive],
  );

  const shimmerKey = activeShimmerKey(parts, running, motionActive);
  const lastTextKey = running && motionActive ? parts.findLast((p) => p.kind === "text")?.key ?? null : null;
  const isFreshPart = (key: string) => mountRef.current!.entered.has(key);

  const draw = (part: AnswerPart): ReactNode => {
    const enter = isFreshPart(part.key);
    const shimmer = part.key === shimmerKey;
    switch (part.kind) {
      case "text":
        return tooShort && part.text.trim() === TOO_SHORT
          ? null
          : <div className="say"><RichMarkdown text={part.text} root={root} streaming={part.key === lastTextKey} /></div>;
      case "thinking":
        return <ThinkingLine part={part} tr={tr} lang={lang} shimmer={shimmer} motionActive={motionActive} enter={enter} />;
      case "quiet":
        return <Quiet part={part} view={view} tr={tr} shimmer={shimmer} motionActive={motionActive} enter={enter} />;
      case "file":
        return <File part={part} {...ids} root={root} view={view} tr={tr} shimmer={shimmer} motionActive={motionActive} liveCounts={motionActive && running} enter={enter} />;
      case "command":
        return <Command part={part} view={view} tr={tr} lang={lang} shimmer={shimmer} motionActive={motionActive} enter={enter} />;
      case "picture":
        return <PictureCard part={part} tr={tr} enter={enter} label={shimmer ? <ShimmerLabel text={tr("Rysuje obrazek")} active /> : <><span>{tr("Rysuje obrazek")}</span><Dots /></>} />;
      case "plan":
        return <Plan steps={part.steps} tr={tr} enter={enter} />;
      case "agent":
        return <SubAgent part={part} {...ids} root={root} view={view} tr={tr} motionActive={motionActive} enter={enter} />;
      case "peer":
        return <Peer part={part} root={root} tr={tr} motionActive={motionActive} enter={enter} />;
      case "compaction":
        return <div role="status"><Line icon={D.condense} text={<span>{compactionText(part.block, tooShort, tr, lang)}</span>} end={part.block.state === "running" && <Dots />} animateFold={motionActive} enter={enter} /></div>;
      case "changes":
        return <Changes part={part} {...ids} root={root} tr={tr} enter={enter} liveCounts={motionActive && mountRef.current!.wasRunning} />;
      case "answers": {
        const at = new Date(part.at);
        const time = part.at ? `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}` : "";
        return (
          <div className={enter ? "cx-answers cx-part-enter" : "cx-answers"} role="group" aria-label={tr("Twoje odpowiedzi")}>
            <span className="muted">{tr("Odpowiedziane")} {time}</span>
            {part.items.map((item, n) => <div key={n}><span className="muted">{item.label}:</span> <b>{item.answer || tr("bez odpowiedzi")}</b></div>)}
          </div>
        );
      }
    }
  };
  // The key of a part stays, so that what is open stays open while the answer grows.
  const shown = (
    <ChatCardProvider value={cardEnv}>
      <div className="cx-parts">{parts.map((part) => <Fragment key={part.key}>{draw(part)}</Fragment>)}</div>
    </ChatCardProvider>
  );
  // The steps of a sub-agent are of the time of the whole answer.
  return nested ? shown : <MentionedAt.Provider value={at ?? Number.POSITIVE_INFINITY}>{shown}</MentionedAt.Provider>;
});
