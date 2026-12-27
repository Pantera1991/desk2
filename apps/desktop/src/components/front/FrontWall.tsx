import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { FrontProblem, FrontState, FrontView } from "@desk2/protocol";
import {
  frontDataModeLabel,
  frontLanguageLabel,
  frontSizeLabel,
  frontText,
  frontThemeLabel,
  type FrontLang,
} from "./frontText";
import { useFrontShot, type FrontShotLoadFn } from "./frontShots";

export interface FrontWallProps {
  views: FrontView[];
  states: Record<string, FrontState>;
  openProblemsByView: Map<string, FrontProblem[]>;
  selectedViewId: string | null;
  /** View id that should receive keyboard focus when returning from a detail view. */
  returnFocusViewId?: string | null;
  onReturnFocusHandled?: () => void;
  /** Resolves an image URL strictly by shot.name (never view.id) so new shots never show stale cache. */
  getShotImage?: (shotName: string) => string;
  /** Async shot loader backed by `api.frontShot` (wall always requests `thumb: true`). */
  loadShotImage?: FrontShotLoadFn;
  /** Cache scope (project + dir + run id) so a new run never reuses stale cached images. */
  shotCacheScope?: string;
  /** Called when a tile's image leaves the visible window so blob/object URLs can be released. */
  onReleaseShotImage?: (shotName: string) => void;
  onSelectView: (view: FrontView) => void;
  tr: (text: string) => string;
  lang: FrontLang;
  showDataMode?: boolean;
  isMapping?: boolean;
  emptyLabel?: string;
}

const TILE_W = 56;
const TILE_H = 40;
const TILE_GAP = 4;
const ROW_STEP = TILE_H + TILE_GAP;
const OVERSCAN_ROWS = 2;

/**
 * Tile image that loads lazily (thumbnail via `api.frontShot`) only while mounted in the
 * virtualized viewport, shows a calm placeholder while loading, a clean error state on failure,
 * and releases its decoded bitmap on unmount.
 */
function FrontTileImage({
  shotName,
  getShotImage,
  loadShotImage,
  shotCacheScope,
  onReleaseShotImage,
}: {
  shotName: string;
  getShotImage?: (name: string) => string;
  loadShotImage?: FrontShotLoadFn;
  shotCacheScope?: string;
  onReleaseShotImage?: (name: string) => void;
}) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const shot = useFrontShot(shotName, {
    thumb: true,
    cacheScope: shotCacheScope,
    getShotImage,
    loadShotImage,
  });

  useEffect(() => {
    const img = imgRef.current;
    return () => {
      if (img) {
        img.removeAttribute("src");
      }
      onReleaseShotImage?.(shotName);
    };
  }, [shotName, onReleaseShotImage]);

  if (shot.status === "loading") {
    return <span className="fr-tile-slot is-loading" aria-hidden="true" />;
  }
  if (shot.status === "error" || !shot.src) {
    return <span className="fr-tile-slot is-error" aria-hidden="true" />;
  }

  return (
    <img
      ref={imgRef}
      className="fr-tile-img"
      src={shot.src}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
    />
  );
}

/**
 * Virtualized screen wall: renders only visible rows + small overscan buffer so 3,000 views
 * stay fluid with ~100-150 DOM nodes, lazy images keyed by shot.name, zero idle timers,
 * and full arrow/Home/End keyboard navigation.
 */
