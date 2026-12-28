import { describe, expect, it, vi } from 'vitest';
import { selectOpenProblems, type PhoneFrontState } from '@desk2/protocol';
import { IrohTransport, type IrohNative } from '../irohTransport';
import { demoFrontSnapshot, getDemoMobileShot } from '../demo/frontDemo';
import {
  fetchFrontShotChunked,
  fetchFrontSnapshot,
  hydratePhoneFrontState,
  pollFrontUpdates,
  runFrontFix,
  runFrontKeep,
} from './frontClient';

function makeNativeTransport(handler: (req: unknown) => unknown) {
  const sent: unknown[] = [];
  const native: IrohNative = {
    generateSecretKey: vi.fn(() => '00'),
    publicId: vi.fn(async () => 'pub-1'),
    connect: vi.fn(async () => 1),
    close: vi.fn(async () => {}),
    request: vi.fn(async (_handle: number, body: string) => {
      const parsed = JSON.parse(body) as unknown;
      sent.push(parsed);
      return JSON.stringify(await handler(parsed));
    }),
  };
  const transport = new IrohTransport(
    native,
    'desk-key',
    { node: 'node-1', relay: 'https://relay.example', addrs: [] },
  );
  return { transport, sent };
}

function makePhoneFrontState(overrides: Partial<PhoneFrontState> = {}): PhoneFrontState {
  return {
    seq: 3,
    root: '/proj/shop',
    dir: 'apps/web',
    label: 'React + Vite',
    allowed: true,
    run: {
      id: 'run-1',
      scope: 'all',
      changedFiles: [],
      phase: 'done',
      startedAt: 1000,
      ms: 12000,
      states: 2,
      views: 4,
      checked: 4,
      changed: 1,
      problems: 1,
      skipped: [],
    },
    views: [
      {
        id: 'v-1',
        state: 'st-1',
        size: 'phone',
        theme: 'light',
        language: 'pl',
        data: 'normal',
        status: 'problem',
        changed: true,
        shot: { name: 'cart.png', width: 390, height: 844 },
      },
    ],
    problems: [
      {
        id: 'p-1',
        kind: 'off-screen',
        severity: 'high',
        title: { pl: 'Przycisk poza ekranem', en: 'Button off screen' },
        places: [{ view: 'v-1', rects: [{ x: 10, y: 20, width: 200, height: 40 }] }],
        status: 'new',
      },
    ],
    waitingReason: null,
    autoFix: false,
    lastAutoFix: null,
    preexistingOpenProblems: 0,
    ...overrides,
  };
}

