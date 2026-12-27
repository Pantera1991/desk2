import {
  applyFrontEvents,
  hydrateFrontSnapshot,
  type FrontSnapshot,
  type FrontStoreState,
  type PhoneFrontEventBatch,
  type PhoneFrontState,
} from '@desk2/protocol';
import { DeskRemoteError, type IrohTransport } from '../irohTransport';

export type MobileFrontTransport = Pick<
  IrohTransport,
  'frontState' | 'frontEventsSince' | 'frontShot' | 'frontFix' | 'frontKeep'
>;

export interface MobileFrontProjectState {
  epoch?: string;
  seq: number;
  dir: string;
  state: FrontStoreState;
}

/** Max assembled base64 length (~12 MB binary), matching `pictures.ts`. */
const MAX_SHOT_BYTES = 16_000_000;
/** Default phone thumbnail width (strictly within Rust `picture::WIDTHS` = 100..=2000). */
export const DEFAULT_FRONT_SHOT_WIDTH = 480;

/**
 * True when an older Desk does not know the Front actions yet (so the phone should silently hide
 * the section without showing an error).
 */
export function isUnsupportedFrontError(err: unknown): boolean {
  if (err instanceof DeskRemoteError) {
    if (err.code === 'bad_request' || err.code === 'unsupported') return true;
  }
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /unknown variant|not a valid request|unknown action|Front check engine is unavailable/i.test(msg);
}

/** Converts a phone-safe `PhoneFrontState` from `phone_host.rs` into the shared `FrontStoreState`. */
export function hydratePhoneFrontState(pf: PhoneFrontState): MobileFrontProjectState {
  const snapshot: FrontSnapshot = {
    project: {
      root: pf.root,
      dir: pf.dir,
      label: pf.label,
      start: '',
      screens: 0,
      sizes: ['desktop', 'phone'],
      themes: ['light', 'dark'],
      languages: ['pl', 'en'],
      dataModes: ['normal'],
      allowed: pf.allowed,
    },
    run: pf.run,
    states: [],
    views: pf.views,
    problems: pf.problems.map((p) => ({
      id: p.id,
      kind: p.kind,
      severity: p.severity,
      title: p.title,
      places: p.places,
      status: p.status,
    })),
  };
  return {
    epoch: pf.epoch,
    seq: pf.seq,
    dir: pf.dir,
    state: hydrateFrontSnapshot(snapshot),
  };
}

/** Applies ordered `PhoneFrontEventBatch[]` to a `MobileFrontProjectState`. Signals `gap` when a resync is needed. */
export function applyPhoneFrontBatches(
  cur: MobileFrontProjectState,
  batches: readonly PhoneFrontEventBatch[],
): { next: MobileFrontProjectState; gap: boolean } {
  let seq = cur.seq;
  let epoch = cur.epoch;
  let state = cur.state;
  const sorted = [...batches].sort((a, b) => a.seq - b.seq);
  for (const batch of sorted) {
    if (batch.epoch && epoch && batch.epoch !== epoch) {
      return { next: { ...cur, epoch, seq, state }, gap: true };
    }
    if (batch.epoch && !epoch) epoch = batch.epoch;
    if (batch.seq < seq && seq > 0) {
      return { next: { ...cur, epoch, seq, state }, gap: true };
    }
    if (batch.seq <= seq) continue;
    if (seq > 0 && batch.seq > seq + 1) {
      return { next: { ...cur, epoch, seq, state }, gap: true };
    }
    seq = batch.seq;
    if (batch.events.length > 0) {
      state = applyFrontEvents(state, batch.events);
    }
  }
  return { next: { ...cur, epoch, seq, state }, gap: false };
}

/**
 * Fetches `PhoneFrontState` via `Action::FrontState`.
 * On an older Desk that does not support Front actions, silently returns `null` with NO error.
 */
