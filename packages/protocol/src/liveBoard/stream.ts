/**
 * Incremental streaming parser for agent replies containing `@@board {...}` step lines.
 * - Lines starting with `@@board ` are parsed as BoardStep JSON and stripped from spoken text.
 * - Spoken prose streams out immediately (without waiting for `\n`) as soon as a line's prefix
 *   can no longer match `@@board `.
 * - Works cleanly across arbitrary chunk boundaries (including 1-char chunks); a split `@@board `
 *   prefix never leaks into spoken text.
 * - `at` is optional on steps: omitted `at` binds to the sentence immediately preceding the step
 *   (or sentence 0 if emitted at the very start of the reply).
 */
import { BOARD_LIMITS, sanitizeStep, type BoardStep } from "./types";

export const BOARD_LINE_PREFIX = "@@board ";

export type BoardStreamLineMode = "unknown" | "prose" | "board";

export interface BoardStreamState {
  /** Buffered characters of the current line when in "unknown" or "board" mode. */
  lineBuffer: string;
  /** Current line classification so prose streams out immediately without waiting for newline. */
  lineMode: BoardStreamLineMode;
  /** Number of completed prose sentences seen so far in this reply. */
  completedSentences: number;
  /** True when non-whitespace prose has started after the last sentence boundary. */
  inSentence: boolean;
  /** True when the previous emitted prose character was sentence-ending punctuation (`.!?…`). */
  pendingBoundary: boolean;
  /** Count of accepted board steps in this turn (bounded by maxStepsPerTurn). */
  acceptedSteps: number;
  /** Count of skipped malformed/unknown board lines (useful for diagnostics/tests). */
  skippedLines: number;
}

export interface BoardStreamResult {
  state: BoardStreamState;
  /** Clean text safe to speak aloud or show in captions (all `@@board` lines removed). */
  spokenDelta: string;
  /** Validated board steps parsed from complete lines in this chunk, each pinned to a sentence index. */
  steps: (BoardStep & { at: number })[];
}

export function createBoardStream(): BoardStreamState {
  return {
    lineBuffer: "",
    lineMode: "unknown",
    completedSentences: 0,
    inSentence: false,
    pendingBoundary: false,
    acceptedSteps: 0,
    skippedLines: 0,
  };
}

/** Sentence index for a step without explicit `at`: the sentence immediately preceding it (or 0 at start). */
function implicitStepSentence(state: BoardStreamState): number {
  if (state.inSentence) return state.completedSentences;
  return Math.max(0, state.completedSentences - 1);
}

const SENTENCE_PUNCT = new Set([".", "!", "?", "…"]);

/** Update streaming sentence counters for newly emitted spoken prose characters. */
function trackProseChars(state: BoardStreamState, text: string): void {
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\r") continue;
    const isWs = ch === " " || ch === "\t" || ch === "\n";
    if (isWs) {
      if (state.pendingBoundary) {
        state.completedSentences += 1;
        state.inSentence = false;
        state.pendingBoundary = false;
      }
      continue;
    }
    if (SENTENCE_PUNCT.has(ch)) {
      if (state.inSentence || state.pendingBoundary) {
        state.pendingBoundary = true;
      }
    } else {
      state.pendingBoundary = false;
      state.inSentence = true;
    }
  }
}

function finalizeBoardLine(
  rawLine: string,
  state: BoardStreamState,
  steps: (BoardStep & { at: number })[],
): void {
  // Close a sentence that ended right at the newline before this board line
  if (state.pendingBoundary) {
    state.completedSentences += 1;
    state.inSentence = false;
    state.pendingBoundary = false;
  }

  const trimmedStart = rawLine.trimStart();
  if (state.acceptedSteps >= BOARD_LIMITS.maxStepsPerTurn) {
    state.skippedLines += 1;
    return;
  }
  if (!trimmedStart.startsWith(BOARD_LINE_PREFIX)) {
    state.skippedLines += 1;
    return;
  }
  const payload = trimmedStart.slice(BOARD_LINE_PREFIX.length).trim();
  if (!payload || payload.length > BOARD_LIMITS.maxLineBytes) {
    state.skippedLines += 1;
    return;
  }
  try {
    const parsed = JSON.parse(payload);
    const step = sanitizeStep(parsed);
    if (step) {
      const at = step.at ?? implicitStepSentence(state);
      steps.push({ ...step, at });
      state.acceptedSteps += 1;
    } else {
      state.skippedLines += 1;
    }
  } catch {
    state.skippedLines += 1;
  }
}