describe('Mobile Front real phone.rs wire contract (items 3, 13-15)', () => {
  it('sends exact serde Action::FrontState, clamps width to picture::WIDTHS, and assembles chunked Action::FrontShot', async () => {
    const pf = makePhoneFrontState();
    const { transport, sent } = makeNativeTransport((req: unknown) => {
      const action = (req as { action: Record<string, unknown> }).action;
      if (action.kind === 'frontState' && action.afterSeq === undefined) {
        return { type: 'done', data: pf };
      }
      if (action.kind === 'frontShot') {
        if (action.offset === 0) {
          return { type: 'done', data: { data: 'QUFB', next: 4, size: 8, mimeType: 'image/jpeg' } };
        }
        return { type: 'done', data: { data: 'QkJC', next: null, size: 8, mimeType: 'image/jpeg' } };
      }
      if (action.kind === 'frontFix') {
        return { type: 'done', data: { sessionId: 's-1', openedNew: false, problemIds: action.problemIds } };
      }
      if (action.kind === 'frontKeep') {
        return { type: 'done', data: { ...pf, seq: 4, problems: [{ ...pf.problems[0], status: 'kept' }] } };
      }
      return { type: 'error', code: 'bad_request', message: 'not a valid request' };
    });

    const entry = await fetchFrontSnapshot(transport, '/proj/shop', 'apps/web');
    expect(entry?.seq).toBe(3);
    expect(entry?.dir).toBe('apps/web');
    expect(selectOpenProblems(entry!.state)).toHaveLength(1);
    expect(sent[0]).toEqual({
      type: 'do',
      action: { kind: 'frontState', path: '/proj/shop', dir: 'apps/web' },
    });

    // Width 50 is clamped to 100 (minimum of picture::WIDTHS = 100..=2000), chunks assembled in order
    const dataUrl = await fetchFrontShotChunked(transport, {
      path: '/proj/shop',
      dir: 'apps/web',
      problemId: 'p-1',
      width: 50,
    });
    expect(dataUrl).toBe('data:image/jpeg;base64,QUFBQkJC');
    expect(sent[1]).toEqual({
      type: 'do',
      action: { kind: 'frontShot', path: '/proj/shop', dir: 'apps/web', problemId: 'p-1', width: 100, offset: 0 },
    });
    expect(sent[2]).toEqual({
      type: 'do',
      action: { kind: 'frontShot', path: '/proj/shop', dir: 'apps/web', problemId: 'p-1', width: 100, offset: 4 },
    });

    // Action::FrontFix uses `problemIds`
    await runFrontFix(transport, '/proj/shop', ['p-1'], 'apps/web');
    expect(sent[3]).toEqual({
      type: 'do',
      action: { kind: 'frontFix', path: '/proj/shop', dir: 'apps/web', problemIds: ['p-1'] },
    });

    // Action::FrontKeep uses `problemId` + `kept`
    const keptEntry = await runFrontKeep(transport, '/proj/shop', 'p-1', true, 'apps/web');
    expect(sent[4]).toEqual({
      type: 'do',
      action: { kind: 'frontKeep', path: '/proj/shop', dir: 'apps/web', problemId: 'p-1', kept: true },
    });
    expect(keptEntry?.state.problems['p-1']?.status).toBe('kept');
  });

  it('polls incremental events via Action::FrontState { afterSeq } and resyncs on sequence gap', async () => {
    const pf = makePhoneFrontState({ seq: 3 });
    const { transport, sent } = makeNativeTransport((req: unknown) => {
      const action = (req as { action: Record<string, unknown> }).action;
      if (action.kind === 'frontState' && action.afterSeq === 3) {
        return {
          type: 'done',
          data: {
            events: [
              {
                root: '/proj/shop',
                dir: 'apps/web',
                seq: 4,
                events: [{ type: 'run', run: { ...pf.run!, checked: 8 } }],
              },
            ],
          },
        };
      }
      if (action.kind === 'frontState' && action.afterSeq === 4) {
        // Gap: jumps to seq 7 -> must trigger full frontState resync
        return {
          type: 'done',
          data: { events: [{ root: '/proj/shop', dir: 'apps/web', seq: 7, events: [] }] },
        };
      }
      if (action.kind === 'frontState' && action.afterSeq === undefined) {
        return { type: 'done', data: makePhoneFrontState({ seq: 7, run: { ...pf.run!, checked: 12 } }) };
      }
      return { type: 'done', data: null };
    });

    const initial = hydratePhoneFrontState(pf);
    const after4 = await pollFrontUpdates(transport, '/proj/shop', initial);
    expect(sent[0]).toEqual({
      type: 'do',
      action: { kind: 'frontState', path: '/proj/shop', dir: 'apps/web', afterSeq: 3 },
    });
    expect(after4.seq).toBe(4);
    expect(after4.state.run?.checked).toBe(8);

    const afterGap = await pollFrontUpdates(transport, '/proj/shop', after4);
    expect(afterGap.seq).toBe(7);
    expect(afterGap.state.run?.checked).toBe(12);
  });

  it('resyncs full state when backend reports resync: true (evicted >64 batches) or new Desk epoch after restart', async () => {
    const pf = makePhoneFrontState({ epoch: 'ep-1', seq: 10 });
    let phase: 'evicted' | 'restarted' = 'evicted';
    const { transport, sent } = makeNativeTransport((req: unknown) => {
      const action = (req as { action: Record<string, unknown> }).action;
      if (action.kind === 'frontState' && action.afterSeq !== undefined) {
        if (phase === 'evicted') {
          return { type: 'done', data: { epoch: 'ep-1', seq: 90, resync: true, events: [] } };
        }
        return { type: 'done', data: { epoch: 'ep-2', seq: 1, resync: true, events: [] } };
      }
      if (action.kind === 'frontState' && action.afterSeq === undefined) {
        if (phase === 'evicted') {
          return {
            type: 'done',
            data: makePhoneFrontState({ epoch: 'ep-1', seq: 90, run: { ...pf.run!, checked: 90 } }),
          };
        }
        return {
          type: 'done',
          data: makePhoneFrontState({ epoch: 'ep-2', seq: 1, run: { ...pf.run!, checked: 1 } }),
        };
      }
      return { type: 'done', data: null };
    });

    const initial = hydratePhoneFrontState(pf);
    const synced1 = await pollFrontUpdates(transport, '/proj/shop', initial);
    expect(sent[0]).toEqual({
      type: 'do',
      action: { kind: 'frontState', path: '/proj/shop', dir: 'apps/web', afterSeq: 10, epoch: 'ep-1' },
    });
    expect(synced1.seq).toBe(90);
    expect(synced1.state.run?.checked).toBe(90);

    // Desk restarted with new epoch ep-2 and seq=1 -> must resync instead of silently skipping!
    phase = 'restarted';
    const synced2 = await pollFrontUpdates(transport, '/proj/shop', synced1);
    expect(synced2.epoch).toBe('ep-2');
    expect(synced2.seq).toBe(1);
    expect(synced2.state.run?.checked).toBe(1);
  });

  it('older Desk (bad_request / unknown action) silently returns null, while real connection error on owner action propagates', async () => {
    const { transport: olderDesk } = makeNativeTransport(() => ({
      type: 'error',
      code: 'bad_request',
      message: 'not a valid request',
    }));
    expect(await fetchFrontSnapshot(olderDesk, '/proj/shop')).toBeNull();

    // Real connection error on owner-initiated FrontFix MUST propagate so UI shows it
    const { transport: brokenConn } = makeNativeTransport(() => {
      throw new Error('connection lost');
    });
    await expect(runFrontFix(brokenConn, '/proj/shop', ['p-1'])).rejects.toThrow();
  });

  it('demo data includes a valid FrontSnapshot with problems and shot previews', () => {
    const plSnap = demoFrontSnapshot('pl');
    const enSnap = demoFrontSnapshot('en');
    expect(plSnap.project.root).toBe('/demo/flower-shop');
    expect(plSnap.problems).toHaveLength(2);
    expect(plSnap.problems[0].title.pl).toContain('Zapłać');
    expect(enSnap.problems[0].title.en).toContain('Pay');
    expect(getDemoMobileShot('demo-cart-before')).toContain('data:image/svg+xml');
    expect(getDemoMobileShot('demo-cart-after')).toContain('data:image/svg+xml');
  });

  it('hydrates PhoneFrontState cleanly when autoFix is false and lastAutoFix is null or omitted', async () => {
    const emptyAutoFix = makePhoneFrontState({ autoFix: false, lastAutoFix: null });
    const { transport } = makeNativeTransport(() => ({ type: 'done', data: emptyAutoFix }));
    const res = await fetchFrontSnapshot(transport, '/proj/shop');
    expect(res).not.toBeNull();
    expect(res!.state.project.root).toBe('/proj/shop');
    expect(Object.keys(res!.state.problems)).toEqual(['p-1']);
  });
});
