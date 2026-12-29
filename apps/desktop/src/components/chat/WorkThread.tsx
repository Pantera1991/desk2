import { useMemo, type ReactNode } from "react";
import { EverySecond } from "@/components/EverySecond";
import { WorkTrail, type TrailItem, type TrailStep } from "@/components/kit/work/WorkTrail";
import { useTr } from "@/dc/useTr";
import { lasted, plural, previewRows, quietLine, within, workLine, type AnswerPart, type ChatView, type QuietStep, type WorkPart } from "@/lib/answerParts";
import type { ToolStatus } from "@/lib/chatModel";
import { openChanges } from "@/lib/chatView";
import { quietNow, runClock } from "@/lib/composerLight";
import { usePrefs } from "@/state/prefs";
import { Counts, DiffLine, FileName } from "./DiffLines";
import { linkedName } from "./fold";
import { SlugText } from "./SessionLink";

/** Very large file previews open and close immediately so huge diffs never stutter height layout. */
const MAX_ANIMATED_DIFF_ROWS = 24;

type Tr = (text: string) => string;
type FilePart = Extract<AnswerPart, { kind: "file" }>;
type CommandPart = Extract<AnswerPart, { kind: "command" }>;
type State = TrailStep["state"];

const shorten = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);
/** A step of an answer that was stopped never ends; nobody works on it any more. */
const stateOf = (status: ToolStatus, running: boolean): State => (status === "error" ? "bad" : status === "running" && running ? "run" : "done");

const LOOKS = new Set<QuietStep["kind"]>(["read", "search", "list", "git"]);
/** "Przeczytał 3 pliki", "Przeszukał kod"; for the rest its own verb, with the names on the chips. */
const wordsOf = (steps: QuietStep[], tr: Tr) => (LOOKS.has(steps[0].kind) && steps[0].what ? quietLine(steps, tr) : steps[0].verb);

/** Steps of one kind that came one after another are one step of the thread, with what each of them was about. */
function quietSteps(steps: QuietStep[], { tr, view, running }: { tr: Tr; view: ChatView; running: boolean }): TrailStep[] {
  const out: (TrailStep & { verb: string; sources: string[]; of: QuietStep[] })[] = [];
  for (const step of steps) {
    // Without a consent nothing was done, which is no error.
    const state = step.kind === "denied" ? "done" : stateOf(step.status, running);
    const last = out.at(-1);
    const named = step.kind === "session" && step.what;
    // Every step by itself in the full view, with what it got.
    const told = view === "full" ? step.output.trim() || (step.kind === "mcp" || step.kind === "other" || step.kind === "denied" ? step.input.trim() : "") : "";
    if (view !== "full" && !named && last && last.verb === step.verb && last.kind === step.kind && last.state === state && step.what) {
      last.sources.push(step.what);
      last.of.push(step);
      if (state !== "run") last.text = wordsOf(last.of, tr);
      continue;
    }
    const verb = state === "run" ? quietNow(step.kind, tr) : view === "full" ? step.verb : wordsOf([step], tr);
    out.push({
      key: step.key, kind: step.kind, state, verb: step.verb, of: [step],
      text: named ? <><span className="cx-verb">{step.verb}</span> <SlugText text={step.what} /></> : verb,
      sources: !told && !named && step.what ? [step.what] : [],
      items: told ? [{ key: step.key, name: step.what || step.verb, face: <span className="kw-line">{(!named && step.what) || tr("Wynik")}</span>, detail: <pre className="cx-out">{told}</pre> }] : undefined,
    });
  }
  return out;
}

interface Place { chatId: string; turnId: string; root: string; view: ChatView; running: boolean; tr: Tr; lang: string; motion: boolean }

function FileLines({ part, chatId, turnId, root, view, tr }: { part: FilePart } & Place) {
  const { change, status } = part;
  const path = within(part.path, root);
  const { rows, more } = useMemo(() => (change ? previewRows(change, view === "full" ? 60 : 8) : { rows: [], more: false }), [change, view]);
  return (
    <>
      <div className="cx-diff"><div className="cx-lines">{rows.map((row, i) => <DiffLine key={i} row={row} path={path} numbers={[row.now ?? row.old]} />)}</div></div>
      {/* The pane shows what is done; a step that still runs is not there yet. */}
      {more && status === "ok" && <button type="button" className="cx-more" onClick={() => openChanges(chatId, turnId, part.path)}>{tr("Pokaż całość")}</button>}
    </>
  );
}

function fileItem(part: FilePart, place: Place): TrailItem {
  const { change, status, output } = part;
  const path = within(part.path, place.root);
  const failed = status === "error";
  const lines = !failed && !!change?.hunks.length;
  return {
    key: part.key, name: path,
    face: <><FileName path={path} kind={change?.kind} from={change?.moved && change.path} tr={place.tr} />{change && !failed && <Counts {...change} animate={place.motion && place.running} />}</>,
    detail: failed ? output.trim() && <pre className="cx-out">{output}</pre> : lines && <FileLines part={part} {...place} />,
    open: place.view === "full" && change?.kind !== "delete",
    instant: lines && previewRows(change, place.view === "full" ? 60 : 8).rows.length > MAX_ANIMATED_DIFF_ROWS,
  };
}

