import { Fragment, memo, useMemo, useState, type ReactNode } from "react";
import { mapAvatarState } from "@desk2/protocol";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useTr } from "@/dc/useTr";
import { answerParts, lasted, plural, previewRows, totals, within, type AnswerPart, type ChatView, type QuietStep } from "@/lib/answerParts";
import type { Block, CompactionBlock, ToolStatus } from "@/lib/chatModel";
import { openChanges } from "@/lib/chatView";
import { splitSlugs } from "@/lib/sessionLinks";
import { tokenCount } from "@/lib/contextReport";
import { usePrefs } from "@/state/prefs";
import { Counts, DiffLine, FileName } from "./DiffLines";
import { Chevron, D, Icon } from "./icons";
import { RichMarkdown } from "./RichMarkdown";
import { MentionedAt, SlugText } from "./SessionLink";
import "./parts.css";

/** What Claude says when there is nothing to condense yet. */
export const TOO_SHORT = "Not enough messages to compact.";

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
}

type Tr = (text: string) => string;
const Dots = () => <span className="typing" aria-hidden="true"><i /><i /><i /></span>;
const shorten = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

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
function Card({ head, name, open: start = false, children }: { head: ReactNode; name?: string; open?: boolean; children?: ReactNode }) {
  const [open, toggle] = useOpen(start);
  if (!children) return <div className="cx-card"><div className="cx-head">{head}</div></div>;
  return (
    <div className="cx-card">
      <Toggle className="cx-head" name={name} open={open} toggle={toggle}>{head}<Chevron /></Toggle>
      {open && children}
    </div>
  );
}

/** A quiet line that can open. */
function Line({ icon, text, name, end, open: start = false, children }: { icon: string; text: ReactNode; name?: string; end?: ReactNode; open?: boolean; children?: ReactNode }) {
  const [open, toggle] = useOpen(start);
  const body = <><Icon d={icon} />{text}{end}</>;
  return (
    <div className="cx-steps">
      {children
        ? <Toggle className="cx-step" name={name} open={open} toggle={toggle}>{body}<Chevron size={13} /></Toggle>
        : <div className="cx-step">{body}</div>}
      {open && children && <div className="cx-inner">{children}</div>}
    </div>
  );
}

function State({ status, tr, time }: { status: ToolStatus; tr: Tr; time?: string }) {
  if (status === "running") return <Dots />;
  if (status === "error") return <span className="cx-bad">{[tr("błąd"), time].filter(Boolean).join(" · ")}</span>;
  return time ? <span className="cx-ok">{time}</span> : null;
}

/** What a step was about; a step about a session names it with a link. */
const StepText = ({ step }: { step: QuietStep }) => <><span className="cx-verb">{step.verb}</span>{step.what && <span className="cx-what" title={step.what}>{step.kind === "session" ? <SlugText text={step.what} /> : step.what}</span>}</>;

function Quiet({ part, view, tr }: { part: Extract<AnswerPart, { kind: "quiet" }>; view: ChatView; tr: Tr }) {
  const { steps, line, running, failed } = part;
  const [first] = steps;
  const icon = D[first.kind];
  if (view === "full") {
    const told = first.output.trim() || (first.kind === "mcp" || first.kind === "other" || first.kind === "denied" ? first.input.trim() : "");
    return (
      <Line icon={icon} text={<StepText step={first} />} name={first.kind === "session" ? linkedName(`${first.verb} ${first.what}`) : undefined} end={first.kind !== "denied" && <State status={first.status} tr={tr} />}>
        {told && <pre className="cx-out">{told}</pre>}
      </Line>
    );
  }
  const about = steps.some((step) => step.kind === "session");
  return (
    <Line
      icon={icon}
      text={<span>{about ? <SlugText text={line} /> : line}</span>}
      name={about ? linkedName(line) : undefined}
      end={<>{failed > 0 && <span className="cx-bad">{failed > 1 ? tr("błędy: {n}").replace("{n}", String(failed)) : tr("błąd")}</span>}{running && <Dots />}</>}
    >
      {steps.map((step) => (
        <div key={step.key} className="cx-step"><StepText step={step} />{step.status === "error" && step.kind !== "denied" && <State status="error" tr={tr} />}</div>
      ))}
    </Line>
  );
}

