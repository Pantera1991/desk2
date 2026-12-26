/**
 * Closed catalog of Live Board elements, hand-drawn marks, steps, limits, and snapshots.
 * Shared 1:1 between desktop (React/SVG) and mobile (React Native/SVG). Zero runtime deps.
 */

export const BOARD_VERSION = 1 as const;

export const BOARD_LIMITS = {
  maxElements: 12,
  maxTasksPerGroup: 12,
  maxVisibleDone: 4,
  maxVisibleWorking: 2,
  maxVisibleWaiting: 2,
  maxCompareItems: 6,
  maxListItems: 10,
  maxTimelineItems: 10,
  maxMarks: 12,
  maxIdLen: 48,
  maxTitleLen: 120,
  maxTextLen: 240,
  maxSourceLen: 120,
  maxUnitLen: 24,
  maxStepsPerTurn: 40,
  maxLineBytes: 4096,
  maxHistory: 24,
} as const;

export type BoardTaskStatus = "done" | "working" | "waiting";
export type BoardTone = "neutral" | "accent" | "done" | "waiting";
export type BoardMarkKind = "circle" | "arrow" | "bracket" | "check" | "underline";
export type BoardNoteStatus = "idle" | "working" | "done";
export type BoardCompareBetter = "lower" | "higher" | "none";

export interface BoardTaskItem {
  id: string;
  title: string;
  subtitle?: string;
  status: BoardTaskStatus;
  agent?: string;
}

export interface BoardTasksElement {
  id: string;
  kind: "tasks";
  title?: string;
  items: BoardTaskItem[];
  /** Overflow counts when Desk summarizes more tasks than fit calmly on one screen. */
  more?: Partial<Record<BoardTaskStatus, number>>;
  /** Task currently nudged forward by Desk before an interruption. */
  startingId?: string;
  /** Task that just recoiled back after the user barged in. */
  recoiledId?: string;
}

export type ComparePricing =
  | { kind: "formula"; fixed: number; perUnit: number }
  | { kind: "value"; value: number };

export interface BoardCompareItem {
  id: string;
  label: string;
  pricing: ComparePricing;
  detail?: string;
}

export interface BoardCompareElement {
  id: string;
  kind: "compare";
  title: string;
  source?: string;
  unit?: string;
  quantityUnit?: string;
  sliderId?: string;
  /** Fixed quantity used when formula items are shown without a linked slider. */
  quantity?: number;
  /** Direction of the best bar: "lower" (default, e.g. cost/time), "higher" (e.g. score/speed), or "none". */
  better?: BoardCompareBetter;
  items: BoardCompareItem[];
  chosenId?: string;
  /** Whether the winning arrow and savings bracket are visible (controlled by steps or user interaction). */
  showWinner?: boolean;
  showBracket?: boolean;
}

export interface BoardSliderElement {
  id: string;
  kind: "slider";
  label: string;
  unit?: string;
  min: number;
  max: number;
  step: number;
  value: number;
  ticks?: number[];
}

export interface BoardListItem {
  id: string;
  label: string;
  detail?: string;
  tone?: BoardTone;
}

export interface BoardListElement {
  id: string;
  kind: "list";
  title: string;
  items: BoardListItem[];
  more?: number;
}

export interface BoardTimelineItem {
  id: string;
  label: string;
  time?: string;
  status: BoardTaskStatus;
}

export interface BoardTimelineElement {
  id: string;
  kind: "timeline";
  title: string;
  items: BoardTimelineItem[];
}

export interface BoardNoteElement {
  id: string;
  kind: "note";
  title: string;
  text: string;
  status?: BoardNoteStatus;
  statusLabel?: string;
  /** Optional compact placement alongside a compare chart. */
  placement?: "side" | "inline";
}

export type BoardElement =
  | BoardTasksElement
  | BoardCompareElement
  | BoardSliderElement
  | BoardListElement
  | BoardTimelineElement
  | BoardNoteElement;

export type BoardElementKind = BoardElement["kind"];

