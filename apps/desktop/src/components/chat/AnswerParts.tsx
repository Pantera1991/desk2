import { Fragment, memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AvatarState } from "@desk2/protocol";
import { AgentAvatar } from "@/components/AgentAvatar";
import { CondensedBar } from "@/components/kit/work/CondensedBar";
import { HelperGroup } from "@/components/kit/work/HelperGroup";
import { PlanRail } from "@/components/kit/work/PlanRail";
import { WorkTrail, type TrailStep } from "@/components/kit/work/WorkTrail";
import { useTr } from "@/dc/useTr";
import { answerParts, lasted, plural, previewRows, totals, within, type AnswerPart, type ChatView, type QuietStep } from "@/lib/answerParts";
import { MOTION_MS, useChatMotionActive } from "@/lib/chatMotion";
import { workedLabel, type Block, type ShellTurn, type ToolStatus } from "@/lib/chatModel";
import { openChanges } from "@/lib/chatView";
import { usePrefs } from "@/state/prefs";
import { Counts, DiffLine, FileName } from "./DiffLines";
import { Fold, linkedName, Toggle, useOpen } from "./fold";
import { HelperWindow, HelperWork } from "./HelperDialog";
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
  /** Whose answer it is, for the row of its helpers. */
  agent?: string;
  agentName?: string;
}

type Tr = (text: string) => string;
const shorten = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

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

/**
 * Live thinking / working status line below `AnswerParts`:
 * the face of the agent and the mark beside its words move while it works, and fixed-width tabular digits
 * roll for elapsed seconds so the line never jitters.
 */
