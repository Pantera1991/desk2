import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { FrontProblem, FrontState, FrontView } from "@desk2/protocol";

export interface FrontWallProps {
  views: FrontView[];
  states: Record<string, FrontState>;
  activeProblemsByView: Map<string, FrontProblem[]>;
  selectedViewId: string | null;
  getViewImage: (viewId: string, variant: "thumb" | "before" | "after") => string;
  onSelectView: (view: FrontView) => void;
  tr: (text: string) => string;
  isMapping?: boolean;
  emptyLabel?: string;
}

const TILE_W = 56;
const TILE_H = 40;
const TILE_GAP = 4;
const ROW_STEP = TILE_H + TILE_GAP;
const OVERSCAN_ROWS = 2;

function sizeLabel(size: FrontView["size"], tr: (s: string) => string): string {
  if (size === "phone") return tr("Telefon");
  if (size === "tablet") return tr("Tablet");
  return tr("Komputer");
}

function themeLabel(theme: string, tr: (s: string) => string): string {
  if (theme === "dark") return tr("Ciemny");
  if (theme === "light") return tr("Jasny");
  return theme;
}

function langLabel(lang: string, tr: (s: string) => string): string {
  if (lang === "pl") return tr("Polski");
  if (lang === "de") return tr("Niemiecki");
  if (lang === "en") return tr("Angielski");
  return lang.toUpperCase();
}

/**
 * Virtualized screen wall: renders only visible rows + small overscan buffer so 3,000 views
 * stay fluid with ~100 DOM nodes, lazy images by view id, zero idle timers, and full keyboard nav.
 */
export function FrontWall({
  views,
  states,
  activeProblemsByView,
  selectedViewId,
  getViewImage,
  onSelectView,
  tr,
  isMapping = false,
  emptyLabel,
}: FrontWallProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [boxWidth, setBoxWidth] = useState(640);
  const [boxHeight, setBoxHeight] = useState(392);
  const [scrollTop, setScrollTop] = useState(0);
  const [focusedIndex, setFocusedIndex] = useState(0);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      if (el.clientWidth > 0) setBoxWidth(el.clientWidth);
      if (el.clientHeight > 0) setBoxHeight(el.clientHeight);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const innerW = Math.max(TILE_W, boxWidth - 16);
  const cols = Math.max(3, Math.floor((innerW + TILE_GAP) / (TILE_W + TILE_GAP)));
  const totalRows = Math.max(0, Math.ceil(views.length / cols));
  const totalHeight = totalRows === 0 ? 0 : totalRows * ROW_STEP - TILE_GAP;

  const startRow = Math.max(0, Math.floor(scrollTop / ROW_STEP) - OVERSCAN_ROWS);
  const visibleRowCount = Math.ceil(boxHeight / ROW_STEP) + OVERSCAN_ROWS * 2;
  const endRow = Math.min(totalRows, startRow + visibleRowCount);

  const visibleSlice = useMemo(() => {
    const startIdx = startRow * cols;
    const endIdx = Math.min(views.length, endRow * cols);
    return { startIdx, items: views.slice(startIdx, endIdx) };
  }, [views, startRow, endRow, cols]);

  const clampedFocus = views.length === 0 ? 0 : Math.min(focusedIndex, views.length - 1);

  const moveFocus = useCallback(
    (nextIdx: number) => {
      if (views.length === 0) return;
      const clamped = Math.max(0, Math.min(views.length - 1, nextIdx));
      setFocusedIndex(clamped);
      const row = Math.floor(clamped / cols);
      const top = row * ROW_STEP;
      const el = scrollRef.current;
      if (el) {
        if (top < el.scrollTop) el.scrollTop = top;
        else if (top + TILE_H > el.scrollTop + el.clientHeight) {
          el.scrollTop = Math.max(0, top + TILE_H - el.clientHeight + 8);
        }
        requestAnimationFrame(() => {
          const btn = el.querySelector<HTMLButtonElement>(`button[data-wall-idx="${clamped}"]`);
          btn?.focus();
        });
      }
    },
    [views.length, cols],
  );

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (views.length === 0) return;
      if (e.key === "ArrowRight") {
        e.preventDefault();
        moveFocus(clampedFocus + 1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        moveFocus(clampedFocus - 1);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        moveFocus(clampedFocus + cols);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        moveFocus(clampedFocus - cols);
      } else if (e.key === "Home") {
        e.preventDefault();
        moveFocus(0);
      } else if (e.key === "End") {
        e.preventDefault();
        moveFocus(views.length - 1);
      }
    },
    [views.length, clampedFocus, cols, moveFocus],
  );

  if (views.length === 0) {
    return (
      <div className="fr-wall-empty" role="status">
        {emptyLabel ?? (isMapping ? tr("Odkrywam stany i buduję ścianę…") : tr("Brak widoków spełniających filtry."))}
      </div>
    );
  }

  return (
    <div
      ref={scrollRef}
      className="fr-wall-scroll"
      role="region"
      aria-label={tr("Ściana widoków")}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      onKeyDown={handleKeyDown}
    >
      <div
        className="fr-wall-canvas"
        style={{ height: totalHeight, position: "relative" }}
      >
        <div
          className="fr-wall-window"
          style={{
            transform: `translateY(${startRow * ROW_STEP}px)`,
            gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
          }}
        >
          {visibleSlice.items.map((view, offset) => {
            const idx = visibleSlice.startIdx + offset;
            const st = states[view.state];
            const probs = activeProblemsByView.get(view.id);
            const hasProb = Boolean((probs && probs.length > 0) || view.status === "problem" || view.status === "failed");
            const highSev = Boolean(probs?.some((p) => p.severity === "high" || p.status === "back"));
            const isSelected = selectedViewId === view.id;
            const statusText = hasProb
              ? probs?.[0]?.title ?? tr("Krytyczny")
              : view.status === "checking"
                ? tr("Sprawdza ponownie…")
                : view.status === "waiting"
                  ? tr("Czeka")
                  : tr("Bez uwag");

            const ariaLabel = `${st ? `${st.screen} (${st.name})` : view.state} · ${sizeLabel(view.size, tr)} · ${themeLabel(view.theme, tr)} · ${langLabel(view.language, tr)} · ${statusText}`;

            return (
              <button
                key={view.id}
                type="button"
                data-wall-idx={idx}
                data-view-id={view.id}
                data-status={hasProb ? (highSev ? "high" : "medium") : view.status}
                data-selected={isSelected ? "true" : "false"}
                className="fr-tile"
                tabIndex={idx === clampedFocus ? 0 : -1}
                aria-label={ariaLabel}
                aria-pressed={isSelected}
                title={ariaLabel}
                onFocus={() => setFocusedIndex(idx)}
                onClick={() => {
                  setFocusedIndex(idx);
                  onSelectView(view);
                }}
              >
                {view.status === "waiting" && isMapping ? (
                  <span className="fr-tile-slot" aria-hidden="true" />
                ) : (
                  <img
                    className="fr-tile-img"
                    src={getViewImage(view.id, "thumb")}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                  />
                )}
                {hasProb && <span className="fr-tile-dot" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