export interface BoardMark {
  id: string;
  kind: BoardMarkKind;
  targetId: string;
  /** Second endpoint for a bracket ("klamra"). */
  toId?: string;
  label?: string;
  tone?: Exclude<BoardTone, "neutral">;
}

export interface BoardStripSummary {
  done: number;
  working: number;
  waiting: number;
  highlight?: string;
}

export type BoardStep =
  | { op: "add"; at?: number; element: BoardElement }
  | { op: "update"; at?: number; id: string; patch: BoardUpdatePatch }
  | { op: "mark"; at?: number; mark?: BoardMark; removeId?: string }
  | { op: "collapse"; at?: number; mode: "strip" | "card" | "open"; summary?: string; strip?: BoardStripSummary }
  | { op: "undo"; at?: number; steps?: number; targetId?: string };

export interface BoardUpdatePatch {
  title?: string;
  text?: string;
  value?: number;
  quantity?: number;
  better?: BoardCompareBetter;
  chosenId?: string | null;
  showWinner?: boolean;
  showBracket?: boolean;
  status?: BoardNoteStatus | BoardTaskStatus;
  statusLabel?: string;
  startingId?: string | null;
  recoiledId?: string | null;
  addTask?: BoardTaskItem;
  removeId?: string;
  strip?: BoardStripSummary | null;
}

export interface BoardState {
  version: typeof BOARD_VERSION;
  title: string;
  /** True when folded into the compact "Tablica z tej rozmowy" card. */
  folded: boolean;
  foldedSummary?: string;
  /** Slim top summary bar when zoomed into a focused board element (e.g. compare). */
  strip?: BoardStripSummary;
  elements: BoardElement[];
  marks: BoardMark[];
  interrupted: boolean;
  updatedAt: number;
}

export interface BoardSnapshotV1 {
  version: typeof BOARD_VERSION;
  title: string;
  folded: boolean;
  foldedSummary?: string;
  strip?: BoardStripSummary;
  elements: BoardElement[];
  marks: BoardMark[];
  updatedAt: number;
}

export function createEmptyBoard(title = "", now = 0): BoardState {
  return {
    version: BOARD_VERSION,
    title: clampText(title, BOARD_LIMITS.maxTitleLen),
    folded: false,
    elements: [],
    marks: [],
    interrupted: false,
    updatedAt: now,
  };
}

export function clampText(raw: unknown, max: number): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw.replace(/[\r\n\t]+/g, " ").trim();
  return cleaned.length > max ? `${cleaned.slice(0, Math.max(0, max - 1))}…` : cleaned;
}

export function safeId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().slice(0, BOARD_LIMITS.maxIdLen);
  return /^[a-zA-Z0-9._:-]+$/.test(trimmed) ? trimmed : null;
}

export function safeNumber(raw: unknown): number | null {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
}

const TASK_STATUSES = new Set<BoardTaskStatus>(["done", "working", "waiting"]);
const TONES = new Set<BoardTone>(["neutral", "accent", "done", "waiting"]);
const MARK_KINDS = new Set<BoardMarkKind>(["circle", "arrow", "bracket", "check", "underline"]);
const NOTE_STATUSES = new Set<BoardNoteStatus>(["idle", "working", "done"]);
const COMPARE_BETTERS = new Set<BoardCompareBetter>(["lower", "higher", "none"]);

export function sanitizeTaskItem(raw: unknown): BoardTaskItem | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const id = safeId(o.id);
  const title = clampText(o.title, BOARD_LIMITS.maxTitleLen);
  if (!id || !title || !TASK_STATUSES.has(o.status as BoardTaskStatus)) return null;
  const subtitle = clampText(o.subtitle, BOARD_LIMITS.maxTextLen) || undefined;
  const agent = clampText(o.agent, BOARD_LIMITS.maxUnitLen) || undefined;
  return { id, title, status: o.status as BoardTaskStatus, ...(subtitle && { subtitle }), ...(agent && { agent }) };
}

