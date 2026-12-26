import { useState } from "react";
import {
  describeBoard,
  setBoardSliderValue,
  type BoardState,
} from "@desk2/protocol";
import { LiveBoard } from "./LiveBoard";
import "@/styles/live-board.css";

export interface BoardConversationCardProps {
  /** Saved board state from the conversation. */
  initialState: BoardState;
  /** Optional controlled state change hook (e.g. persist updated slider state in Stage 2). */
  onStateChange?: (next: BoardState) => void;
  reducedMotion?: boolean;
  locale?: "pl" | "en";
}

/**
 * Standalone "Tablica z tej rozmowy" card.
 * Kept separate from `components/chat` during Stage 1; in Stage 2 it plugs into chat turn rendering.
 */
export function BoardConversationCard({
  initialState,
  onStateChange,
  reducedMotion = false,
  locale = "pl",
}: BoardConversationCardProps) {
  const pl = locale === "pl";
  const [board, setBoard] = useState<BoardState>(initialState);
  const [open, setOpen] = useState(!initialState.folded);

  const handleSlider = (sliderId: string, value: number) => {
    setBoard((prev) => {
      const next = setBoardSliderValue(prev, sliderId, value);
      onStateChange?.(next);
      return next;
    });
  };

  const summary = board.foldedSummary || describeBoard({ ...board, folded: false }, locale);

  return (
    <article className="lb-conv-card" aria-label={pl ? "Tablica z tej rozmowy" : "Board from this conversation"}>
      <div className="lb-conv-head">
        <div className="lb-conv-mini" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        <div className="lb-conv-info">
          <h3>{pl ? "Tablica z tej rozmowy" : "Board from this conversation"}</h3>
          <p className="lb-num">{summary}</p>
        </div>
        <button
          type="button"
          className={open ? "btn-ghost btn-sm" : "btn-primary btn-sm"}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? (pl ? "Zwiń tablicę" : "Fold board") : (pl ? "Otwórz tablicę" : "Open board")}
        </button>
      </div>

      {open && (
        <LiveBoard
          state={{ ...board, folded: false }}
          onSliderChange={handleSlider}
          reducedMotion={reducedMotion}
          locale={locale}
        />
      )}
    </article>
  );
}
