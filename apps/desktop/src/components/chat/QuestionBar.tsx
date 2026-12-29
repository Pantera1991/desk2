import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown, ChevronUp, Clock, TriangleAlert } from "lucide-react";
import { buildAnswers, goesOut, isConsent, isQuestionTool, isRefusal, parseQuestions, passText, questionCount, questionLabel, recommended, type Question } from "@/lib/attention";
import type { PermissionDetails } from "@/lib/chatModel";
import { MOTION_MS, useChatMotionActive } from "@/lib/chatMotion";
import { useTr } from "@/dc/useTr";
import "./questions.css";

/** As long as `questions-out` in questions.css (`var(--m-base)`). */
const LEAVE_MS = MOTION_MS.base;
/** How long a consent has to be held, as in questions.css. */
const HOLD_MS = 800;
/** How long an answer of plain choices waits before it goes, as in questions.css. */
const SEND_MS = 4000;

/** What was chosen and typed, kept while the owner looks at another conversation. Gone with the answered question. */
interface Draft { picks: Record<string, string[]>; typed: Record<string, string>; later: Record<string, boolean>; folded: boolean }
const drafts = new Map<string, Draft>();
const EMPTY: Draft = { picks: {}, typed: {}, later: {}, folded: false };

interface Props {
  threadId: string;
  pending: PermissionDetails | null;
  /** The terminal that this chat mirrors takes the answer, not the chat. */
  mirror: boolean;
  /** False: the answer did not reach the agent. */
  onAnswer: (requestId: string, answers: Record<string, string>) => Promise<boolean>;
  onReject: (requestId: string) => void;
  /** Where the safety brake works: tells Desk that a consent is held down. False: Desk saw no press of its own. */
  onHold?: (requestId: string, question: string, option: string) => Promise<boolean>;
  /** Why no answer can be sent now. What was chosen stays. */
  off?: string;
}

/**
 * The answers with what the owner has to hold: every yes when the question itself asks for a consent, and in an
 * ordinary question only the answers that go outside or cannot be taken back. `whole`: there is no other yes.
 */
function answersTo(q: Question) {
  const asks = isConsent({ ...q, options: [], details: [] });
  const options = q.options.map((value, n) => {
    const detail = q.details[n] ?? "";
    const no = isRefusal(value, detail);
    return { value, ...recommended(value), detail, no, yes: !no && (asks || goesOut(value) || goesOut(detail)) };
  });
  return { options, whole: asks || (options.some((o) => o.yes) && options.every((o) => o.yes || o.no)) };
}

/** The agent's questions, grown out of the message field. Slides out when they come and back once they are answered. */
export function QuestionBar(props: Props) {
  const { threadId, pending } = props;
  const motionActive = useChatMotionActive(threadId);
  const slotRef = useRef<HTMLDivElement>(null);
  const asked = pending && isQuestionTool(pending.tool) ? pending : null;
  const [shown, setShown] = useState(asked);
  // Lock whether this card entered with motion so hiding/showing a tile never replays entrance.
  const enteredMotionRef = useRef<{ id: string; animate: boolean } | null>(null);
  if (asked && asked.id !== shown?.id) setShown(asked);
  const request = asked ?? shown;
  if (request && enteredMotionRef.current?.id !== request.id) {
    enteredMotionRef.current = { id: request.id, animate: motionActive };
  }
  const leaving = !asked && !!shown;
  useEffect(() => {
    if (!leaving) return;
    // Return focus to the composer if it was still inside the leaving question card before `inert` traps it.
    const at = document.activeElement;
    if (at && slotRef.current?.contains(at)) {
      slotRef.current.closest(".composer-wrap")?.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus();
    }
    if (shown) drafts.delete(`${threadId}\n${shown.id}`);
    const timer = setTimeout(() => setShown(null), motionActive ? LEAVE_MS : 0);
    return () => clearTimeout(timer);
  }, [leaving, motionActive, shown, threadId]);
  if (!request) return null;
  const instant = leaving ? !motionActive : !(enteredMotionRef.current?.animate ?? motionActive);
  return (
    <div ref={slotRef} className="questions-slot" data-leaving={leaving || undefined} data-instant={instant || undefined} inert={leaving}>
      <QuestionForm key={request.id} {...props} pending={request} leaving={leaving} />
    </div>
  );
}