function commandItem({ key, command, output }: CommandPart, view: ChatView): TrailItem {
  const long = command.includes("\n") || command.length > 90;
  const told = [long ? `$ ${command}` : "", output.replace(/\s+$/, "")].filter(Boolean).join("\n\n");
  return {
    key, name: shorten(command, 600), open: view === "full",
    face: <span className="kw-line kw-code">{command.trim().split("\n")[0]}</span>,
    detail: told && <pre className="cx-out">{told}</pre>,
  };
}

function threadSteps(parts: WorkPart[], place: Place): TrailStep[] {
  const { tr, lang, running, view } = place;
  const out: TrailStep[] = [];
  /** The files of the last step while more of them come; a step in the full view is one file. */
  let files: { step: TrailStep; state: State; n: number } | null = null;
  for (const part of parts) {
    if (part.kind !== "file") files = null;
    if (part.kind === "thinking") {
      const time = part.ms >= 1000 ? lasted(part.ms, lang) : "";
      out.push({
        key: part.key, kind: "think", state: part.running ? "run" : "done",
        text: part.text || (part.running ? tr("Myśli…") : time ? tr("Myślał {t}").replace("{t}", time) : tr("Myślał")),
        end: part.text && time,
      });
    } else if (part.kind === "quiet") out.push(...quietSteps(part.steps, place));
    else if (part.kind === "command") {
      const state = stateOf(part.status, running);
      out.push({ key: part.key, kind: "shell", state, text: state === "run" ? tr("Uruchamia polecenie") : tr("Uruchomił polecenie"), items: [commandItem(part, view)], end: state !== "run" && lasted(part.ms, lang) });
    } else {
      const state = stateOf(part.status, running);
      if (files && files.state === state && view !== "full") {
        files.step.items!.push(fileItem(part, place));
        files.n += 1;
      } else {
        files = { state, n: 1, step: { key: part.key, kind: "edit", state, text: "", items: [fileItem(part, place)] } };
        out.push(files.step);
      }
      files.step.text = state === "run" ? tr("Zmienia pliki")
        : state === "bad" ? tr("Nie zmienił pliku")
        : tr("Zmienił {n} {w}").replace("{n}", String(files.n)).replace("{w}", plural(files.n, tr("plik"), tr("pliki"), tr("plików")));
    }
  }
  return out;
}

/** Everything the agent did between two things it said, on one thread. */
export function WorkThread({ parts, last, waits, who, agent, since, took, nested, motion, ...at }: {
  parts: WorkPart[];
  /** Nothing came after it yet. */
  last: boolean;
  /** The agent stands until the owner answers. */
  waits?: boolean;
  who: string;
  agent: string;
  /** Since when the agent works on this answer. */
  since?: number;
  /** How long this piece of work took. */
  took: number;
  nested?: boolean;
  motion: boolean;
} & Pick<Place, "chatId" | "turnId" | "root" | "view" | "running">) {
  const tr = useTr();
  const { lang } = usePrefs();
  const { chatId, turnId, root, view, running } = at;
  const steps = useMemo(() => threadSteps(parts, { chatId, turnId, root, view, running, tr, lang, motion }), [parts, chatId, turnId, root, view, running, tr, lang, motion]);
  const busy = steps.some((step) => step.state === "run");
  const live = running && (last || busy);
  const failed = steps.filter((step) => step.state === "bad").length;
  // Between two steps the agent thinks, and the thread says so.
  const shown: TrailStep[] = live && !busy && !waits ? [...steps, { key: "now", kind: "think", state: "run", text: tr("Myśli…") }] : steps;
  const line = live ? "" : workLine(parts, tr, lang);
  // The full view stands open, and its steps have the links.
  const linked = line && view !== "full" ? linkedName(line) : undefined;
  const thinks = live && shown.every((step) => step.kind === "think");
  let title: ReactNode = linked ? <SlugText text={line} /> : line;
  if (live) title = waits ? tr("Czeka na Ciebie") : tr(thinks ? "{who} myśli…" : "{who} pracuje").replace("{who}", who);
  return (
    <WorkTrail
      sign={live ? (waits ? "wait" : thinks ? "think" : "work") : failed && failed === steps.length ? "bad" : "done"}
      agent={agent}
      title={title}
      name={linked}
      end={
        <>
          {!live && failed > 0 && <span className="kw-bad">{failed > 1 ? tr("błędy: {n}").replace("{n}", String(failed)) : tr("błąd")}</span>}
          {live ? since !== undefined && !waits && <span className="kw-num"><EverySecond>{() => runClock(Date.now() - since)}</EverySecond></span>
            : took >= 1000 && <span className="kw-num">{lasted(took, lang)}</span>}
        </>
      }
      steps={shown}
      keepOpen={view !== "normal" || nested}
      animate={motion}
    />
  );
}
