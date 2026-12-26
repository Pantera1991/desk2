/**
 * Incremental streaming parser for agent replies containing `@@board {...}` step lines.
 * - Lines starting with `@@board ` are parsed as BoardStep JSON and stripped from spoken text.
 * - Works cleanly across arbitrary chunk boundaries (including 1-byte chunks).
 * - Malformed, truncated, oversized, or unknown steps are silently ignored without breaking prose or the board.
 */
import { BOARD_LIMITS, sanitizeStep, type BoardStep } from "./types";

export const BOARD_LINE_PREFIX = "@@board ";

export interface BoardStreamState {
  /** Unterminated tail of the current incoming line. */
  lineBuffer: string;
  /** Number of completed prose sentences seen so far in this reply. */
  sentenceIndex: number;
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
  return { lineBuffer: "", sentenceIndex: 0, acceptedSteps: 0, skippedLines: 0 };
}

/** Count sentence endings in a line of spoken prose (`.`, `!`, `?`, `…` followed by space or EOL). */
function countSentences(text: string): number {
  const matches = text.match(/[.!?…]+(?=\s|$)/g);
  return matches ? matches.length : 0;
}

function processCompleteLine(
  line: string,
  state: BoardStreamState,
  steps: (BoardStep & { at: number })[],
  spoken: string[],
): void {
  const trimmedStart = line.trimStart();
  if (trimmedStart.startsWith(BOARD_LINE_PREFIX)) {
    if (state.acceptedSteps >= BOARD_LIMITS.maxStepsPerTurn) {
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
        const at = step.at ?? state.sentenceIndex;
        steps.push({ ...step, at });
        state.acceptedSteps += 1;
      } else {
        state.skippedLines += 1;
      }
    } catch {
      state.skippedLines += 1;
    }
    return;
  }

  // Ordinary spoken prose line
  spoken.push(line);
  state.sentenceIndex += countSentences(line);
}

/** Feed the next streamed text chunk from the agent. */
export function feedBoardStream(prev: BoardStreamState, chunk: string): BoardStreamResult {
  const state: BoardStreamState = { ...prev };
  const steps: (BoardStep & { at: number })[] = [];
  const spoken: string[] = [];

  if (!chunk) return { state, spokenDelta: "", steps };

  const combined = state.lineBuffer + chunk;
  const lines = combined.split(/\r?\n/);
  state.lineBuffer = lines.pop() ?? "";

  for (const line of lines) {
    processCompleteLine(line, state, steps, spoken);
  }

  // Guard against an absurdly long unterminated board line eating memory
  if (state.lineBuffer.length > BOARD_LIMITS.maxLineBytes * 2 && state.lineBuffer.trimStart().startsWith(BOARD_LINE_PREFIX)) {
    state.lineBuffer = "";
    state.skippedLines += 1;
  }

  return {
    state,
    spokenDelta: spoken.length ? spoken.join("\n") + "\n" : "",
    steps,
  };
}

/** Flush the tail buffer at the end of an agent turn. Truncated board JSON is safely dropped. */
export function flushBoardStream(prev: BoardStreamState): BoardStreamResult {
  const state: BoardStreamState = { ...prev };
  const steps: (BoardStep & { at: number })[] = [];
  const spoken: string[] = [];

  if (state.lineBuffer.length > 0) {
    const tail = state.lineBuffer;
    state.lineBuffer = "";
    processCompleteLine(tail, state, steps, spoken);
  }

  return {
    state,
    spokenDelta: spoken.join("\n"),
    steps,
  };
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
