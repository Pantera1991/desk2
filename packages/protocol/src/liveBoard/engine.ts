/**
 * Framework-agnostic Live Board state engine:
 * - Pure step reducer (add, update, mark, collapse, undo) with hard limits
 * - Sentence-synchronized queue: late steps for an already-started sentence apply immediately,
 *   and `finishBoardTurn` flushes any remaining steps once the last sentence ends
 * - Clean barge-in interruption that preserves human-driven slider moves
 * - Screen-reader descriptions (current state + concise change announcements) in PL and EN
 */
import { diffSuffixLabel, evaluateComparison, formatBoardAmount, winnerBadgeLabel } from "./math";
import { pluralPl } from "./plurals";
import {
  BOARD_LIMITS,
  createEmptyBoard,
  sanitizeStep,
  snapSlider,
  type BoardCompareElement,
  type BoardElement,
  type BoardSliderElement,
  type BoardState,
  type BoardStep,
  type BoardTasksElement,
} from "./types";

export interface BoardSession {
  state: BoardState;
  /** Undo history stack (bounded by BOARD_LIMITS.maxHistory). */
  history: BoardState[];
  /** Steps waiting to be revealed when their pinned sentence starts speaking. */
  pending: (BoardStep & { at: number })[];
  /** Snapshot taken right before the currently spoken sentence began, for clean rollback on interruption. */
  beforeCurrentSentence: BoardState | null;
  /** Highest sentence index revealed in the current turn (-1 before any sentence). */
  revealedSentence: number;
  /** Slider values set directly by the user; preserved across barge-in interruption and undo. */
  userSliderValues: Record<string, number>;
}

function cloneBoard(state: BoardState): BoardState {
  return JSON.parse(JSON.stringify(state)) as BoardState;
}

export function createBoardSession(initial?: BoardState): BoardSession {
  return {
    state: initial ? cloneBoard(initial) : createEmptyBoard(),
    history: [],
    pending: [],
    beforeCurrentSentence: null,
    revealedSentence: -1,
    userSliderValues: {},
  };
}

export function getSlidersMap(state: BoardState): Map<string, BoardSliderElement> {
  const map = new Map<string, BoardSliderElement>();
  for (const el of state.elements) {
    if (el.kind === "slider") map.set(el.id, el);
  }
  return map;
}

