import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  describeBoard,
  describeBoardChange,
  evaluateComparison,
  formatBoardAmount,
  formatPricingFormula,
  getSlidersMap,
  type BoardCompareElement,
  type BoardListElement,
  type BoardMark,
  type BoardNoteElement,
  type BoardSliderElement,
  type BoardState,
  type BoardTasksElement,
  type BoardTimelineElement,
} from "@desk2/protocol";
import { CompareAnnotations, HandCheck, HandCircle, HandUnderline } from "./HandMarks";
import "@/styles/live-board.css";

export interface LiveBoardProps {
  state: BoardState;
  onSliderChange?: (sliderId: string, value: number) => void;
  onToggleFold?: (folded: boolean) => void;
  reducedMotion?: boolean;
  locale?: "pl" | "en";
}

function TasksBlock({
  element,
  marks,
  interrupted,
  locale,
}: {
  element: BoardTasksElement;
  marks: readonly BoardMark[];
  interrupted: boolean;
  locale: "pl" | "en";
}) {
  const pl = locale === "pl";
  const done = element.items.filter((i) => i.status === "done");
  const working = element.items.filter((i) => i.status === "working");
  const waiting = element.items.filter((i) => i.status === "waiting");
  const totalCount = element.items.length + (element.more?.done ?? 0) + (element.more?.working ?? 0) + (element.more?.waiting ?? 0);

  const hasMark = (targetId: string, kind: BoardMark["kind"]) =>
    marks.some((m) => m.targetId === targetId && m.kind === kind);

  return (
    <section className="lb-tasks" aria-label={element.title ?? (pl ? "Sprawy z dzisiaj" : "Today's tasks")}>
      <div className="lb-section-head">
        <h2>{element.title ?? (pl ? "Co dziś zrobili agenci" : "What agents did today")}</h2>
        {interrupted ? (
          <span className="lb-barge-pill" role="status">
            {pl ? "Przerwano · Desk słucha" : "Interrupted · Desk listens"}
          </span>
        ) : (
          <span className="lb-source lb-num">{pl ? `${totalCount} spraw` : `${totalCount} tasks`}</span>
        )}
      </div>

      {done.length > 0 && (
        <div className="lb-task-group">
          <div className="lb-group-label lb-num">
            {pl ? "Skończone" : "Done"} · {done.length + (element.more?.done ?? 0)}
            {element.more?.done ? (pl ? ` (+${element.more.done} więcej)` : ` (+${element.more.done} more)`) : ""}
          </div>
          <div className="lb-task-grid">
            {done.map((item) => {
              const starting = element.startingId === item.id;
              const recoiled = element.recoiledId === item.id;
              const checked = hasMark(item.id, "check") || !marks.some((m) => m.kind === "check");
              const underlined = starting || hasMark(item.id, "underline");
              return (
                <div
                  key={item.id}
                  className={`lb-task-tile${starting ? " is-starting" : ""}${recoiled ? " is-recoiled" : ""}`}
                >
                  <span className="lb-task-icon lb-task-icon--done">
                    {checked && <HandCheck tone="done" />}
                  </span>
                  <div className="lb-task-body">
                    <div className="lb-task-title">{item.title}</div>
                    {item.subtitle && <div className="lb-task-sub">{item.subtitle}</div>}
                  </div>
                  {starting && (
                    <span className="lb-task-pill lb-task-pill--starting">
                      {pl ? "Otwieram…" : "Opening…"}
                    </span>
                  )}
                  {underlined && <HandUnderline tone="accent" />}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {working.length > 0 && (
        <div className="lb-task-group">
          <div className="lb-group-label lb-num">
            {pl ? "W toku" : "In progress"} · {working.length + (element.more?.working ?? 0)}
            {element.more?.working ? (pl ? ` (+${element.more.working} więcej)` : ` (+${element.more.working} more)`) : ""}
          </div>
          <div className="lb-task-grid">
            {working.map((item) => (
              <div key={item.id} className="lb-task-tile">
                <span className="lb-task-icon lb-task-icon--working" aria-hidden="true">
                  <span className="lb-dot lb-dot--working" />
                </span>
                <div className="lb-task-body">
                  <div className="lb-task-title">{item.title}</div>
                  {item.subtitle && <div className="lb-task-sub">{item.subtitle}</div>}
                  <div className="lb-run-track" aria-hidden="true">
                    <div className="lb-run-fill" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {waiting.length > 0 && (
        <div className="lb-task-group">
          <div className="lb-group-label lb-num">
            {pl ? "Czeka na twoją decyzję" : "Waiting for decision"} · {waiting.length + (element.more?.waiting ?? 0)}
            {element.more?.waiting ? (pl ? ` (+${element.more.waiting} więcej)` : ` (+${element.more.waiting} more)`) : ""}
          </div>
          <div className="lb-task-grid lb-task-grid--single">
            {waiting.map((item) => {
              const circled = hasMark(item.id, "circle");
              return (
                <div key={item.id} className="lb-task-wrap">
                  <div className="lb-task-tile is-waiting">
                    <div className="lb-task-body">
                      <div className="lb-task-title">{item.title}</div>
                      {item.subtitle && <div className="lb-task-sub">{item.subtitle}</div>}
                    </div>
                    <span className="lb-task-pill lb-task-pill--waiting">
                      {pl ? "Decyzja" : "Decision"}
                    </span>
                  </div>
                  {circled && <HandCircle tone="waiting" />}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

function CompareBlock({
  element,
  sliders,
  marks,
  sideNote,
  locale,
}: {
  element: BoardCompareElement;
  sliders: ReadonlyMap<string, BoardSliderElement>;
  marks: readonly BoardMark[];
  sideNote?: BoardNoteElement;
  locale: "pl" | "en";
}) {
  const pl = locale === "pl";
  const ev = useMemo(() => evaluateComparison(element, sliders), [element, sliders]);
  const winnerIdx = ev.items.findIndex((i) => i.id === ev.winnerId);
  const runnerIdx = ev.items.findIndex((i) => i.id === ev.runnerUpId);
  const showArrow = Boolean(element.showWinner || marks.some((m) => m.kind === "arrow"));
  const showBracket = Boolean((element.showBracket || marks.some((m) => m.kind === "bracket")) && ev.savings > 0);
  const savingsLabel = showBracket
    ? `${formatBoardAmount(ev.savings, ev.unit)} ${pl ? "mniej" : "less"}`
    : "";

  return (
    <section className="lb-compare-block" aria-label={element.title}>
      <div className="lb-compare-head">
        <h2>{element.title}</h2>
        {element.source && <span className="lb-source">{element.source}</span>}
      </div>

      <div className="lb-compare-row">
        <div className="lb-chart-card">
          <CompareAnnotations
            count={ev.items.length}
            winnerIndex={winnerIdx}
            runnerUpIndex={runnerIdx}
            showArrow={showArrow}
            showBracket={showBracket}
            savingsLabel={savingsLabel}
          />

          <div
            className="lb-plot"
            style={{ gridTemplateColumns: `repeat(${ev.items.length}, minmax(0, 1fr))` }}
          >
            {ev.items.map((item) => {
              const isWin = showArrow && item.isWinner;
              const isChosen = item.isChosen || marks.some((m) => m.kind === "check" && m.targetId === item.id);
              const tag = isChosen ? (pl ? "Wybrana" : "Chosen") : (pl ? "Najtańsza" : "Cheapest");
              return (
                <div
                  key={item.id}
                  className={`lb-col${isWin && !isChosen ? " is-win" : ""}${isChosen ? " is-chosen" : ""}`}
                >
                  <div className="lb-col-val lb-num">{formatBoardAmount(item.value, ev.unit)}</div>
                  <div className="lb-bar-well">
                    <div className="lb-bar" style={{ height: `${item.percent}%` }}>
                      {(isWin || isChosen) && <span className="lb-bar-tag">{tag}</span>}
                    </div>
                  </div>
                  <div className="lb-col-label">
                    <span className="lb-col-name">
                      {item.label}
                      {isChosen && <HandCheck tone="done" size={16} />}
                    </span>
                    <span className="lb-col-formula lb-num">
                      {item.detail ?? formatPricingFormula(item.pricing, ev.unit, pl ? "szt." : "ea")}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {sideNote && <NoteBlock element={sideNote} side />}
      </div>
    </section>
  );
}

function SliderBlock({
  element,
  onChange,
}: {
  element: BoardSliderElement;
  onChange?: (sliderId: string, value: number) => void;
}) {
  const id = useId();
  return (
    <div className="lb-slider-card">
      <div className="lb-slider-meta">
        <label htmlFor={id}>{element.label}</label>
        <strong className="lb-num">
          {element.value}
          {element.unit ? ` ${element.unit}` : ""}
        </strong>
      </div>
      <div className="lb-slider-track">
        <input
          id={id}
          type="range"
          className="lb-range"
          min={element.min}
          max={element.max}
          step={element.step}
          value={element.value}
          aria-label={element.label}
          aria-valuetext={`${element.value}${element.unit ? ` ${element.unit}` : ""}`}
          onChange={(e) => onChange?.(element.id, Number(e.target.value))}
        />
        {element.ticks && element.ticks.length > 0 && (
          <div className="lb-ticks lb-num" aria-hidden="true">
            {element.ticks.map((tick) => (
              <span key={tick}>{tick}</span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function NoteBlock({ element, side = false }: { element: BoardNoteElement; side?: boolean }) {
  const working = element.status === "working";
  return (
    <aside
      className={`lb-note-card${side ? " lb-note-card--side" : ""}${working ? " is-working" : ""}`}
      aria-label={element.title}
    >
      <h3>{element.title}</h3>
      {element.text && <p className="lb-num">{element.text}</p>}
      {element.statusLabel && <span className="lb-note-status">{element.statusLabel}</span>}
      {working && (
        <div className="lb-run-track" aria-hidden="true">
          <div className="lb-run-fill" />
        </div>
      )}
    </aside>
  );
}

function ListBlock({ element, locale }: { element: BoardListElement; locale: "pl" | "en" }) {
  const pl = locale === "pl";
  return (
    <section className="lb-card" aria-label={element.title}>
      <h3>{element.title}</h3>
      <ul className="lb-list">
        {element.items.map((item) => (
          <li key={item.id}>
            <span>{item.label}</span>
            {item.detail && <span className="lb-list-detail">{item.detail}</span>}
          </li>
        ))}
      </ul>
      {element.more ? (
        <span className="lb-source lb-num">{pl ? `+${element.more} więcej` : `+${element.more} more`}</span>
      ) : null}
    </section>
  );
}

function TimelineBlock({ element }: { element: BoardTimelineElement }) {
  return (
    <section className="lb-card" aria-label={element.title}>
      <h3>{element.title}</h3>
      <ol className="lb-timeline">
        {element.items.map((item) => (
          <li key={item.id}>
            <span>
              <span className={`lb-dot lb-dot--${item.status}`} aria-hidden="true" /> {item.label}
            </span>
            {item.time && <span className="lb-tl-time lb-num">{item.time}</span>}
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * Main Live Board desktop view.
 * Renders the closed element catalog with hand-drawn SVG marks, live formula calculation,
 * keyboard accessibility, and live screen-reader announcements.
 */
export function LiveBoard({
  state,
  onSliderChange,
  onToggleFold,
  reducedMotion = false,
  locale = "pl",
}: LiveBoardProps) {
  const pl = locale === "pl";
  const sliders = useMemo(() => getSlidersMap(state), [state]);
  const prevRef = useRef<BoardState>(state);
  const [announcement, setAnnouncement] = useState("");

  useEffect(() => {
    const msg = describeBoardChange(prevRef.current, state, locale);
    prevRef.current = state;
    if (msg) setAnnouncement(msg);
  }, [state, locale]);

  const sideNote = state.elements.find(
    (e): e is BoardNoteElement => e.kind === "note" && e.placement === "side",
  );
  const hasCompare = state.elements.some((e) => e.kind === "compare");
  const fullSummary = useMemo(() => describeBoard(state, locale), [state, locale]);

  return (
    <div
      className="lb-root"
      role="region"
      aria-label={state.title || (pl ? "Żywa tablica" : "Live Board")}
      data-reduced-motion={reducedMotion ? "true" : "false"}
    >
      <p className="lb-sr">{fullSummary}</p>
      <div className="lb-sr" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      {state.strip && (
        <div className="lb-strip">
          <div className="lb-strip-groups lb-num">
            <span className="lb-strip-chip">
              <span className="lb-dot lb-dot--done" aria-hidden="true" />
              <strong>{state.strip.done}</strong> {pl ? "skończone" : "done"}
            </span>
            <span className="lb-strip-chip">
              <span className="lb-dot lb-dot--working" aria-hidden="true" />
              <strong>{state.strip.working}</strong> {pl ? "w toku" : "working"}
            </span>
            {state.strip.highlight && (
              <span className="lb-strip-chip is-highlight">{state.strip.highlight}</span>
            )}
          </div>
          {onToggleFold && (
            <button type="button" className="btn-ghost btn-sm" onClick={() => onToggleFold(true)}>
              {pl ? "Zwiń do karty" : "Fold to card"}
            </button>
          )}
        </div>
      )}

      {state.elements.map((el) => {
        if (el.kind === "note" && el.placement === "side" && hasCompare) return null;
        switch (el.kind) {
          case "tasks":
            return (
              <TasksBlock
                key={el.id}
                element={el}
                marks={state.marks}
                interrupted={state.interrupted}
                locale={locale}
              />
            );
          case "compare":
            return (
              <CompareBlock
                key={el.id}
                element={el}
                sliders={sliders}
                marks={state.marks}
                sideNote={sideNote}
                locale={locale}
              />
            );
          case "slider":
            return <SliderBlock key={el.id} element={el} onChange={onSliderChange} />;
          case "list":
            return <ListBlock key={el.id} element={el} locale={locale} />;
          case "timeline":
            return <TimelineBlock key={el.id} element={el} />;
          case "note":
            return <NoteBlock key={el.id} element={el} />;
        }
      })}
    </div>
  );
}