function isPotentialBoardPrefix(text: string): boolean {
  const trimmed = text.trimStart();
  if (trimmed.length === 0) return true; // Leading spaces could precede "@@board "
  return BOARD_LINE_PREFIX.startsWith(trimmed);
}

/** Feed the next streamed text chunk from the agent. */
export function feedBoardStream(prev: BoardStreamState, chunk: string): BoardStreamResult {
  const state: BoardStreamState = { ...prev };
  const steps: (BoardStep & { at: number })[] = [];
  let spokenDelta = "";

  if (!chunk) return { state, spokenDelta, steps };

  const emitProse = (text: string) => {
    if (!text) return;
    spokenDelta += text;
    trackProseChars(state, text);
  };

  for (let i = 0; i < chunk.length; i++) {
    const ch = chunk[i];
    if (ch === "\r") continue;

    if (ch === "\n") {
      if (state.lineMode === "board") {
        finalizeBoardLine(state.lineBuffer, state, steps);
      } else if (state.lineMode === "prose") {
        emitProse("\n");
      } else {
        // Still "unknown" at EOL: either empty/whitespace line or incomplete "@@bo" prefix
        const trimmed = state.lineBuffer.trimStart();
        if (trimmed.length > 0 && BOARD_LINE_PREFIX.startsWith(trimmed)) {
          // Truncated "@@board " prefix line: never leak into speech
          state.skippedLines += 1;
        } else {
          emitProse(state.lineBuffer + "\n");
        }
      }
      state.lineBuffer = "";
      state.lineMode = "unknown";
      continue;
    }

    if (state.lineMode === "prose") {
      emitProse(ch);
      continue;
    }

    if (state.lineMode === "board") {
      if (state.lineBuffer.length <= BOARD_LIMITS.maxLineBytes * 2) {
        state.lineBuffer += ch;
      }
      continue;
    }

    // state.lineMode === "unknown"
    state.lineBuffer += ch;
    const trimmed = state.lineBuffer.trimStart();
    if (trimmed.startsWith(BOARD_LINE_PREFIX)) {
      state.lineMode = "board";
    } else if (!isPotentialBoardPrefix(state.lineBuffer)) {
      state.lineMode = "prose";
      const release = state.lineBuffer;
      state.lineBuffer = "";
      emitProse(release);
    }
  }

  return { state, spokenDelta, steps };
}

/** Flush the tail buffer at the end of an agent turn. Truncated board lines are safely dropped. */
export function flushBoardStream(prev: BoardStreamState): BoardStreamResult {
  const state: BoardStreamState = { ...prev };
  const steps: (BoardStep & { at: number })[] = [];
  let spokenDelta = "";

  if (state.lineMode === "board") {
    if (state.lineBuffer.length > 0) {
      finalizeBoardLine(state.lineBuffer, state, steps);
    }
  } else if (state.lineMode === "unknown" && state.lineBuffer.length > 0) {
    const trimmed = state.lineBuffer.trimStart();
    if (trimmed.length > 0 && BOARD_LINE_PREFIX.startsWith(trimmed)) {
      // Truncated "@@board " prefix at EOF: never leak to speech
      state.skippedLines += 1;
    } else {
      spokenDelta += state.lineBuffer;
      trackProseChars(state, state.lineBuffer);
    }
  }

  if (state.pendingBoundary) {
    state.completedSentences += 1;
    state.inSentence = false;
    state.pendingBoundary = false;
  }

  state.lineBuffer = "";
  state.lineMode = "unknown";

  return { state, spokenDelta, steps };
}

/** Convenience helper to parse a complete multi-line reply at once. */
export function parseBoardReply(fullText: string): { spoken: string; steps: (BoardStep & { at: number })[]; skipped: number } {
  const r1 = feedBoardStream(createBoardStream(), fullText);
  const r2 = flushBoardStream(r1.state);
  return {
    spoken: (r1.spokenDelta + r2.spokenDelta).trim(),
    steps: [...r1.steps, ...r2.steps],
    skipped: r2.state.skippedLines,
  };
}