/** Pure single-step reducer. Invalid steps are ignored safely. */
export function applyBoardStep(
  prev: BoardState,
  rawStep: BoardStep,
  history: readonly BoardState[] = [],
  now = Date.now(),
): { state: BoardState; history: BoardState[] } {
  const step = sanitizeStep(rawStep);
  if (!step) return { state: prev, history: [...history] };

  if (step.op === "undo") {
    const count = Math.max(1, step.steps ?? 1);
    if (step.targetId) {
      // Targeted recoil/cancel on a task tile or mark without wiping unrelated board state
      const next = cloneBoard(prev);
      next.updatedAt = now;
      next.elements = next.elements.map((el) => {
        if (el.kind === "tasks" && el.startingId === step.targetId) {
          return { ...el, startingId: undefined, recoiledId: step.targetId };
        }
        return el;
      });
      next.marks = next.marks.filter((m) => m.targetId !== step.targetId || m.kind !== "underline");
      return { state: next, history: [...history] };
    }
    if (!history.length) return { state: prev, history: [] };
    const idx = Math.max(0, history.length - count);
    const restored = cloneBoard(history[idx]);
    restored.updatedAt = now;
    return { state: restored, history: history.slice(0, idx) };
  }

  // Validate formula compare elements require either an explicit quantity or an existing slider on the board
  if (step.op === "add" && step.element.kind === "compare") {
    const hasFormula = step.element.items.some((i) => i.pricing.kind === "formula");
    if (hasFormula && step.element.quantity === undefined) {
      const hasSlider =
        Boolean(step.element.sliderId) &&
        prev.elements.some((e) => e.kind === "slider" && e.id === step.element.sliderId);
      if (!hasSlider) {
        return { state: prev, history: [...history] };
      }
    }
  }

  const nextHistory = [...history.slice(-(BOARD_LIMITS.maxHistory - 1)), cloneBoard(prev)];
  const next = cloneBoard(prev);
  next.interrupted = false;
  next.updatedAt = now;

  switch (step.op) {
    case "add": {
      const existingIdx = next.elements.findIndex((e) => e.id === step.element.id);
      if (existingIdx >= 0) {
        next.elements[existingIdx] = step.element;
      } else if (next.elements.length < BOARD_LIMITS.maxElements) {
        next.elements.push(step.element);
      }
      if (step.element.kind === "compare" || step.element.kind === "tasks") {
        if (step.element.title) next.title = step.element.title;
      }
      next.folded = false;
      return { state: next, history: nextHistory };
    }

    case "update": {
      const idx = next.elements.findIndex((e) => e.id === step.id);
      if (step.patch.strip !== undefined) {
        next.strip = step.patch.strip ?? undefined;
      }
      if (step.patch.removeId) {
        next.elements = next.elements.filter((e) => e.id !== step.patch.removeId);
        next.marks = next.marks.filter((m) => m.targetId !== step.patch.removeId && m.toId !== step.patch.removeId);
        if (idx < 0) return { state: next, history: nextHistory };
      }
      if (idx < 0) return { state: next, history: nextHistory };

      const target = next.elements[idx];
      if (target.kind === "slider" && step.patch.value !== undefined) {
        next.elements[idx] = {
          ...target,
          value: snapSlider(step.patch.value, target.min, target.max, target.step),
        };
      } else if (target.kind === "compare") {
        next.elements[idx] = {
          ...target,
          ...(step.patch.title !== undefined && { title: step.patch.title }),
          ...(step.patch.quantity !== undefined && { quantity: step.patch.quantity }),
          ...(step.patch.better !== undefined && { better: step.patch.better }),
          ...(step.patch.chosenId !== undefined && { chosenId: step.patch.chosenId ?? undefined }),
          ...(step.patch.showWinner !== undefined && { showWinner: step.patch.showWinner }),
          ...(step.patch.showBracket !== undefined && { showBracket: step.patch.showBracket }),
        };
      } else if (target.kind === "note") {
        const noteStatus =
          step.patch.status === "idle" || step.patch.status === "working" || step.patch.status === "done"
            ? step.patch.status
            : target.status;
        next.elements[idx] = {
          ...target,
          ...(step.patch.title !== undefined && { title: step.patch.title }),
          ...(step.patch.text !== undefined && { text: step.patch.text }),
          ...(noteStatus !== undefined && { status: noteStatus }),
          ...(step.patch.statusLabel !== undefined && { statusLabel: step.patch.statusLabel }),
        };
      } else if (target.kind === "tasks") {
        const items = [...target.items];
        if (step.patch.addTask && items.length < BOARD_LIMITS.maxTasksPerGroup * 3) {
          const existingTask = items.findIndex((t) => t.id === step.patch.addTask!.id);
          if (existingTask >= 0) items[existingTask] = step.patch.addTask;
          else items.push(step.patch.addTask);
        }
        next.elements[idx] = {
          ...target,
          items,
          ...(step.patch.title !== undefined && { title: step.patch.title }),
          ...(step.patch.startingId !== undefined && { startingId: step.patch.startingId ?? undefined }),
          ...(step.patch.recoiledId !== undefined && { recoiledId: step.patch.recoiledId ?? undefined }),
        };
      }
      return { state: next, history: nextHistory };
    }

    case "mark": {
      if (step.removeId) {
        next.marks = next.marks.filter((m) => m.id !== step.removeId);
        return { state: next, history: nextHistory };
      }
      if (step.mark) {
        const idx = next.marks.findIndex((m) => m.id === step.mark!.id);
        if (idx >= 0) {
          next.marks[idx] = step.mark;
        } else if (next.marks.length < BOARD_LIMITS.maxMarks) {
          next.marks.push(step.mark);
        }
      }
      return { state: next, history: nextHistory };
    }

    case "collapse": {
      if (step.strip) next.strip = step.strip;
      if (step.mode === "strip") {
        // Collapse task overview into the slim summary strip so a focused view (e.g. compare) takes center stage
        const taskEl = next.elements.find((e): e is BoardTasksElement => e.kind === "tasks");
        if (taskEl && !step.strip) {
          const done = taskEl.items.filter((i) => i.status === "done").length + (taskEl.more?.done ?? 0);
          const working = taskEl.items.filter((i) => i.status === "working").length + (taskEl.more?.working ?? 0);
          const waiting = taskEl.items.filter((i) => i.status === "waiting").length + (taskEl.more?.waiting ?? 0);
          next.strip = { done, working, waiting };
        }
        next.elements = next.elements.filter((e) => e.kind !== "tasks");
        next.marks = next.marks.filter((m) => {
          const stillExists = next.elements.some((e) => e.id === m.targetId);
          return stillExists;
        });
        next.folded = false;
      } else if (step.mode === "card") {
        next.folded = true;
        if (step.summary) next.foldedSummary = step.summary;
      } else if (step.mode === "open") {
        next.folded = false;
      }
      return { state: next, history: nextHistory };
    }
  }
}

