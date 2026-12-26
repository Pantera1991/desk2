import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEMO_SCENE_CUES,
  createBoardSession,
  enqueueBoardSteps,
  interruptBoard,
  restoreBoard,
  revealBoardSentence,
  serializeBoard,
  setBoardFolded,
  setBoardSliderValue,
  type BoardSession,
} from "@desk2/protocol";
import { BoardConversationCard } from "./BoardConversationCard";
import { LiveBoard } from "./LiveBoard";
import "@/styles/live-board.css";

function replayToCue(cueIndex: number): BoardSession {
  let session = createBoardSession();
  const last = Math.max(0, Math.min(DEMO_SCENE_CUES.length - 1, cueIndex));
  for (let i = 0; i <= last; i++) {
    const cue = DEMO_SCENE_CUES[i];
    if (cue.interrupt) {
      session = interruptBoard(session, i * 1000);
      continue;
    }
    if (cue.steps) {
      session = enqueueBoardSteps(
        session,
        cue.steps.map((s) => ({ ...s, at: 0 })),
      );
      session = revealBoardSentence(session, 0, i * 1000);
      session = { ...session, revealedSentence: -1 };
    }
  }
  return session;
}

/**
 * Standalone non-Tauri preview of the Live Board running purely from protocol BoardSteps.
 * Open via `pnpm --filter @desk2/desktop dev` -> `/live-board.html`.
 */
export function LiveBoardPreview() {
  const [cueIdx, setCueIdx] = useState(8); // Default ready frame: 300 paczek comparison with bracket
  const [session, setSession] = useState<BoardSession>(() => replayToCue(8));
  const [playing, setPlaying] = useState(false);
  const [theme, setTheme] = useState<"obsidian" | "light">("obsidian");
  const [reducedMotion, setReducedMotion] = useState(false);
  const [snapshotNote, setSnapshotNote] = useState("");
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const jumpTo = useCallback((idx: number) => {
    stopTimer();
    setPlaying(false);
    setCueIdx(idx);
    setSession(replayToCue(idx));
  }, [stopTimer]);

  useEffect(() => {
    if (!playing) return;
    if (cueIdx >= DEMO_SCENE_CUES.length - 1) {
      setPlaying(false);
      return;
    }
    const cur = DEMO_SCENE_CUES[cueIdx];
    const next = DEMO_SCENE_CUES[cueIdx + 1];
    const waitMs = Math.max(400, Math.round((next.atSec - cur.atSec) * 1000));
    timerRef.current = window.setTimeout(() => {
      const nextIdx = cueIdx + 1;
      setCueIdx(nextIdx);
      setSession((prev) => {
        if (next.interrupt) return interruptBoard(prev, Date.now());
        if (!next.steps) return prev;
        const queued = enqueueBoardSteps(prev, next.steps.map((s) => ({ ...s, at: 0 })));
        const revealed = revealBoardSentence(queued, 0, Date.now());
        return { ...revealed, revealedSentence: -1 };
      });
    }, waitMs);
    return stopTimer;
  }, [playing, cueIdx, stopTimer]);

  const startPlay = () => {
    if (playing) {
      stopTimer();
      setPlaying(false);
      return;
    }
    if (cueIdx >= DEMO_SCENE_CUES.length - 1) {
      setCueIdx(0);
      setSession(replayToCue(0));
    }
    setPlaying(true);
  };

  const replay = () => {
    stopTimer();
    setCueIdx(0);
    setSession(replayToCue(0));
    setPlaying(true);
  };

  const handleSlider = (sliderId: string, value: number) => {
    stopTimer();
    setPlaying(false);
    setSession((prev) => ({
      ...prev,
      state: setBoardSliderValue(prev.state, sliderId, value, Date.now()),
    }));
  };

  const handleToggleFold = (folded: boolean) => {
    setSession((prev) => ({
      ...prev,
      state: setBoardFolded(prev.state, folded, Date.now()),
    }));
  };

  const testSaveRestore = () => {
    const raw = serializeBoard(session.state);
    const restored = restoreBoard(raw);
    if (restored) {
      setSession((prev) => ({ ...prev, state: restored }));
      setSnapshotNote(`Zapisano i odtworzono (${raw.length} B)`);
    }
  };

  const cue = DEMO_SCENE_CUES[cueIdx];

  return (
    <div className="lb-preview-page">
      <header className="lb-preview-bar">
        <span className="lb-preview-title">Żywa tablica · podgląd bez Tauri</span>
        <button type="button" className="btn-primary btn-sm" onClick={startPlay}>
          {playing ? "Pauza" : "Odtwórz scenę"}
        </button>
        <button type="button" className="btn-ghost btn-sm" onClick={replay}>
          Jeszcze raz
        </button>
        <button
          type="button"
          className="btn-ghost btn-sm"
          disabled={cueIdx <= 0}
          onClick={() => jumpTo(cueIdx - 1)}
        >
          Poprzedni krok
        </button>
        <button
          type="button"
          className="btn-ghost btn-sm"
          disabled={cueIdx >= DEMO_SCENE_CUES.length - 1}
          onClick={() => jumpTo(cueIdx + 1)}
        >
          Następny krok
        </button>
        <button type="button" className="btn-ghost btn-sm" onClick={testSaveRestore}>
          Zapisz i odtwórz stan
        </button>

        <div className="seg" role="group" aria-label="Motyw">
          <button type="button" aria-pressed={theme === "obsidian"} onClick={() => setTheme("obsidian")}>
            Ciemny
          </button>
          <button type="button" aria-pressed={theme === "light"} onClick={() => setTheme("light")}>
            Jasny
          </button>
        </div>

        <div className="seg" role="group" aria-label="Ruch">
          <button type="button" aria-pressed={!reducedMotion} onClick={() => setReducedMotion(false)}>
            Zwykły ruch
          </button>
          <button type="button" aria-pressed={reducedMotion} onClick={() => setReducedMotion(true)}>
            Ograniczony ruch
          </button>
        </div>
      </header>

      <main className="lb-preview-main">
        <div className="lb-preview-caption" role="status" aria-live="polite">
          <div>
            <span className={`lb-preview-who${cue.bargeIn ? " is-barge" : cue.speaker === "user" ? " is-user" : ""}`}>
              {cue.bargeIn ? "Ty (wchodzisz w słowo)" : cue.speaker === "user" ? "Ty" : "Desk"}
            </span>
            <div>{cue.caption}</div>
          </div>
          <span className="lb-source lb-num">
            Krok {cueIdx + 1} / {DEMO_SCENE_CUES.length}
            {snapshotNote ? ` · ${snapshotNote}` : ""}
          </span>
        </div>

        {session.state.folded ? (
          <BoardConversationCard
            key={session.state.updatedAt}
            initialState={session.state}
            onStateChange={(next) => setSession((prev) => ({ ...prev, state: next }))}
            reducedMotion={reducedMotion}
          />
        ) : (
          <LiveBoard
            state={session.state}
            onSliderChange={handleSlider}
            onToggleFold={handleToggleFold}
            reducedMotion={reducedMotion}
          />
        )}
      </main>
    </div>
  );
}
