/**
 * Organic hand-drawn SVG marks for the Live Board:
 * circle (kółko), arrow (strzałka), bracket (klamra), check (ptaszek), underline (podkreślenie).
 * Drawn from start to end using `pathLength={1}` and `stroke-dashoffset`.
 */

const TONE_COLOR = {
  accent: "var(--accent)",
  done: "var(--emerald)",
  waiting: "var(--amber)",
} as const;

export type HandTone = keyof typeof TONE_COLOR;

export function HandCheck({ tone = "done", size = 18 }: { tone?: HandTone; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 26 24" aria-hidden="true">
      <path
        className="lb-hand-stroke"
        pathLength={1}
        stroke={TONE_COLOR[tone]}
        strokeWidth={2.6}
        d="M3.5 13.2 C6.8 16.4 8.6 18.8 10.1 20.6 C13.8 14.1 18.4 8.4 23.2 4.1"
      />
    </svg>
  );
}

export function HandCircle({ tone = "waiting" }: { tone?: HandTone }) {
  return (
    <svg className="lb-hand-circle" viewBox="0 0 600 76" preserveAspectRatio="none" aria-hidden="true">
      <path
        className="lb-hand-stroke"
        pathLength={1}
        stroke={TONE_COLOR[tone]}
        strokeWidth={2.6}
        d="M24 10 C150 1 460 1 576 11 C598 16 599 61 574 67 C452 75 148 75 24 67 C2 61 1 18 32 7"
      />
    </svg>
  );
}

export function HandUnderline({ tone = "accent" }: { tone?: HandTone }) {
  return (
    <svg className="lb-hand-underline" viewBox="0 0 180 10" preserveAspectRatio="none" aria-hidden="true">
      <path
        className="lb-hand-stroke"
        pathLength={1}
        stroke={TONE_COLOR[tone]}
        strokeWidth={2.4}
        d="M2 7 C48 3 128 3 178 6.5"
      />
    </svg>
  );
}

export function CompareAnnotations({
  count,
  winnerIndex,
  runnerUpIndex,
  showArrow,
  showBracket,
  savingsLabel,
}: {
  count: number;
  winnerIndex: number;
  runnerUpIndex: number;
  showArrow: boolean;
  showBracket: boolean;
  savingsLabel: string;
}) {
  if (count <= 0) return null;
  const colW = 600 / count;
  const centerX = (idx: number) => idx * colW + colW / 2;

  const hasBracket = showBracket && winnerIndex >= 0 && runnerUpIndex >= 0 && winnerIndex !== runnerUpIndex;
  const leftIdx = Math.min(winnerIndex, runnerUpIndex);
  const rightIdx = Math.max(winnerIndex, runnerUpIndex);
  const bx1 = centerX(leftIdx) + 6;
  const bx2 = centerX(rightIdx) - 6;
  const bMid = (bx1 + bx2) / 2;
  const pillLeftPct = ((bMid / 600) * 100).toFixed(1) + "%";

  const hasArrow = showArrow && winnerIndex >= 0;
  const ax = centerX(winnerIndex);
  const aStart = Math.min(588, ax + Math.min(62, colW * 0.34));

  return (
    <div className="lb-ann-band">
      {hasBracket && savingsLabel && (
        <div className="lb-bracket-pill lb-num" style={{ left: pillLeftPct }}>
          {savingsLabel}
        </div>
      )}
      <svg className="lb-ann-svg" viewBox="0 0 600 48" preserveAspectRatio="none" aria-hidden="true">
        {hasBracket && (
          <path
            key={`br-${leftIdx}-${rightIdx}`}
            className="lb-hand-stroke"
            pathLength={1}
            stroke={TONE_COLOR.waiting}
            strokeWidth={2.3}
            d={`M${bx1} 45 C${bx1 + 4} 33 ${bx1 + 20} 33 ${bMid - 12} 32 C${bMid - 4} 32 ${bMid} 26 ${bMid} 23 C${bMid} 26 ${bMid + 4} 32 ${bMid + 12} 32 C${bx2 - 20} 33 ${bx2 - 4} 34 ${bx2} 45`}
          />
        )}
        {hasArrow && (
          <g key={`ar-${winnerIndex}`}>
            <path
              className="lb-hand-stroke"
              pathLength={1}
              stroke={TONE_COLOR.accent}
              strokeWidth={2.5}
              d={`M${aStart} 12 C${ax + 26} 14 ${ax + 12} 25 ${ax + 5} 44`}
            />
            <path
              className="lb-hand-stroke"
              pathLength={1}
              stroke={TONE_COLOR.accent}
              strokeWidth={2.5}
              d={`M${ax + 1} 33 L${ax + 4} 45 L${ax + 15} 39`}
            />
          </g>
        )}
      </svg>
    </div>
  );
}