export async function fetchFrontSnapshot(
  transport: MobileFrontTransport | null | undefined,
  projectPath: string,
  dir?: string,
): Promise<MobileFrontProjectState | null> {
  if (!transport || !projectPath) return null;
  try {
    const res = await transport.frontState(projectPath, dir);
    if (!res) return null;
    return hydratePhoneFrontState(res);
  } catch (err) {
    if (isUnsupportedFrontError(err)) return null;
    // Background probe should not crash the session list when offline; return null quietly.
    return null;
  }
}

/**
 * Pulls incremental event batches via `Action::FrontState { afterSeq }` while the Front screen is open.
 * If a sequence gap is detected, falls back to a full `frontState` fetch.
 */
export async function pollFrontUpdates(
  transport: MobileFrontTransport,
  projectPath: string,
  current: MobileFrontProjectState,
): Promise<MobileFrontProjectState> {
  const page = await transport.frontEventsSince(
    projectPath,
    current.seq,
    current.dir || undefined,
    current.epoch,
  );
  const epochChanged = Boolean(current.epoch && page.epoch && page.epoch !== current.epoch);
  if (page.resync || epochChanged) {
    const fresh = await transport.frontState(projectPath, current.dir || undefined);
    return fresh ? hydratePhoneFrontState(fresh) : current;
  }
  if (page.events.length === 0) return current;
  const { next, gap } = applyPhoneFrontBatches(current, page.events);
  if (!gap) return next;
  const fresh = await transport.frontState(projectPath, current.dir || undefined);
  return fresh ? hydratePhoneFrontState(fresh) : next;
}

/**
 * Assembles a chunked base64 screenshot from `Action::FrontShot` (using `picture::WIDTHS` 100..=2000).
 * Supports both cropped problem images (`problemId`) and view shots (`name`).
 */
export async function fetchFrontShotChunked(
  transport: MobileFrontTransport | null | undefined,
  opts: {
    path: string;
    dir?: string;
    name?: string;
    problemId?: string;
    width?: number;
  },
): Promise<string | null> {
  if (!transport || !opts.path || (!opts.name && !opts.problemId)) return null;
  const width = Math.max(100, Math.min(2000, Math.round(opts.width ?? DEFAULT_FRONT_SHOT_WIDTH)));
  const parts: string[] = [];
  let expectedSize: number | null = null;
  let mimeType = 'image/jpeg';

  for (let offset: number | null = 0; offset !== null; ) {
    const chunk = await transport.frontShot({
      path: opts.path,
      dir: opts.dir,
      name: opts.name,
      problemId: opts.problemId,
      width,
      offset,
    });
    if (
      chunk.size > MAX_SHOT_BYTES ||
      (expectedSize !== null && chunk.size !== expectedSize) ||
      (chunk.next !== null && chunk.next <= offset)
    ) {
      throw new Error('Nieprawidłowe dane obrazu z komputera.');
    }
    expectedSize = chunk.size;
    if (chunk.mimeType) mimeType = chunk.mimeType;
    parts.push(chunk.data);
    offset = chunk.next;
  }

  const base64 = parts.join('');
  return base64 ? `data:${mimeType};base64,${base64}` : null;
}

/** Owner-initiated fix action (`Action::FrontFix`). Real connection/command errors propagate to UI. */
export async function runFrontFix(
  transport: MobileFrontTransport | null | undefined,
  projectPath: string,
  problemIds: string[],
  dir?: string,
): Promise<void> {
  if (!transport) throw new Error('Brak połączenia z komputerem.');
  await transport.frontFix(projectPath, problemIds, dir);
}

/** Owner-initiated keep/undo action (`Action::FrontKeep`). Real connection/command errors propagate to UI. */
export async function runFrontKeep(
  transport: MobileFrontTransport | null | undefined,
  projectPath: string,
  problemId: string,
  kept: boolean,
  dir?: string,
): Promise<MobileFrontProjectState | null> {
  if (!transport) throw new Error('Brak połączenia z komputerem.');
  const updated = await transport.frontKeep(projectPath, problemId, kept, dir);
  return updated ? hydratePhoneFrontState(updated) : null;
}