function reapplyUserSliders(state: BoardState, userSliderValues: Record<string, number>, now: number): BoardState {
  let out = state;
  for (const [id, val] of Object.entries(userSliderValues)) {
    out = setBoardSliderValue(out, id, val, now);
  }
  return out;
}

/** Begin a new assistant turn on an existing board session. */
export function startBoardTurn(session: BoardSession): BoardSession {
  return {
    ...session,
    pending: [],
    beforeCurrentSentence: null,
    revealedSentence: -1,
  };
}

/**
 * Queue newly streamed steps (pinned to their sentence index `at`).
 * If a step arrives late for a sentence that has already started (`at <= revealedSentence`),
 * it applies immediately so it is never lost waiting for a future sentence.
 */
export function enqueueBoardSteps(
  session: BoardSession,
  steps: readonly (BoardStep & { at: number })[],
  now = Date.now(),
): BoardSession {
  if (!steps.length) return session;

  const immediate: (BoardStep & { at: number })[] = [];
  const later: (BoardStep & { at: number })[] = [];
  for (const step of steps) {
    if (session.revealedSentence >= 0 && step.at <= session.revealedSentence) {
      immediate.push(step);
    } else {
      later.push(step);
    }
  }

  let curState = session.state;
  let curHistory = session.history;
  const beforeCurrentSentence =
    immediate.length > 0 && session.beforeCurrentSentence === null
      ? cloneBoard(session.state)
      : session.beforeCurrentSentence;

  for (const step of immediate) {
    const res = applyBoardStep(curState, step, curHistory, now);
    curState = res.state;
    curHistory = res.history;
  }

  return {
    ...session,
    state: curState,
    history: curHistory,
    pending: later.length ? [...session.pending, ...later] : session.pending,
    beforeCurrentSentence,
  };
}

/** Reveal all queued steps pinned up to and including `sentenceIndex`. */
export function revealBoardSentence(
  session: BoardSession,
  sentenceIndex: number,
  now = Date.now(),
): BoardSession {
  if (sentenceIndex < session.revealedSentence) return session;

  const ready = session.pending.filter((s) => s.at <= sentenceIndex);
  const remaining = session.pending.filter((s) => s.at > sentenceIndex);
  const beforeCurrentSentence =
    sentenceIndex > session.revealedSentence ? cloneBoard(session.state) : session.beforeCurrentSentence;

  let curState = session.state;
  let curHistory = session.history;
  for (const step of ready) {
    const res = applyBoardStep(curState, step, curHistory, now);
    curState = res.state;
    curHistory = res.history;
  }

  return {
    ...session,
    state: curState,
    history: curHistory,
    pending: remaining,
    beforeCurrentSentence,
    revealedSentence: sentenceIndex,
  };
}

/**
 * End the current assistant turn after its final sentence finishes speaking.
 * Reveals every remaining queued step in order, unless the turn was interrupted.
 */
export function finishBoardTurn(session: BoardSession, now = Date.now()): BoardSession {
  if (session.state.interrupted) {
    return {
      ...session,
      pending: [],
      beforeCurrentSentence: null,
    };
  }
  if (!session.pending.length) {
    return {
      ...session,
      beforeCurrentSentence: null,
    };
  }

  const ordered = [...session.pending].sort((a, b) => a.at - b.at);
  let curState = session.state;
  let curHistory = session.history;
  let maxAt = session.revealedSentence;
  for (const step of ordered) {
    if (step.at > maxAt) maxAt = step.at;
    const res = applyBoardStep(curState, step, curHistory, now);
    curState = res.state;
    curHistory = res.history;
  }

  return {
    ...session,
    state: curState,
    history: curHistory,
    pending: [],
    beforeCurrentSentence: null,
    revealedSentence: maxAt,
  };
}

/**
 * Barge-in ("Przerwano"):
 * 1) Reverses any started move from the interrupted sentence (recoils `startingId` / restores pre-sentence motion).
 * 2) Preserves any slider values the human moved by hand during speech.
 * 3) Discards all queued steps belonging to sentences that have not been spoken yet.
 */
