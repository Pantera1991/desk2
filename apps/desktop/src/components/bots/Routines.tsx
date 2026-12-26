/** What a bot does by itself: its times, the things that wake it, how today went and the last times it woke up. */
import { useEffect, useState } from "react";
import { ChevronRight, Clock, Copy, Play, Plus, X, Zap } from "lucide-react";
import type { Bot, BotRun, BotSpec, BotTrigger } from "@desk2/protocol";
import { extractRoutineTask, formatNextCronRun } from "@/lib/botMemory";
import { describeCron } from "@/lib/routineParser";
import { fmtRunTime } from "@/routes/automationsModel";
import { RoutineForm } from "./RoutineForm";
import { readRun, runLead, runTitle } from "./runView";
import { USUAL_WAKE, fill, isEvent, routineName, thingsWait, times, wakeLine, wokeTitle, type EventTrigger } from "./wakeWords";
import "./wake.css";

/** What the panel is asked to open: the form with one field ready. */
export interface AskRoutine {
  trigger?: EventTrigger;
  focus?: "limit" | "folder";
}

export interface RoutinesProps {
  bot: Bot;
  runs: readonly BotRun[];
  ask: AskRoutine | null;
  onAsked: () => void;
  /** The form is open and takes the whole panel. */
  onForm: (open: boolean) => void;
  onAddSchedule: (bot: Bot, cron: string, task: string) => Promise<void>;
  onRemoveSchedule: (bot: Bot, cron: string) => Promise<void>;
  onUpdateSpec: (bot: Bot, next: BotSpec) => Promise<void>;
  onTogglePaused: (bot: Bot) => Promise<void>;
  onCopyWebhook: (bot: Bot) => Promise<void>;
  onOpenRun: (run: BotRun) => void;
  onAll: () => void;
  /** A try on the newest file in the folder. */
  onSample: (bot: Bot) => void;
  busy: boolean;
  tr: (s: string) => string;
  toast: (s: string) => void;
}

/** More pieces than this are no longer counted by the eye. */
const PIECES = 20;

function Today({ bot, tr }: { bot: Bot; tr: (s: string) => string }) {
  const { woken, checks } = bot.wakes!;
  const limit = (bot.wake ?? USUAL_WAKE).limit;
  const pieces = Math.min(limit, PIECES);
  const on = Math.min(pieces, Math.ceil((woken / limit) * pieces));
  return (
    <div className="bots-insp-section">
      <span className="bots-insp-lbl">{tr("Dziś")}</span>
      <div className="bots-insp-card bz-dzis">
        <div className="bots-insp-kv"><span className="muted">{tr("Obudził się")}</span><span>{fill(tr("{n} z {limit}"), { n: woken, limit })}</span></div>
        <div className="bz-miara" aria-hidden="true">{Array.from({ length: pieces }, (_, i) => <i key={i} data-on={i < on || undefined} />)}</div>
        <div className="bots-insp-kv"><span className="muted">{tr("Sprawdzone bez agenta")}</span><span>{times(checks, tr)}</span></div>
      </div>
    </div>
  );
}