export function WorkStatusLine({
  chatId,
  agent,
  avatarState,
  running,
  label,
  elapsedMs,
  showElapsed = false,
}: {
  chatId: string;
  agent: string;
  avatarState: AvatarState;
  running: boolean;
  label: string;
  elapsedMs?: number;
  showElapsed?: boolean;
}) {
  const motionActive = useChatMotionActive(chatId);
  const sec = Math.max(0, Math.round((elapsedMs ?? 0) / 1000));
  const useMin = sec >= 60;
  const num = useMin ? Math.round(sec / 60) : sec;
  const unit = useMin ? " min" : " s";
  return (
    <div className="row work-line">
      <AgentAvatar id={agent} size="xs" state={avatarState} working={running} />
      <span>{label}</span>
      {showElapsed && (
        <span className="work-elapsed">
          {" · "}
          {motionActive ? <RollingSeconds seconds={num} animate unit={unit} /> : <span className="cx-clock">{workedLabel(elapsedMs ?? 0)}</span>}
        </span>
      )}
      {running && <span className="typing" aria-hidden="true" />}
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

/** The state of a tool in the head of its card: a sign and a word. */
const Pill = ({ sign, bad, children }: { sign?: ReactNode; bad?: boolean; children: ReactNode }) => (
  <span className={bad ? "cx-bad" : "cx-ok"}>{sign || <Icon d={bad ? D.failed : D.passed} size={14} />}{children}</span>
);

function State({ status, tr, time, motionActive, wasRunning = false }: { status: ToolStatus; tr: Tr; time?: string; motionActive?: boolean; wasRunning?: boolean }) {
  if (status === "running") return <Pill sign={<StepStateIcon status="running" wasRunning />}>{tr("pracuje")}</Pill>;
  if (status === "error") return <Pill bad>{[tr("błąd"), time].filter(Boolean).join(" · ")}</Pill>;
  return (
    <>
      {time ? <Pill sign={motionActive && wasRunning && <StepStateIcon status="ok" wasRunning />}>{time}</Pill> : motionActive && wasRunning && <StepStateIcon status="ok" wasRunning />}
    </>
  );
}

/** What a step was about; a step about a session names it with a link. */
const StepText = ({ step }: { step: QuietStep }) => (
  <>
    <span className="cx-verb">{step.verb}</span>
    {step.what && <span className="cx-what" title={step.what}>{step.kind === "session" ? <SlugText text={step.what} /> : step.what}</span>}
  </>
);

/** Steps of one kind that came one after another are one step of the trail, with what each of them was about. */
function trailSteps(steps: QuietStep[]): TrailStep[] {
  const out: (TrailStep & { verb: string; sources: string[] })[] = [];
  for (const step of steps) {
    // Without a consent nothing was done, which is no error.
    const state = step.status === "running" ? "run" : step.status === "error" && step.kind !== "denied" ? "bad" : "done";
    const last = out.at(-1);
    const named = step.kind === "session" && step.what;
    if (!named && last && last.verb === step.verb && last.kind === step.kind && last.state === state && step.what) last.sources.push(step.what);
    else out.push({ key: step.key, kind: step.kind, state, verb: step.verb, text: named ? <StepText step={step} /> : step.verb, sources: !named && step.what ? [step.what] : [] });
  }
  return out;
}

function Quiet({ part, view, tr, motionActive }: { part: Extract<AnswerPart, { kind: "quiet" }>; view: ChatView; tr: Tr; motionActive: boolean }) {
  const { steps, line, running, failed } = part;
  const [first] = steps;
  const everRanRef = useRef(running);
  if (running) everRanRef.current = true;

  if (view === "full") {
    const told = first.output.trim() || (first.kind === "mcp" || first.kind === "other" || first.kind === "denied" ? first.input.trim() : "");
    return (
      <WorkTrail
        icon={first.kind}
        title={<StepText step={first} />}
        name={first.kind === "session" ? linkedName(`${first.verb} ${first.what}`) : undefined}
        end={first.kind !== "denied" && <State status={first.status} tr={tr} motionActive={motionActive} wasRunning={everRanRef.current} />}
        animate={motionActive}
      >
        {told && <pre className="cx-out">{told}</pre>}
      </WorkTrail>
    );
  }
  const about = steps.some((step) => step.kind === "session");
  return (
    <WorkTrail
      icon={first.kind}
      sign={running ? <StepStateIcon status="running" wasRunning /> : motionActive && everRanRef.current && !failed ? <StepStateIcon status="ok" wasRunning /> : undefined}
      title={about ? <span><SlugText text={line} /></span> : <span>{line}</span>}
      name={about ? linkedName(line) : undefined}
      end={failed > 0 && <span className="kw-bad">{failed > 1 ? tr("błędy: {n}").replace("{n}", String(failed)) : tr("błąd")}</span>}
      steps={trailSteps(steps)}
      animate={motionActive}
    />
  );
}

function Thinking({ part, tr, lang, motionActive }: { part: Extract<AnswerPart, { kind: "thinking" }>; tr: Tr; lang: string; motionActive: boolean }) {
  const [liveSec, setLiveSec] = useState(() => Math.max(1, Math.floor(part.ms / 1000)));
  useEffect(() => {
    if (!part.running) return;
    setLiveSec(Math.max(1, Math.floor(part.ms / 1000)));
    const id = window.setInterval(() => setLiveSec((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [part.running, part.ms]);

  const time = part.ms >= 1000 ? lasted(part.ms, lang) : "";
  return (
    <WorkTrail
      title={<span>{part.running ? tr("Myśli…") : time ? tr("Myślał {t}").replace("{t}", time) : tr("Myślał")}</span>}
      end={part.running && <RollingSeconds seconds={liveSec} animate={motionActive} />}
      steps={part.text ? [{ key: "said", kind: "think", state: part.running ? "run" : "done", text: part.text }] : []}
      defaultOpen
      animate={motionActive}
    />
  );
}

function File({
  part,
  chatId,
  turnId,
  root,
  view,
  tr,
  motionActive,
  liveCounts,
  enter,
}: {
  part: Extract<AnswerPart, { kind: "file" }>;
  view: ChatView;
  tr: Tr;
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
      <FileName path={path} kind={change?.kind} from={change?.moved && change.path} tr={tr} />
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
  motionActive,
  enter,
}: {
  part: Extract<AnswerPart, { kind: "command" }>;
  view: ChatView;
  tr: Tr;
  lang: string;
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
      <span className="cx-what cx-command" title={shorten(command, 600)}>{firstLine}</span>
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
        {firstLine}
      </span>
      <span className="grow" />
      {running ? (
        <>
          <Pill sign={<StepStateIcon status="running" wasRunning />}>{tr("pracuje")}</Pill>
          {onStop && (
            <button type="button" className="sbtn cx-head-act" onClick={onStop}>
              {tr("Zatrzymaj")}
            </button>
          )}
        </>
      ) : (
        <Pill bad={status !== "ok"} sign={status === "ok" && motionActive && everRanRef.current && <StepStateIcon status="ok" wasRunning />}>{statusLabel}</Pill>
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

const brandOf = (agent: string) => (/gemini|antigravity|agy/i.test(agent) ? "antigravity" : /codex|gpt/i.test(agent) ? "codex" : "claude");

/** Up to so many helpers are seen from the start; a longer row is opened by the person. */
const HELPERS_OPEN = 4;

/** Everyone the agent called to help at that moment. Their work opens in a window, and in the full view it is right there. */
function Helpers({ parts, lead, leadAvatar, view, root, motionActive, ...ids }: { parts: HelperPart[]; lead: string; leadAvatar: string; motionActive: boolean } & Pick<AnswerProps, "chatId" | "turnId" | "root" | "view">) {
  const [shown, show] = useState<string | null>(null);
  const workOf = (id: string) => {
    const part = parts.find((p) => p.card.id === id);
    return part && { turnId: ids.turnId, children: part.children, card: part.card };
  };
  const full = view === "full";
  return (
    <>
      <HelperGroup
        lead={lead}
        leadAvatar={leadAvatar}
        helpers={parts.map(({ card }) => ({ id: card.id, avatar: brandOf(card.agent), name: card.agent, task: card.task, step: card.step, status: card.status }))}
        defaultOpen={full || parts.length <= HELPERS_OPEN}
        animate={motionActive}
        onOpen={show}
        detail={full ? (id) => <HelperWork chatId={ids.chatId} root={root} work={workOf(id)!} /> : undefined}
      />
      {shown && <HelperWindow chatId={ids.chatId} root={root} work={workOf(shown) ?? null} onClose={() => show(null)} />}
    </>
  );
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

type HelperPart = Extract<AnswerPart, { kind: "agent" }>;
type ShownPart = Exclude<AnswerPart, HelperPart> | { kind: "helpers"; key: string; parts: HelperPart[] };

/** Helpers called one after another are one group, under the key of the first, so that the group stays when one more comes. */
function together(parts: AnswerPart[]): ShownPart[] {
  const out: ShownPart[] = [];
  for (const part of parts) {
    const last = out.at(-1);
    if (part.kind !== "agent") out.push(part);
    else if (last?.kind === "helpers") last.parts.push(part);
    else out.push({ kind: "helpers", key: part.key, parts: [part] });
  }
  return out;
}

const KIT = new Set<ShownPart["kind"]>(["thinking", "quiet", "plan", "helpers", "compaction"]);

/** What the agent said and did, in the order in which it happened. */
export const AnswerParts = memo(function AnswerParts({ chatId, turnId, blocks, view, root, running, noText, nested, at, stale = false, agent = "claude", agentName }: AnswerProps) {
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

  const lastTextKey = running && motionActive ? parts.findLast((p) => p.kind === "text")?.key ?? null : null;

  const draw = (part: ShownPart, enter: boolean): ReactNode => {
    switch (part.kind) {
      case "text":
        return tooShort && part.text.trim() === TOO_SHORT
          ? null
          : <div className="say"><RichMarkdown text={part.text} root={root} streaming={part.key === lastTextKey} /></div>;
      case "thinking":
        return <Thinking part={part} tr={tr} lang={lang} motionActive={motionActive} />;
      case "quiet":
        return <Quiet part={part} view={view} tr={tr} motionActive={motionActive} />;
      case "file":
        return <File part={part} {...ids} root={root} view={view} tr={tr} motionActive={motionActive} liveCounts={motionActive && running} enter={enter} />;
      case "command":
        return <Command part={part} view={view} tr={tr} lang={lang} motionActive={motionActive} enter={enter} />;
      case "picture":
        return <PictureCard part={part} tr={tr} enter={enter} label={<><span>{tr("Rysuje obrazek")}</span><StepStateIcon status="running" wasRunning /></>} />;
      case "plan":
        return <PlanRail steps={part.steps} />;
      case "helpers":
        return <Helpers parts={part.parts} lead={agentName || tr("Agent")} leadAvatar={agent} {...ids} root={root} view={view} motionActive={motionActive} />;
      case "peer":
        return <Peer part={part} root={root} tr={tr} motionActive={motionActive} enter={enter} />;
      case "compaction":
        return <CondensedBar block={part.block} reason={tooShort ? tr("Rozmowa jest jeszcze za krótka, żeby ją skondensować.") : undefined} />;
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
      <div className="cx-parts">
        {together(parts).map((part) => {
          const enter = mountRef.current!.entered.has(part.key);
          // A part of the kit is not told that it is new: the place around it comes in.
          return KIT.has(part.kind) ? <div key={part.key} className={enter ? "cx-part-enter" : undefined}>{draw(part, enter)}</div> : <Fragment key={part.key}>{draw(part, enter)}</Fragment>;
        })}
      </div>
    </ChatCardProvider>
  );
  // The steps of a sub-agent are of the time of the whole answer.
  return nested ? shown : <MentionedAt.Provider value={at ?? Number.POSITIVE_INFINITY}>{shown}</MentionedAt.Provider>;
});