export function interruptBoard(session: BoardSession, now = Date.now()): BoardSession {
  const startedTasks = session.state.elements.find(
    (e): e is BoardTasksElement => e.kind === "tasks" && Boolean(e.startingId),
  );
  const recoiledId = startedTasks?.startingId;

  let nextState = session.beforeCurrentSentence ? cloneBoard(session.beforeCurrentSentence) : cloneBoard(session.state);
  if (recoiledId) {
    nextState = {
      ...nextState,
      elements: nextState.elements.map((el) =>
        el.kind === "tasks" ? { ...el, startingId: undefined, recoiledId } : el,
      ),
      marks: nextState.marks.filter((m) => !(m.kind === "underline" && m.targetId === recoiledId)),
    };
  }
  nextState = reapplyUserSliders(nextState, session.userSliderValues, now);
  nextState.interrupted = true;
  nextState.updatedAt = now;

  return {
    ...session,
    state: nextState,
    history: session.history,
    pending: [],
    beforeCurrentSentence: null,
    revealedSentence: session.revealedSentence,
  };
}

/** Live user slider drag on a BoardState: snaps value and keeps comparisons recalculated automatically. */
export function setBoardSliderValue(state: BoardState, sliderId: string, value: number, now = Date.now()): BoardState {
  const idx = state.elements.findIndex((e) => e.id === sliderId && e.kind === "slider");
  if (idx < 0) return state;
  const slider = state.elements[idx] as BoardSliderElement;
  const nextVal = snapSlider(value, slider.min, slider.max, slider.step);
  if (nextVal === slider.value) return state;

  const elements = state.elements.map((el, i): BoardElement => {
    if (i === idx) return { ...slider, value: nextVal };
    if (el.kind === "compare" && el.sliderId === sliderId) {
      return { ...el, showWinner: true, showBracket: true };
    }
    return el;
  });

  return { ...state, elements, updatedAt: now };
}

/**
 * Live user slider drag on a BoardSession.
 * Propagates the human's choice into rollback snapshots (`beforeCurrentSentence` and `history`)
 * so interrupting Desk or undoing a step never erases what the human moved by hand.
 */
export function setSessionSliderValue(
  session: BoardSession,
  sliderId: string,
  value: number,
  now = Date.now(),
): BoardSession {
  const slider = session.state.elements.find(
    (e): e is BoardSliderElement => e.kind === "slider" && e.id === sliderId,
  );
  if (!slider) return session;

  const snapped = snapSlider(value, slider.min, slider.max, slider.step);
  const nextState = setBoardSliderValue(session.state, sliderId, snapped, now);
  const nextBefore = session.beforeCurrentSentence
    ? setBoardSliderValue(session.beforeCurrentSentence, sliderId, snapped, now)
    : null;
  const nextHistory = session.history.map((snap) => setBoardSliderValue(snap, sliderId, snapped, now));

  return {
    ...session,
    state: nextState,
    beforeCurrentSentence: nextBefore,
    history: nextHistory,
    userSliderValues: { ...session.userSliderValues, [sliderId]: snapped },
  };
}

/** Toggle folded "Tablica z tej rozmowy" card state without losing elements or slider values. */
export function setBoardFolded(state: BoardState, folded: boolean, now = Date.now()): BoardState {
  return { ...state, folded, updatedAt: now };
}

/** Plain-language summary of the whole board for screen readers. */
export function describeBoard(state: BoardState, locale: "pl" | "en" = "pl"): string {
  const pl = locale === "pl";
  if (state.folded) {
    const base = pl ? "Tablica zwinięta do karty." : "Board folded into a card.";
    return state.foldedSummary ? `${base} ${state.foldedSummary}` : base;
  }

  const defaultTitle = pl ? "Żywa tablica" : "Live Board";
  const parts: string[] = [state.title || defaultTitle];
  if (state.interrupted) {
    parts.push(pl ? "Przerwano, ruch cofnięty." : "Interrupted, move rolled back.");
  }

  const sliders = getSlidersMap(state);
  for (const el of state.elements) {
    switch (el.kind) {
      case "tasks": {
        const done = el.items.filter((i) => i.status === "done").length + (el.more?.done ?? 0);
        const working = el.items.filter((i) => i.status === "working").length + (el.more?.working ?? 0);
        const waiting = el.items.filter((i) => i.status === "waiting").length + (el.more?.waiting ?? 0);
        parts.push(
          pl
            ? `Sprawy: ${done} ${pluralPl(done, "skończona", "skończone", "skończonych")}, ${working} w toku, ${waiting} ${pluralPl(waiting, "czeka", "czekają", "czeka")} na decyzję.`
            : `Tasks: ${done} done, ${working} in progress, ${waiting} waiting for decision.`,
        );
        break;
      }
      case "compare": {
        const ev = evaluateComparison(el, sliders);
        const qtyUnit = el.quantityUnit ? ` ${el.quantityUnit}` : "";
        const qtyTxt = ev.quantity !== null
          ? (pl ? ` dla ${ev.quantity}${qtyUnit}` : ` for ${ev.quantity}${qtyUnit}`)
          : "";
        const rows = ev.items.map((i) => `${i.label}: ${formatBoardAmount(i.value, ev.unit)}`).join(", ");
        const win = ev.items.find((i) => i.id === ev.winnerId);
        const badge = winnerBadgeLabel(ev.better, ev.unit, locale);
        const diffWord = diffSuffixLabel(ev.better, locale);
        let winTxt = "";
        if (ev.better !== "none") {
          if (ev.isTie) {
            winTxt = pl ? "Remis." : "Tie.";
          } else if (win && ev.savings > 0 && badge) {
            winTxt = `${badge}: ${win.label}, ${formatBoardAmount(ev.savings, ev.unit)} ${diffWord}.`;
          } else if (win && badge) {
            winTxt = `${badge}: ${win.label}.`;
          }
        }
        parts.push(`${el.title}${qtyTxt}: ${rows}. ${winTxt}`.trim());
        break;
      }
      case "list":
        parts.push(`${el.title}: ${el.items.map((i) => i.label).join(", ")}.`);
        break;
      case "timeline":
        parts.push(`${el.title}: ${el.items.map((i) => i.label).join(" → ")}.`);
        break;
      case "note": {
        const noteTitle = el.title || (pl ? "Notatka" : "Note");
        parts.push(`${noteTitle}: ${el.text}`);
        break;
      }
      case "slider":
        break;
    }
  }

  return parts.join(" ");
}