function File({ part, chatId, turnId, root, view, tr }: { part: Extract<AnswerPart, { kind: "file" }>; view: ChatView; tr: Tr } & Pick<AnswerProps, "chatId" | "turnId" | "root">) {
  const { change, status, output } = part;
  const path = within(part.path, root);
  const { rows, more } = useMemo(() => (change ? previewRows(change, view === "full" ? 60 : 8) : { rows: [], more: false }), [change, view]);
  const head = (
    <>
      <Icon d={D.edit} />
      <FileName path={path} kind={change?.kind} from={change?.moved && change.path} tr={tr} />
      <span className="grow" />
      {change && status !== "error" && <Counts {...change} />}
      <State status={status} tr={tr} />
    </>
  );
  if (status === "error") return <Card head={head} open={view === "full"}>{output.trim() && <pre className="cx-out">{output}</pre>}</Card>;
  return (
    <Card head={head} open={part.preview}>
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

function Command({ part, view, tr, lang }: { part: Extract<AnswerPart, { kind: "command" }>; view: ChatView; tr: Tr; lang: string }) {
  const { command, output, status, ms } = part;
  const long = command.includes("\n") || command.length > 90;
  const told = [long ? `$ ${command}` : "", output.replace(/\s+$/, "")].filter(Boolean).join("\n\n");
  const head = (
    <>
      <Icon d={D.shell} />
      <span className="cx-what cx-command" title={shorten(command, 600)}>{command.trim().split("\n")[0]}</span>
      <span className="grow" />
      <State status={status} tr={tr} time={lasted(ms, lang)} />
    </>
  );
  return <Card head={head} open={view === "full"}>{told && <pre className="cx-out">{told}</pre>}</Card>;
}

function Peer({ part, root, tr }: { part: Extract<AnswerPart, { kind: "peer" }>; root: string; tr: Tr }) {
  const { sent, status, output } = part;
  const who = part.who || tr("inna sesja");
  const head = (
    <>
      <Icon d={D.peer} />
      <span className="muted">{sent ? tr("Do:") : tr("Od:")}</span>
      <span className="cx-name" title={who}><SlugText text={who} /></span>
      <span className="grow" />
      <State status={status} tr={tr} />
    </>
  );
  return (
    <Card head={head} name={linkedName(`${sent ? tr("Do:") : tr("Od:")} ${who}`)} open>
      <div className="cx-agent">
        <div className="say"><RichMarkdown text={part.text} root={root} /></div>
        {output.trim() && <pre className="cx-out">{output}</pre>}
      </div>
    </Card>
  );
}

const PLAN = { done: { state: "done", icon: D.done }, running: { state: "now", icon: D.now }, pending: { state: "todo", icon: D.todo } };

function Plan({ steps, tr }: { steps: Extract<AnswerPart, { kind: "plan" }>["steps"]; tr: Tr }) {
  const done = steps.filter((step) => step.status === "done").length;
  return (
    <div className="cx-card">
      <div className="cx-head"><Icon d={D.plan} /><span className="cx-name">{tr("Plan")}</span><span className="muted">{tr("{done} z {all}").replace("{done}", String(done)).replace("{all}", String(steps.length))}</span></div>
      <ul className="cx-plan">
        {steps.map((step, i) => <li key={i} data-state={PLAN[step.status].state}><Icon d={PLAN[step.status].icon} size={14} width={2} /><span>{step.text}</span></li>)}
      </ul>
    </div>
  );
}

const brandOf = (agent: string) => (/gemini|antigravity|agy/i.test(agent) ? "antigravity" : /codex|gpt/i.test(agent) ? "codex" : "claude");

function SubAgent({ part, view, root, tr, ...ids }: { part: Extract<AnswerPart, { kind: "agent" }>; tr: Tr } & Pick<AnswerProps, "chatId" | "turnId" | "root" | "view">) {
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
    <Card head={head} open={view === "full"}>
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

function Changes({ part, chatId, turnId, root, tr }: { part: Extract<AnswerPart, { kind: "changes" }>; tr: Tr } & Pick<AnswerProps, "chatId" | "turnId" | "root">) {
  const { files } = part;
  const title = tr("Zmieniono {n} {w}").replace("{n}", String(files.length)).replace("{w}", plural(files.length, tr("plik"), tr("pliki"), tr("plików")));
  return (
    <div className="cx-card">
      <div className="cx-head">
        <Icon d={D.changes} /><span className="cx-name">{title}</span><Counts {...totals(files)} />
        <span className="grow" />
        <button type="button" className="sbtn" onClick={() => openChanges(chatId, turnId)}>{tr("Pokaż zmiany")}</button>
      </div>
      {files.map((file) => {
        const path = file.moved ?? file.path;
        return (
          <button key={path} type="button" className="cx-sum-row" onClick={() => openChanges(chatId, turnId, path)}>
            <FileName path={within(path, root)} kind={file.kind} from={file.moved && file.path} tr={tr} /><span className="grow" /><Counts {...file} />
          </button>
        );
      })}
    </div>
  );
}

/** What the agent said and did, in the order in which it happened. */
export const AnswerParts = memo(function AnswerParts({ chatId, turnId, blocks, view, root, running, noText, nested, at }: AnswerProps) {
  const tr = useTr();
  const { lang } = usePrefs();
  const parts = useMemo(() => answerParts(blocks, { view, root, running, tr, noText, nested }), [blocks, view, root, running, tr, noText, nested]);
  const tooShort = blocks.some((b) => b.kind === "text" && b.text.trim() === TOO_SHORT);
  const ids = { chatId, turnId };
  const draw = (part: AnswerPart): ReactNode => {
    switch (part.kind) {
      case "text":
        return tooShort && part.text.trim() === TOO_SHORT ? null : <div className="say"><RichMarkdown text={part.text} root={root} /></div>;
      case "thinking": {
        const time = part.ms >= 1000 ? lasted(part.ms, lang) : "";
        const text = part.running ? tr("Myśli…") : time ? tr("Myślał {t}").replace("{t}", time) : tr("Myślał");
        return <Line icon={D.think} text={text} open>{part.text && <div className="cx-think">{part.text}</div>}</Line>;
      }
      case "quiet": return <Quiet part={part} view={view} tr={tr} />;
      case "file": return <File part={part} {...ids} root={root} view={view} tr={tr} />;
      case "command": return <Command part={part} view={view} tr={tr} lang={lang} />;
      case "plan": return <Plan steps={part.steps} tr={tr} />;
      case "agent": return <SubAgent part={part} {...ids} root={root} view={view} tr={tr} />;
      case "peer": return <Peer part={part} root={root} tr={tr} />;
      case "compaction":
        return <div role="status"><Line icon={D.condense} text={<span>{compactionText(part.block, tooShort, tr, lang)}</span>} end={part.block.state === "running" && <Dots />} /></div>;
      case "changes": return <Changes part={part} {...ids} root={root} tr={tr} />;
      case "answers": {
        const at = new Date(part.at);
        const time = part.at ? `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}` : "";
        return (
          <div className="cx-answers" role="group" aria-label={tr("Twoje odpowiedzi")}>
            <span className="muted">{tr("Odpowiedziane")} {time}</span>
            {part.items.map((item, n) => <div key={n}><span className="muted">{item.label}:</span> <b>{item.answer || tr("bez odpowiedzi")}</b></div>)}
          </div>
        );
      }
    }
  };
  // The key of a part stays, so that what is open stays open while the answer grows.
  const shown = <div className="cx-parts">{parts.map((part) => <Fragment key={part.key}>{draw(part)}</Fragment>)}</div>;
  // The steps of a sub-agent are of the time of the whole answer.
  return nested ? shown : <MentionedAt.Provider value={at ?? Number.POSITIVE_INFINITY}>{shown}</MentionedAt.Provider>;
});