export function sanitizeCompareItem(raw: unknown): BoardCompareItem | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const id = safeId(o.id);
  const label = clampText(o.label, BOARD_LIMITS.maxTitleLen);
  if (!id || !label || !o.pricing || typeof o.pricing !== "object") return null;
  const p = o.pricing as Record<string, unknown>;
  let pricing: ComparePricing | null = null;
  if (p.kind === "formula") {
    const fixed = safeNumber(p.fixed);
    const perUnit = safeNumber(p.perUnit);
    if (fixed !== null && perUnit !== null) pricing = { kind: "formula", fixed, perUnit };
  } else if (p.kind === "value") {
    const value = safeNumber(p.value);
    if (value !== null) pricing = { kind: "value", value };
  }
  if (!pricing) return null;
  const detail = clampText(o.detail, BOARD_LIMITS.maxTextLen) || undefined;
  return { id, label, pricing, ...(detail && { detail }) };
}

export function sanitizeElement(raw: unknown): BoardElement | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const id = safeId(o.id);
  if (!id) return null;

  switch (o.kind) {
    case "tasks": {
      if (!Array.isArray(o.items)) return null;
      const items = o.items
        .map(sanitizeTaskItem)
        .filter((x): x is BoardTaskItem => x !== null)
        .slice(0, BOARD_LIMITS.maxTasksPerGroup * 3);
      const title = clampText(o.title, BOARD_LIMITS.maxTitleLen) || undefined;
      let more: Partial<Record<BoardTaskStatus, number>> | undefined;
      if (o.more && typeof o.more === "object") {
        const m = o.more as Record<string, unknown>;
        const out: Partial<Record<BoardTaskStatus, number>> = {};
        for (const k of ["done", "working", "waiting"] as const) {
          const v = safeNumber(m[k]);
          if (v !== null && v > 0) out[k] = Math.min(999, Math.floor(v));
        }
        if (Object.keys(out).length) more = out;
      }
      const startingId = safeId(o.startingId) ?? undefined;
      const recoiledId = safeId(o.recoiledId) ?? undefined;
      return {
        id,
        kind: "tasks",
        items,
        ...(title && { title }),
        ...(more && { more }),
        ...(startingId && { startingId }),
        ...(recoiledId && { recoiledId }),
      };
    }

    case "compare": {
      const title = clampText(o.title, BOARD_LIMITS.maxTitleLen);
      if (!title || !Array.isArray(o.items)) return null;
      const items = o.items
        .map(sanitizeCompareItem)
        .filter((x): x is BoardCompareItem => x !== null)
        .slice(0, BOARD_LIMITS.maxCompareItems);
      if (!items.length) return null;
      const source = clampText(o.source, BOARD_LIMITS.maxSourceLen) || undefined;
      const unit = typeof o.unit === "string" ? clampText(o.unit, BOARD_LIMITS.maxUnitLen) : "zł";
      const quantityUnit = clampText(o.quantityUnit, BOARD_LIMITS.maxUnitLen) || undefined;
      const sliderId = safeId(o.sliderId) ?? undefined;
      const rawQty = o.quantity !== undefined ? safeNumber(o.quantity) : null;
      const quantity = rawQty !== null && rawQty >= 0 ? rawQty : undefined;
      const better = COMPARE_BETTERS.has(o.better as BoardCompareBetter)
        ? (o.better as BoardCompareBetter)
        : undefined;
      // Never allow formula items with neither a slider nor an explicit quantity.
      const hasFormula = items.some((i) => i.pricing.kind === "formula");
      if (hasFormula && !sliderId && quantity === undefined) return null;
      const chosenId = safeId(o.chosenId) ?? undefined;
      return {
        id,
        kind: "compare",
        title,
        items,
        unit,
        ...(source && { source }),
        ...(quantityUnit && { quantityUnit }),
        ...(sliderId && { sliderId }),
        ...(quantity !== undefined && { quantity }),
        ...(better && { better }),
        ...(chosenId && { chosenId }),
        ...(typeof o.showWinner === "boolean" && { showWinner: o.showWinner }),
        ...(typeof o.showBracket === "boolean" && { showBracket: o.showBracket }),
      };
    }

    case "slider": {
      const label = clampText(o.label, BOARD_LIMITS.maxTitleLen);
      const min = safeNumber(o.min);
      const max = safeNumber(o.max);
      const step = safeNumber(o.step);
      const value = safeNumber(o.value);
      if (!label || min === null || max === null || step === null || value === null) return null;
      if (max <= min || step <= 0) return null;
      const clamped = snapSlider(value, min, max, step);
      const unit = clampText(o.unit, BOARD_LIMITS.maxUnitLen) || undefined;
      const ticks = Array.isArray(o.ticks)
        ? o.ticks.map(safeNumber).filter((n): n is number => n !== null && n >= min && n <= max).slice(0, 8)
        : undefined;
      return {
        id,
        kind: "slider",
        label,
        min,
        max,
        step,
        value: clamped,
        ...(unit && { unit }),
        ...(ticks?.length ? { ticks } : {}),
      };
    }

    case "list": {
      const title = clampText(o.title, BOARD_LIMITS.maxTitleLen);
      if (!title || !Array.isArray(o.items)) return null;
      const items = o.items
        .map((x): BoardListItem | null => {
          if (!x || typeof x !== "object") return null;
          const r = x as Record<string, unknown>;
          const itemId = safeId(r.id);
          const label = clampText(r.label, BOARD_LIMITS.maxTitleLen);
          if (!itemId || !label) return null;
          const detail = clampText(r.detail, BOARD_LIMITS.maxTextLen) || undefined;
          const tone = TONES.has(r.tone as BoardTone) ? (r.tone as BoardTone) : undefined;
          return { id: itemId, label, ...(detail && { detail }), ...(tone && { tone }) };
        })
        .filter((x): x is BoardListItem => x !== null)
        .slice(0, BOARD_LIMITS.maxListItems);
      const moreNum = safeNumber(o.more);
      const more = moreNum !== null && moreNum > 0 ? Math.min(999, Math.floor(moreNum)) : undefined;
      return { id, kind: "list", title, items, ...(more !== undefined && { more }) };
    }

    case "timeline": {
      const title = clampText(o.title, BOARD_LIMITS.maxTitleLen);
      if (!title || !Array.isArray(o.items)) return null;
      const items = o.items
        .map((x): BoardTimelineItem | null => {
          if (!x || typeof x !== "object") return null;
          const r = x as Record<string, unknown>;
          const itemId = safeId(r.id);
          const label = clampText(r.label, BOARD_LIMITS.maxTitleLen);
          if (!itemId || !label || !TASK_STATUSES.has(r.status as BoardTaskStatus)) return null;
          const time = clampText(r.time, BOARD_LIMITS.maxUnitLen) || undefined;
          return { id: itemId, label, status: r.status as BoardTaskStatus, ...(time && { time }) };
        })
        .filter((x): x is BoardTimelineItem => x !== null)
        .slice(0, BOARD_LIMITS.maxTimelineItems);
      return { id, kind: "timeline", title, items };
    }

    case "note": {
      const title = clampText(o.title, BOARD_LIMITS.maxTitleLen);
      const text = clampText(o.text, BOARD_LIMITS.maxTextLen);
      if (!title && !text) return null;
      const status = NOTE_STATUSES.has(o.status as BoardNoteStatus) ? (o.status as BoardNoteStatus) : undefined;
      const statusLabel = clampText(o.statusLabel, BOARD_LIMITS.maxTitleLen) || undefined;
      const placement = o.placement === "side" || o.placement === "inline" ? o.placement : undefined;
      return {
        id,
        kind: "note",
        title,
        text,
        ...(status && { status }),
        ...(statusLabel && { statusLabel }),
        ...(placement && { placement }),
      };
    }

    default:
      return null;
  }
}

