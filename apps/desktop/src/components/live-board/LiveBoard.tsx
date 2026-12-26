import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  computeSliderTickRatio,
  describeBoard,
  describeBoardChange,
  diffSuffixLabel,
  evaluateComparison,
  formatBoardAmount,
  formatPricingFormula,
  getSlidersMap,
  pluralPl,
  winnerBadgeLabel,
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
  const waitingCount = waiting.length + (element.more?.waiting ?? 0);
  const totalCount =
    element.items.length +
    (element.more?.done ?? 0) +
    (element.more?.working ?? 0) +
    (element.more?.waiting ?? 0);

  const hasMark = (targetId: string, kind: BoardMark["kind"]) =>
    marks.some((m) => m.targetId === targetId && m.kind === kind);

  const totalLabel = pl
    ? `${totalCount} ${pluralPl(totalCount, "sprawa", "sprawy", "spraw")}`
    : `${totalCount} ${totalCount === 1 ? "task" : "tasks"}`;

  return (
    <section className="lb-tasks" aria-label={element.title ?? (pl ? "Sprawy z dzisiaj" : "Today's tasks")}>
      <div className="lb-section-head">
        <h2>{element.title ?? (pl ? "Co dziś zrobili agenci" : "What agents did today")}</h2>
        {interrupted ? (
          <span className="lb-barge-pill" role="status">
            {pl ? "Przerwano · Desk słucha" : "Interrupted · Desk listens"}
          </span>
        ) : (
          <span className="lb-source lb-num">{totalLabel}</span>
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
            {pl
              ? `${pluralPl(waitingCount, "Czeka", "Czekają", "Czeka")} na twoją decyzję`
              : "Waiting for decision"}{" "}
            · {waitingCount}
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
  const hasLinkedSlider = Boolean(element.sliderId && sliders.has(element.sliderId));
  const winnerIdx = ev.items.findIndex((i) => i.id === ev.winnerId);
  const runnerIdx = ev.items.findIndex((i) => i.id === ev.runnerUpId);
  const canHighlight = ev.better !== "none" && !ev.missingQuantity;
  const showArrow = Boolean(canHighlight && (element.showWinner || marks.some((m) => m.kind === "arrow")));
  const showBracket = Boolean(
    canHighlight && (element.showBracket || marks.some((m) => m.kind === "bracket")) && ev.savings > 0,
  );
  const diffWord = diffSuffixLabel(ev.better, locale);
  const savingsLabel = showBracket
    ? `${formatBoardAmount(ev.savings, ev.unit)}${diffWord ? ` ${diffWord}` : ""}`
    : "";
  const winBadge = winnerBadgeLabel(ev.better, ev.unit, locale);
  const fixedQtyLabel =
    !hasLinkedSlider && ev.quantity !== null
      ? `${pl ? "dla" : "for"} ${ev.quantity}${element.quantityUnit ? ` ${element.quantityUnit}` : ""}`
      : "";

  return (
    <section className="lb-compare-block" aria-label={element.title}>
      <div className="lb-compare-head">
        <h2>{element.title}</h2>
        <div className="lb-compare-meta">
          {fixedQtyLabel && <span className="lb-compare-qty lb-num">{fixedQtyLabel}</span>}
          {element.source && <span className="lb-source">{element.source}</span>}
        </div>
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
              const tag = isChosen ? (pl ? "Wybrana" : "Chosen") : winBadge;
              return (
                <div
                  key={item.id}
                  className={`lb-col${isWin && !isChosen ? " is-win" : ""}${isChosen ? " is-chosen" : ""}`}
                >
                  <div className="lb-col-val lb-num">{formatBoardAmount(item.value, ev.unit)}</div>
                  <div className="lb-bar-well">
                    <div className="lb-bar" style={{ height: `${item.percent}%` }}>
                      {(isWin || isChosen) && tag && <span className="lb-bar-tag">{tag}</span>}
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

        {sideNote && <NoteBlock element={sideNote} locale={locale} side />}
      </div>
    </section>
  );
}

const DESKTOP_THUMB_PX = 18;
const DESKTOP_THUMB_HALF = DESKTOP_THUMB_PX / 2;

function SliderBlock({
  element,
  onChange,
}: {
  element: BoardSliderElement;
  onChange?: (sliderId: string, value: number) => void;
}) {
  const id = useId();
  const valueRatio = computeSliderTickRatio(element.value, element.min, element.max);
  const rangeStyle = {
    "--lb-slider-pct": `calc(${DESKTOP_THUMB_HALF}px + (100% - ${DESKTOP_THUMB_PX}px) * ${valueRatio})`,
  } as CSSProperties;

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
          style={rangeStyle}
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
            {element.ticks.map((tick) => {
              const ratio = computeSliderTickRatio(tick, element.min, element.max);
              const isStart = ratio <= 0.001;
              const isEnd = ratio >= 0.999;
              const left = isStart
                ? "0%"
                : isEnd
                  ? "100%"
                  : `calc(${DESKTOP_THUMB_HALF}px + (100% - ${DESKTOP_THUMB_PX}px) * ${ratio})`;
              const cls = `lb-tick${isStart ? " is-start" : ""}${isEnd ? " is-end" : ""}`;
              return (
                <span
                  key={tick}
                  className={cls}
                  data-tick={tick}
                  data-ratio={ratio.toFixed(6)}
                  style={{ left }}
                >
                  {tick}
                </span>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function NoteBlock({
  element,
  locale,
  side = false,
}: {
  element: BoardNoteElement;
  locale: "pl" | "en";
  side?: boolean;
}) {
  const pl = locale === "pl";
  const working = element.status === "working";
  const label = element.title || (pl ? "Notatka" : "Note");
  return (
    <aside
      className={`lb-note-card${side ? " lb-note-card--side" : ""}${working ? " is-working" : ""}`}
      aria-label={label}
    >
      {element.title && <h3>{element.title}</h3>}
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
  const extraWaiting = state.strip
    ? hasCompare
      ? Math.max(0, state.strip.waiting - 1)
      : state.strip.waiting
    : 0;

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
              <strong>{state.strip.done}</strong>{" "}
              {pl ? pluralPl(state.strip.done, "skończona", "skończone", "skończonych") : "done"}
            </span>
            <span className="lb-strip-chip">
              <span className="lb-dot lb-dot--working" aria-hidden="true" />
              <strong>{state.strip.working}</strong> {pl ? "w toku" : "working"}
            </span>
            {extraWaiting > 0 && (
              <span className="lb-strip-chip">
                <span className="lb-dot lb-dot--waiting" aria-hidden="true" />
                <strong>{extraWaiting}</strong>{" "}
                {pl
                  ? hasCompare
                    ? `jeszcze ${pluralPl(extraWaiting, "czeka", "czekają", "czeka")}`
                    : pluralPl(extraWaiting, "czeka", "czekają", "czeka")
                  : hasCompare
                    ? "more waiting"
                    : "waiting"}
              </span>
            )}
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
            return <NoteBlock key={el.id} element={el} locale={locale} />;
        }
      })}
    </div>
  );
}