export function FrontWall({
  views,
  states,
  openProblemsByView,
  selectedViewId,
  returnFocusViewId = null,
  onReturnFocusHandled,
  getShotImage,
  loadShotImage,
  shotCacheScope,
  onReleaseShotImage,
  onSelectView,
  tr,
  lang,
  showDataMode = false,
  isMapping = false,
  emptyLabel,
}: FrontWallProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [boxWidth, setBoxWidth] = useState(640);
  const [boxHeight, setBoxHeight] = useState(392);
  const [scrollTop, setScrollTop] = useState(0);
  const [focusedIndex, setFocusedIndex] = useState(0);
  const focusedViewIdRef = useRef<string | null>(null);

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

  const clampedFocus = useMemo(() => {
    if (views.length === 0) return 0;
    const pinnedId = focusedViewIdRef.current;
    if (pinnedId) {
      const idx = views.findIndex((v) => v.id === pinnedId);
      if (idx >= 0) return idx;
    }
    return Math.min(focusedIndex, views.length - 1);
  }, [views, focusedIndex]);

  // Restore focus to the exact tile when returning from detail view (e.g. Esc).
  useEffect(() => {
    if (!returnFocusViewId) return;
    const idx = views.findIndex((v) => v.id === returnFocusViewId);
    if (idx < 0) {
      onReturnFocusHandled?.();
      return;
    }
    focusedViewIdRef.current = returnFocusViewId;
    setFocusedIndex(idx);
    const el = scrollRef.current;
    if (el) {
      const row = Math.floor(idx / cols);
      const top = row * ROW_STEP;
      if (top < el.scrollTop || top + TILE_H > el.scrollTop + el.clientHeight) {
        el.scrollTop = Math.max(0, top - TILE_H);
        setScrollTop(el.scrollTop);
      }
      requestAnimationFrame(() => {
        const btn = el.querySelector<HTMLButtonElement>(`button[data-view-id="${CSS.escape(returnFocusViewId)}"]`);
        btn?.focus({ preventScroll: true });
        onReturnFocusHandled?.();
      });
    } else {
      onReturnFocusHandled?.();
    }
  }, [returnFocusViewId, views, cols, onReturnFocusHandled]);

  const moveFocus = useCallback(
    (nextIdx: number) => {
      if (views.length === 0) return;
      const clamped = Math.max(0, Math.min(views.length - 1, nextIdx));
      focusedViewIdRef.current = views[clamped]?.id ?? null;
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
            const probs = openProblemsByView.get(view.id);
            const hasProb = Boolean((probs && probs.length > 0) || view.status === "problem");
            const isFailed = view.status === "failed";
            const highSev = Boolean(probs?.some((p) => p.severity === "high" || p.status === "back"));
            const isSelected = selectedViewId === view.id;

            const statusText = hasProb
              ? (probs?.[0] ? frontText(probs[0].title, lang) : tr("Krytyczny"))
              : isFailed
                ? tr("Nie udało się otworzyć")
                : view.status === "checking"
                  ? tr("Sprawdza ponownie…")
                  : view.status === "waiting"
                    ? tr("Czeka")
                    : tr("Bez uwag");

            const screenPart = st
              ? st.name
                ? `${st.screen} (${st.name})`
                : st.screen
              : view.state;
            const parts = [
              screenPart,
              frontSizeLabel(view.size, lang),
              frontThemeLabel(view.theme, lang),
              frontLanguageLabel(view.language, lang),
            ];
            if (showDataMode || view.data !== "normal") {
              parts.push(frontDataModeLabel(view.data, lang));
            }
            parts.push(statusText);
            const ariaLabel = parts.join(" · ");

            const tileStatus = hasProb
              ? highSev
                ? "high"
                : "medium"
              : isFailed
                ? "failed"
                : view.status;

            return (
              <button
                key={view.id}
                type="button"
                data-wall-idx={idx}
                data-view-id={view.id}
                data-shot-name={view.shot?.name ?? ""}
                data-status={tileStatus}
                data-selected={isSelected ? "true" : "false"}
                className="fr-tile"
                tabIndex={idx === clampedFocus ? 0 : -1}
                aria-label={ariaLabel}
                aria-pressed={isSelected}
                title={ariaLabel}
                onFocus={() => {
                  focusedViewIdRef.current = view.id;
                  setFocusedIndex(idx);
                }}
                onClick={() => {
                  focusedViewIdRef.current = view.id;
                  setFocusedIndex(idx);
                  onSelectView(view);
                }}
              >
                {view.shot ? (
                  <FrontTileImage
                    shotName={view.shot.name}
                    getShotImage={getShotImage}
                    loadShotImage={loadShotImage}
                    shotCacheScope={shotCacheScope}
                    onReleaseShotImage={onReleaseShotImage}
                  />
                ) : (
                  <span className="fr-tile-slot" aria-hidden="true" />
                )}
                {(hasProb || isFailed) && <span className="fr-tile-dot" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