export function sanitizeMark(raw: unknown): BoardMark | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const id = safeId(o.id);
  const targetId = safeId(o.targetId);
  if (!id || !targetId || !MARK_KINDS.has(o.kind as BoardMarkKind)) return null;
  const toId = safeId(o.toId) ?? undefined;
  const label = clampText(o.label, BOARD_LIMITS.maxTitleLen) || undefined;
  const tone = o.tone === "accent" || o.tone === "done" || o.tone === "waiting" ? o.tone : undefined;
  return {
    id,
    kind: o.kind as BoardMarkKind,
    targetId,
    ...(toId && { toId }),
    ...(label && { label }),
    ...(tone && { tone }),
  };
}

export function sanitizeStrip(raw: unknown): BoardStripSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const done = safeNumber(o.done);
  const working = safeNumber(o.working);
  const waiting = safeNumber(o.waiting);
  if (done === null || working === null || waiting === null) return null;
  const highlight = clampText(o.highlight, BOARD_LIMITS.maxTitleLen) || undefined;
  return {
    done: Math.max(0, Math.min(999, Math.floor(done))),
    working: Math.max(0, Math.min(999, Math.floor(working))),
    waiting: Math.max(0, Math.min(999, Math.floor(waiting))),
    ...(highlight && { highlight }),
  };
}