function LastWoken({ bot, runs, onOpenRun, onAll, onSample, busy, tr }: Pick<RoutinesProps, "bot" | "runs" | "onOpenRun" | "onAll" | "onSample" | "busy" | "tr">) {
  const woken = runs.filter((r) => r.woke).sort((a, b) => b.startedMs - a.startedMs).slice(0, 3);
  const now = Date.now();
  const { checks, waiting } = bot.wakes!;
  const never = waiting ? `${tr("Jeszcze ani razu.")} ${thingsWait(bot, waiting, tr)}.`
    : checks ? fill(tr("Jeszcze ani razu. Desk sprawdził {times} i nic nie przyszło."), { times: times(checks, tr) }) : tr("Jeszcze ani razu.");
  return (
    <div className="bots-insp-section">
      <div className="between">
        <span className="bots-insp-lbl">{tr("Ostatnio się obudził")}</span>
        {woken.length > 0 && <button type="button" className="bots-insp-add" onClick={onAll}>{tr("Wszystkie")}</button>}
      </div>
      {woken.length > 0 ? (
        <div className="br-list">
          {woken.map((run) => {
            const time = fmtRunTime(run.startedMs, now, tr);
            const view = readRun(run);
            return (
              <button key={run.id} type="button" className="br-item" data-state={view.state === "failed" ? "failed" : "calm"} onClick={() => onOpenRun(run)}>
                <span className="br-sign"><Zap size={16} strokeWidth={1.75} aria-hidden="true" /></span>
                <span className="br-item-text">
                  <span className="br-item-head">
                    <span className="br-item-title clip">{wokeTitle(run.woke!, tr)}</span>
                    <span className="br-item-time">{time.startsWith(tr("Dziś")) ? time.slice(-5) : time}</span>
                  </span>
                  <span className="br-item-lead">{(view.state === "report" && !view.report.title && runLead(view)) || runTitle(run, view, now, tr)}</span>
                </span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="bots-insp-card bots-routine-empty bz-nic">
          <span>{never}</span>
          {!waiting && bot.triggers.some((t) => t.kind === "fileChange") && (
            <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => onSample(bot)}><Play size={12} aria-hidden="true" /> {tr("Próba na ostatnim pliku")}</button>
          )}
        </div>
      )}
    </div>
  );
}

export function Routines(props: RoutinesProps) {
  const { bot, ask, onAsked, onForm, onAddSchedule, onRemoveSchedule, onUpdateSpec, onTogglePaused, onCopyWebhook, tr, toast } = props;
  const [form, setForm] = useState<{ edit?: EventTrigger; mode?: "time" | "event"; focus?: "limit" | "folder" } | null>(null);
  const schedules = bot.triggers.filter((t): t is Extract<BotTrigger, { kind: "schedule" }> => t.kind === "schedule");
  const events = bot.triggers.filter(isEvent);

  useEffect(() => setForm(null), [bot.id]);
  useEffect(() => {
    if (!ask) return;
    setForm({ edit: ask.trigger, focus: ask.focus });
    onAsked();
  }, [ask, onAsked]);
  useEffect(() => {
    onForm(!!form);
    return () => onForm(false);
  }, [form, onForm]);

  if (form) {
    return (
      <RoutineForm key={`${bot.id}-${events.indexOf(form.edit!)}`} bot={bot} edit={form.edit} mode={form.mode} focus={form.focus}
        onAddSchedule={onAddSchedule} onUpdateSpec={onUpdateSpec} onClose={() => setForm(null)} tr={tr} toast={toast} />
    );
  }

  if (!schedules.length && !events.length) {
    return (
      <div className="bots-insp-section">
        <span className="bots-insp-lbl">{tr("Kiedy pracuje")}</span>
        <div className="bots-insp-card bz-pusto">
          <p>{tr("Teraz tylko na Twoją prośbę. Może też ruszać sam:")}</p>
          <button type="button" onClick={() => setForm({ mode: "time" })}>
            <Clock size={16} strokeWidth={1.75} aria-hidden="true" />
            <span><strong>{tr("O stałej porze")}</strong><span>{tr("np. codziennie o 8:30")}</span></span>
            <ChevronRight size={14} aria-hidden="true" />
          </button>
          <button type="button" onClick={() => setForm({ mode: "event" })}>
            <Zap size={16} strokeWidth={1.75} aria-hidden="true" />
            <span><strong>{tr("Gdy coś się stanie")}</strong><span>{tr("np. w folderze pojawi się plik")}</span></span>
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="bots-insp-section">
        <div className="between">
          <span className="bots-insp-lbl">{tr("Kiedy pracuje")}</span>
          <button type="button" className="bots-insp-add" onClick={() => setForm({})}><Plus size={12} aria-hidden="true" /> {tr("Dodaj")}</button>
        </div>
        <div className="bots-insp-routines">
          {schedules.map((sched) => {
            const task = extractRoutineTask(bot.prompt, sched.cron);
            const next = !bot.paused ? formatNextCronRun(sched.cron) : tr("Wstrzymano");
            return (
              <div key={sched.cron} className="bots-insp-card bots-routine-row">
                <Clock size={14} className="bots-routine-ic" aria-hidden="true" />
                <div className="bots-routine-meta grow">
                  <strong className="clip" title={task || bot.name}>{task || describeCron(sched.cron)}</strong>
                  <span className="muted clip">{describeCron(sched.cron)}{next ? ` · ${next}` : ""}</span>
                </div>
                <button type="button" className="bots-switch" role="switch" aria-checked={!bot.paused} aria-label={describeCron(sched.cron)} onClick={() => void onTogglePaused(bot)} />
                <button type="button" className="icon-btn bots-routine-del" title={tr("Usuń rutynę")} aria-label={tr("Usuń rutynę")} onClick={() => void onRemoveSchedule(bot, sched.cron)}><X size={12} /></button>
              </div>
            );
          })}
          {events.map((t, i) => {
            const { title, at } = routineName(t, bot.projectPath, tr);
            const state = wakeLine(bot, t, Date.now(), tr);
            return (
              <div key={`${t.kind}-${i}`} className="bots-insp-card bots-routine-row bz-rutyna">
                <Zap size={14} strokeWidth={1.75} aria-hidden="true" />
                <div className="bots-routine-meta grow">
                  <button type="button" className="bots-routine-meta bz-tytul" aria-label={[`${tr("Zmień")}: ${title}`, at].filter(Boolean).join(", ")} onClick={() => setForm({ edit: t })}>
                    <strong>{title}</strong>
                    {at && <span className="muted">{at}</span>}
                    {state.text && <span className="bz-teraz" data-zle={state.tone || undefined}>{state.text}</span>}
                  </button>
                  {t.kind === "webhook" && <button type="button" className="bots-inline-link" onClick={() => void onCopyWebhook(bot)}><Copy size={10} aria-hidden="true" /> {tr("Kopiuj curl z tokenem")}</button>}
                </div>
                <button type="button" className="bots-switch" role="switch" aria-checked={!bot.paused} aria-label={`${tr("Budzenie")}: ${title}`} onClick={() => void onTogglePaused(bot)} />
              </div>
            );
          })}
        </div>
      </div>
      {bot.wakes && <Today bot={bot} tr={tr} />}
      {bot.wakes && <LastWoken {...props} />}
    </>
  );
}