/** Short live-region announcement describing what changed between `prev` and `next`. */
export function describeBoardChange(prev: BoardState, next: BoardState, locale: "pl" | "en" = "pl"): string {
  const pl = locale === "pl";
  if (!prev.interrupted && next.interrupted) {
    return pl ? "Przerwano. Desk cofnął zaczęty ruch i słucha." : "Interrupted. Desk rolled back the started move and listens.";
  }
  if (!prev.folded && next.folded) {
    return pl ? "Tablica zwinięta do karty w rozmowie." : "Board folded into a conversation card.";
  }
  if (prev.folded && !next.folded) {
    return pl ? "Otwarto tablicę." : "Board opened.";
  }

  // Slider value changed -> announce recalculated winner & savings
  const prevSliders = getSlidersMap(prev);
  const nextSliders = getSlidersMap(next);
  for (const [id, sl] of nextSliders) {
    const before = prevSliders.get(id);
    if (before && before.value !== sl.value) {
      const cmp = next.elements.find((e): e is BoardCompareElement => e.kind === "compare" && e.sliderId === id);
      if (cmp) {
        const ev = evaluateComparison(cmp, nextSliders);
        if (ev.better === "none") return `${sl.label}: ${sl.value}.`;
        const win = ev.items.find((i) => i.id === ev.winnerId);
        if (ev.isTie) {
          return pl ? `${sl.label}: ${sl.value}. Remis.` : `${sl.label}: ${sl.value}. Tie.`;
        }
        const badge = winnerBadgeLabel(ev.better, ev.unit, locale);
        const diffWord = diffSuffixLabel(ev.better, locale);
        if (win && badge) {
          return `${sl.label}: ${sl.value}. ${badge} ${win.label}: ${formatBoardAmount(win.value, ev.unit)}, ${formatBoardAmount(ev.savings, ev.unit)} ${diffWord}.`;
        }
      }
      return `${sl.label}: ${sl.value}.`;
    }
  }

  // New element added
  const added = next.elements.find((e) => !prev.elements.some((p) => p.id === e.id));
  if (added) {
    if (added.kind === "compare") return pl ? `Porównanie: ${added.title}.` : `Comparison: ${added.title}.`;
    if (added.kind === "note") {
      const noteTitle = added.title || (pl ? "Notatka" : "Note");
      return pl ? `Dodano: ${noteTitle}.` : `Added: ${noteTitle}.`;
    }
    if (added.kind === "tasks") return pl ? "Pokazano sprawy z dzisiaj." : "Showing today's tasks.";
  }

  // New mark added
  const addedMark = next.marks.find((m) => !prev.marks.some((p) => p.id === m.id));
  if (addedMark) {
    if (addedMark.kind === "circle") return pl ? "Zaznaczono kółkiem sprawę do decyzji." : "Circled item waiting for decision.";
    if (addedMark.kind === "check") return pl ? "Zaznaczono wybór ptaszkiem." : "Checked selection.";
    if (addedMark.kind === "arrow") return pl ? "Wskazano wyróżnioną pozycję." : "Pointed to highlighted item.";
  }

  return "";
}