export function sanitizeStep(raw: unknown): BoardStep | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  let at: number | undefined;
  if (o.at !== undefined) {
    const atNum = safeNumber(o.at);
    if (atNum === null || atNum < 0 || atNum > 500) return null;
    at = Math.floor(atNum);
  }

  switch (o.op) {
    case "add": {
      const element = sanitizeElement(o.element);
      return element ? { op: "add", ...(at !== undefined && { at }), element } : null;
    }

    case "update": {
      const id = safeId(o.id);
      if (!id || !o.patch || typeof o.patch !== "object") return null;
      const p = o.patch as Record<string, unknown>;
      const patch: BoardUpdatePatch = {};
      let hasField = false;
      if (typeof p.title === "string") { patch.title = clampText(p.title, BOARD_LIMITS.maxTitleLen); hasField = true; }
      if (typeof p.text === "string") { patch.text = clampText(p.text, BOARD_LIMITS.maxTextLen); hasField = true; }
      const val = safeNumber(p.value);
      if (val !== null) { patch.value = val; hasField = true; }
      const qty = safeNumber(p.quantity);
      if (qty !== null && qty >= 0) { patch.quantity = qty; hasField = true; }
      if (COMPARE_BETTERS.has(p.better as BoardCompareBetter)) {
        patch.better = p.better as BoardCompareBetter;
        hasField = true;
      }
      if (p.chosenId === null) { patch.chosenId = null; hasField = true; }
      else if (typeof p.chosenId === "string") { const cid = safeId(p.chosenId); if (cid) { patch.chosenId = cid; hasField = true; } }
      if (typeof p.showWinner === "boolean") { patch.showWinner = p.showWinner; hasField = true; }
      if (typeof p.showBracket === "boolean") { patch.showBracket = p.showBracket; hasField = true; }
      if (NOTE_STATUSES.has(p.status as BoardNoteStatus) || TASK_STATUSES.has(p.status as BoardTaskStatus)) {
        patch.status = p.status as BoardNoteStatus | BoardTaskStatus;
        hasField = true;
      }
      if (typeof p.statusLabel === "string") { patch.statusLabel = clampText(p.statusLabel, BOARD_LIMITS.maxTitleLen); hasField = true; }
      if (p.startingId === null) { patch.startingId = null; hasField = true; }
      else if (typeof p.startingId === "string") { const sid = safeId(p.startingId); if (sid) { patch.startingId = sid; hasField = true; } }
      if (p.recoiledId === null) { patch.recoiledId = null; hasField = true; }
      else if (typeof p.recoiledId === "string") { const rid = safeId(p.recoiledId); if (rid) { patch.recoiledId = rid; hasField = true; } }
      if (p.addTask) {
        const t = sanitizeTaskItem(p.addTask);
        if (t) { patch.addTask = t; hasField = true; }
      }
      if (typeof p.removeId === "string") {
        const rid = safeId(p.removeId);
        if (rid) { patch.removeId = rid; hasField = true; }
      }
      if (p.strip === null) { patch.strip = null; hasField = true; }
      else if (p.strip) {
        const st = sanitizeStrip(p.strip);
        if (st) { patch.strip = st; hasField = true; }
      }
      return hasField ? { op: "update", ...(at !== undefined && { at }), id, patch } : null;
    }

    case "mark": {
      if (typeof o.removeId === "string") {
        const removeId = safeId(o.removeId);
        return removeId ? { op: "mark", ...(at !== undefined && { at }), removeId } : null;
      }
      const mark = sanitizeMark(o.mark);
      return mark ? { op: "mark", ...(at !== undefined && { at }), mark } : null;
    }

    case "collapse": {
      if (o.mode !== "strip" && o.mode !== "card" && o.mode !== "open") return null;
      const summary = clampText(o.summary, BOARD_LIMITS.maxTextLen) || undefined;
      const strip = o.strip ? sanitizeStrip(o.strip) ?? undefined : undefined;
      return {
        op: "collapse",
        ...(at !== undefined && { at }),
        mode: o.mode,
        ...(summary && { summary }),
        ...(strip && { strip }),
      };
    }

    case "undo": {
      const stepsNum = o.steps === undefined ? 1 : safeNumber(o.steps);
      const steps = stepsNum !== null ? Math.max(1, Math.min(10, Math.floor(stepsNum))) : 1;
      const targetId = safeId(o.targetId) ?? undefined;
      return { op: "undo", ...(at !== undefined && { at }), steps, ...(targetId && { targetId }) };
    }

    default:
      return null;
  }
}