/** A button that only a held press counts for: a stray click, a short Enter or a digit give no consent. */
function Hold({ onHold, children }: { onHold: () => void; children: (ask: ReactNode) => ReactNode }) {
  const tr = useTr();
  const [holding, setHolding] = useState(false);
  const [armed, setArmed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const stop = () => { clearTimeout(timer.current); setHolding(false); };
  const start = () => {
    stop();
    setHolding(true);
    timer.current = setTimeout(() => { setHolding(false); onHold(); }, HOLD_MS);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  const key = (e: KeyboardEvent) => e.key === " " || e.key === "Enter";
  return (
    <button
      type="button" className="question-option question-hold" data-holding={holding || undefined} aria-pressed={false}
      onPointerDown={(e) => { if (e.button === 0) start(); }} onPointerUp={stop} onPointerLeave={stop} onPointerCancel={stop} onBlur={() => { stop(); setArmed(false); }}
      onKeyDown={(e) => { if (key(e)) { e.preventDefault(); if (!e.repeat) start(); } }}
      onKeyUp={(e) => { if (key(e)) { e.preventDefault(); stop(); } }}
      // A screen reader can only click: it confirms with a second one. A mouse click carries its count and does nothing.
      onClick={(e) => { e.preventDefault(); if (e.detail === 0) { if (armed) onHold(); else setArmed(true); } }}
    >
      {children(armed ? <span role="status">{tr("Potwierdź:")} </span> : <span>{tr("Przytrzymaj:")} </span>)}
    </button>
  );
}

function QuestionForm({ threadId, pending, mirror, leaving, onAnswer, onReject, onHold, off }: Props & { pending: PermissionDetails; leaving: boolean }) {
  const tr = useTr();
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const key = `${threadId}\n${pending.id}`;
  const [draft, setDraft] = useState(() => drafts.get(key) ?? EMPTY);
  const [state, setState] = useState<"" | "counting" | "sending" | "failed">("");
  /** Consents without a press that Desk could see, for example of a screen reader: the brake asks for these by itself. */
  const [unseen, setUnseen] = useState<Record<string, boolean>>({});
  /** A choice was just made: see whether the answers can go on their own. A restored draft never does. */
  const chose = useRef(false);
  const parsed = parseQuestions(pending.summary);
  const questions: Question[] = parsed.length ? parsed : [{ question: pending.summary, header: "", options: [], details: [], multi: false }];
  const all = questions.length;
  const open = questions.filter((q) => !draft.later[q.question]);
  const given = buildAnswers(open, draft.picks, draft.typed) ?? {};
  const answered = Object.keys(given).length;
  const deferred = all - open.length;
  const sending = state === "sending";

  const change = (edit: (d: Draft) => Draft) => setDraft((d) => {
    const next = edit(d);
    drafts.set(key, next);
    return next;
  });
  const stopCount = () => setState((s) => (s === "counting" ? "" : s));
  const pick = (q: Question, option: string) => {
    chose.current = true;
    change((d) => {
      const now = d.picks[q.question] ?? [];
      const picks = now.includes(option) ? now.filter((o) => o !== option) : q.multi ? [...now, option] : [option];
      return { ...d, picks: { ...d.picks, [q.question]: picks }, typed: q.multi ? d.typed : { ...d.typed, [q.question]: "" } };
    });
  };
  const give = (q: Question, option: string) => {
    pick(q, option);
    void onHold?.(pending.id, q.question, option).catch(() => false).then((seen) => setUnseen((u) => ({ ...u, [q.question]: !seen })));
  };
  const type = (q: Question, text: string) => {
    stopCount();
    change((d) => ({ ...d, typed: { ...d.typed, [q.question]: text }, picks: q.multi || !text.trim() ? d.picks : { ...d.picks, [q.question]: [] } }));
  };
  const defer = (q: Question, later: boolean) => {
    stopCount();
    change((d) => ({ ...d, later: { ...d.later, [q.question]: later }, picks: { ...d.picks, [q.question]: [] }, typed: { ...d.typed, [q.question]: "" } }));
  };
  const send = async () => {
    if ((!answered && !deferred) || sending || mirror || off) return;
    const wrap = form.current?.closest(".composer-wrap");
    const later = Object.fromEntries(questions.filter((q) => draft.later[q.question]).map((q) => [q.question, tr("Na później: zapytaj o to ponownie.")]));
    setState("sending");
    const done = await onAnswer(pending.id, { ...given, ...later }).catch(() => false);
    setState(done ? "" : "failed");
    // The person may be writing somewhere else by now.
    const at = document.activeElement;
    if (done && (!at || at === document.body || form.current?.contains(at))) wrap?.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus();
  };
  const sender = useRef(send);
  sender.current = send;

  useEffect(() => {
    if (!chose.current) return;
    chose.current = false;
    const plain = !mirror && !off && answered > 0 && open.every((q) => !q.multi && (draft.picks[q.question] ?? []).length === 1 && !(draft.typed[q.question] ?? "").trim());
    setState((s) => (s === "sending" ? s : plain ? "counting" : ""));
    // Only a new choice decides; what else is read here changes with the draft.
  }, [draft]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (state !== "counting" || leaving) return;
    const timer = setTimeout(() => void sender.current(), SEND_MS);
    return () => clearTimeout(timer);
    // `draft`: every new choice starts the wait over.
  }, [state, leaving, draft]);

  const fold = (folded: boolean) => { stopCount(); change((d) => ({ ...d, folded })); };
  const onKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (state === "counting") setState("");
      else fold(!draft.folded);
      return;
    }
    const target = e.target as HTMLElement;
    if (e.metaKey || e.ctrlKey || e.altKey || target.matches("input, textarea") || !/^[1-9]$/.test(e.key)) return;
    const option = target.closest("fieldset")?.querySelectorAll<HTMLButtonElement>(".question-option")[Number(e.key) - 1];
    if (!option) return;
    e.preventDefault();
    option.focus();
    if (!option.classList.contains("question-hold")) option.click();
  };
  /** Enter goes to the next question without an answer, then to the button that sends. */
  const onEnter = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    const next = questions.findIndex((q) => !draft.later[q.question] && !given[q.question]);
    const to = next < 0 ? ".question-send" : `[data-q="${next}"] .question-own`;
    form.current?.querySelector<HTMLElement>(to)?.focus();
  };

  const title = all === 1 ? tr("Agent ma pytanie") : tr(questionCount(all)).replace("{n}", String(all));
  const head = (
    <>
      <i className="questions-dot" aria-hidden="true" />
      <strong role="status">{title}</strong>
    </>
  );
  if (draft.folded) {
    return (
      <form ref={form} className="questions" aria-label={tr("Pytania agenta")} onSubmit={(e) => e.preventDefault()} onKeyDown={onKeyDown}>
        <button type="button" className="questions-head questions-folded" aria-expanded="false" onClick={() => fold(false)}>
          {head}
          <span className="questions-labels">{questions.map(questionLabel).join(", ")}</span>
          <span>{tr("Odpowiedz")}</span>
          <ChevronUp size={16} aria-hidden="true" />
        </button>
      </form>
    );
  }

  const consents = open.some((q) => answersTo(q).whole);
  const suggested = open.filter((q) => !given[q.question]).flatMap((q) => {
    const { options, whole } = answersTo(q);
    const option = whole ? undefined : options.find((o) => o.rec);
    return option && !option.yes ? [[q, option.value] as const] : [];
  });
  const info = !answered
    ? (consents ? tr("Zgodę daje przytrzymanie przycisku. Zwykłe kliknięcie nic nie wysyła.") : tr("Wybierz odpowiedź albo wpisz własną."))
    : answered < open.length
      ? tr("Odpowiedzi {n} z {all}. Pominięte zostaną bez odpowiedzi.").replace("{n}", String(answered)).replace("{all}", String(open.length))
      : tr("Gotowe do wysłania.");

  return (
    <form ref={form} className="questions" aria-label={tr("Pytania agenta")} onSubmit={(e) => { e.preventDefault(); void send(); }} onKeyDown={onKeyDown}>
      <div className="questions-head">
        {head}
        <span className="grow" />
        <button type="button" className="questions-text questions-fold" aria-expanded="true" aria-controls={`${id}-list`} aria-label={tr("Zwiń pytania")} onClick={() => fold(true)}>
          <span className="questions-word">{tr("Zwiń")}</span>
          <span className="questions-word muted">Esc</span>
          <ChevronDown size={16} aria-hidden="true" />
        </button>
      </div>
      <div id={`${id}-list`} className="questions-list">
        {questions.map((q, i) => {
          const number = all > 1 && <span className="question-nr">{i + 1}</span>;
          if (draft.later[q.question]) {
            return (
              <fieldset key={`${i}:${q.question}`} data-q={i} disabled={sending}>
                <div className="question-title">
                  {number}
                  <span className="muted">{questionLabel(q)} · {tr("na później")}</span>
                  <button type="button" className="questions-text" onClick={() => defer(q, false)}>{tr("Przywróć")}</button>
                </div>
              </fieldset>
            );
          }
          const { options, whole } = answersTo(q);
          // What the consent does is said above the buttons, unless several answers have to be told apart by it.
          const held = options.filter((o) => o.yes);
          const effect = whole && held.length === 1 ? held[0] : undefined;
          const rest = options.filter((o) => o !== effect && o.detail);
          const why = rest.length === 1 && rest[0].rec && !rest[0].yes ? rest[0].detail : "";
          const column = !why && rest.length > 0;
          const brake = whole && onHold && !mirror ? passText(unseen[q.question] ? { ...q, options: [] } : q, tr) : "";
          return (
            <fieldset key={`${i}:${q.question}`} data-q={i} disabled={mirror || sending || !!off} aria-labelledby={`${id}-q${i}`}>
              <div className="question-title">
                {number}
                <span id={`${id}-q${i}`} className="question-text">{q.question}</span>
                {!mirror && (
                  <button type="button" className="questions-icon" aria-label={tr("Odłóż na później")} title={tr("Odłóż na później")} onClick={() => defer(q, true)}>
                    <Clock size={16} aria-hidden="true" />
                  </button>
                )}
              </div>
              <div className={all > 1 ? "question-body question-indent" : "question-body"}>
                {whole && (
                  <p className="question-risk"><TriangleAlert size={16} aria-hidden="true" /><span>{effect?.detail || tr("Wychodzi na zewnątrz albo nie da się tego cofnąć.")}</span></p>
                )}
                {brake && <p className="muted">{brake}</p>}
                {why && <p className="muted">{why}</p>}
                {q.multi && <p className="muted">{tr("Można wybrać kilka.")}</p>}
                <div className={column ? "question-options question-column" : "question-options"}>
                  {options.map((o, n) => {
                    const on = (draft.picks[q.question] ?? []).includes(o.value);
                    const inside = (ask?: ReactNode) => (
                      <>
                        <span className="question-key" aria-hidden="true">{n + 1}</span>
                        <span className="question-name">
                          {ask}
                          {o.name}
                          {o.rec && <em>{tr("polecane")}</em>}
                          {column && o !== effect && o.detail && <small>{o.detail}</small>}
                        </span>
                      </>
                    );
                    // Taking a consent back is safe, so a plain click does it.
                    return o.yes && !on && !mirror
                      ? <Hold key={o.value} onHold={() => give(q, o.value)}>{inside}</Hold>
                      : <button key={o.value} type="button" className="question-option" aria-pressed={on} onClick={() => pick(q, o.value)}>{inside()}</button>;
                  })}
                  {!mirror && (
                    <input
                      className="question-own"
                      aria-label={`${tr("Własna odpowiedź")}: ${q.question}`}
                      placeholder={tr("Własna odpowiedź")}
                      value={draft.typed[q.question] ?? ""}
                      onChange={(e) => type(q, e.target.value)}
                      onKeyDown={onEnter}
                    />
                  )}
                </div>
              </div>
            </fieldset>
          );
        })}
      </div>
      {state === "counting" && <div key={JSON.stringify(draft.picks)} className="questions-time" aria-hidden="true" />}
      <div className="questions-foot">
        {mirror ? <span className="muted">{tr("Na to pytanie odpowiesz w Terminalu.")}</span>
          : off ? <span className="muted" role="status">{off}</span>
          : state === "counting" ? (
            <>
              <span className="questions-info" role="status">
                {tr("Wysyłam za 4 s")} <span className="muted">· {open.filter((q) => given[q.question]).map((q) => `${questionLabel(q)}: ${recommended(given[q.question]).name}`).join(" · ")}</span>
              </span>
              <button type="button" className="questions-text questions-undo" onClick={() => setState("")}>{tr("Cofnij")}</button>
              <button type="submit" className="questions-cta question-send">{tr("Wyślij teraz")}</button>
            </>
          ) : sending ? (
            <>
              <span className="questions-info muted" role="status">{tr("Wysyłam odpowiedzi…")}</span>
              <button type="submit" className="questions-cta question-send" disabled>{tr("Wysyłam…")}</button>
            </>
          ) : state === "failed" ? (
            <>
              <span className="questions-info t-rose" role="alert">{tr("Nie udało się wysłać. Twoje odpowiedzi zostały.")}</span>
              <button type="submit" className="questions-cta question-send">{tr("Spróbuj ponownie")}</button>
            </>
          ) : (
            <>
              <span className="questions-info muted">{info}</span>
              {suggested.length > 1 && (
                <button type="button" className="questions-text" onClick={() => suggested.forEach(([q, option]) => pick(q, option))}>
                  {consents ? tr("Zaznacz polecane (bez zgód)") : tr("Zaznacz polecane")}
                </button>
              )}
              <button
                type="button"
                className="questions-text"
                onClick={() => {
                  const wrap = form.current?.closest(".composer-wrap");
                  onReject(pending.id);
                  const at = document.activeElement;
                  if (!at || at === document.body || form.current?.contains(at)) {
                    wrap?.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus();
                  }
                }}
              >
                {tr("Odrzuć")}
              </button>
              {(answered > 0 || deferred > 0) && (
                <button type="submit" className="questions-cta question-send">
                  {answered < open.length ? tr("Wyślij {n} z {all}").replace("{n}", String(answered)).replace("{all}", String(open.length)) : tr("Wyślij")}
                </button>
              )}
            </>
          )}
        {!mirror && <span className="questions-later-note">{tr("To, co piszesz niżej, pójdzie jako osobna wiadomość. Pytania zostają.")}</span>}
      </div>
    </form>
  );
}