export function snapSlider(value: number, min: number, max: number, step: number): number {
  const clamped = Math.max(min, Math.min(max, value));
  const snapped = min + Math.round((clamped - min) / step) * step;
  return Math.max(min, Math.min(max, Number(snapped.toFixed(6))));
}

/** Serialize board state into a compact, versioned JSON snapshot. */
export function serializeBoard(state: BoardState): string {
  const snap: BoardSnapshotV1 = {
    version: BOARD_VERSION,
    title: state.title,
    folded: state.folded,
    ...(state.foldedSummary && { foldedSummary: state.foldedSummary }),
    ...(state.strip && { strip: state.strip }),
    elements: state.elements,
    marks: state.marks,
    updatedAt: state.updatedAt,
  };
  return JSON.stringify(snap);
}

/** Safely restore and validate a saved board snapshot. Returns null on corrupt or incompatible data. */
export function restoreBoard(raw: string | unknown): BoardState | null {
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!parsed || typeof parsed !== "object") return null;
    const o = parsed as Record<string, unknown>;
    if (o.version !== BOARD_VERSION) return null;
    if (!Array.isArray(o.elements)) return null;

    const elements = o.elements
      .map(sanitizeElement)
      .filter((x): x is BoardElement => x !== null)
      .slice(0, BOARD_LIMITS.maxElements);
    const marks = Array.isArray(o.marks)
      ? o.marks.map(sanitizeMark).filter((x): x is BoardMark => x !== null).slice(0, BOARD_LIMITS.maxMarks)
      : [];
    const strip = o.strip ? sanitizeStrip(o.strip) ?? undefined : undefined;
    const title = clampText(o.title, BOARD_LIMITS.maxTitleLen);
    const foldedSummary = clampText(o.foldedSummary, BOARD_LIMITS.maxTextLen) || undefined;
    const updatedAt = safeNumber(o.updatedAt) ?? 0;

    return {
      version: BOARD_VERSION,
      title,
      folded: Boolean(o.folded),
      ...(foldedSummary && { foldedSummary }),
      ...(strip && { strip }),
      elements,
      marks,
      interrupted: false,
      updatedAt,
    };
  } catch {
    return null;
  }
}
