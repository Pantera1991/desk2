import { describe, expect, it, vi } from 'vitest';
import { hydrateFrontSnapshot, selectOpenProblems } from '@desk2/protocol';
import { demoFrontSnapshot, getDemoMobileShot } from '../demo/frontDemo';
import { fetchFrontShotThumb, fetchFrontSnapshot } from './frontClient';

describe('Mobile Front (items 13-15)', () => {
  it('14. older Desk without front_snapshot silently returns null and never throws', async () => {
    const olderDesk = {
      call: vi.fn().mockRejectedValue(new Error('unknown method: front_snapshot')),
    };
    const snap = await fetchFrontSnapshot(olderDesk, '/proj/web');
    expect(snap).toBeNull();
    expect(olderDesk.call).toHaveBeenCalledWith('front_snapshot', { path: '/proj/web' });
  });

  it('14. demo data includes a valid FrontSnapshot with problems and shot previews', () => {
    const plSnap = demoFrontSnapshot('pl');
    const enSnap = demoFrontSnapshot('en');
    const state = hydrateFrontSnapshot(plSnap);

    expect(state.project.root).toBe('/demo/flower-shop');
    expect(selectOpenProblems(state).length).toBe(2);
    expect(plSnap.problems[0].title.pl).toContain('Zapłać');
    expect(enSnap.problems[0].title.en).toContain('Pay');
    expect(getDemoMobileShot('demo-cart-before')).toContain('data:image/svg+xml');
    expect(getDemoMobileShot('demo-cart-after')).toContain('data:image/svg+xml');
  });

  it('15. shot requests ask for small thumbnails (thumb: true, maxWidth: 480) on demand and degrade gracefully', async () => {
    const transport = {
      call: vi.fn().mockResolvedValue({ dataUrl: 'data:image/png;base64,AAA' }),
    };
    const uri = await fetchFrontShotThumb(transport, '/proj/web', 'shot-1.png', {
      x: 10,
      y: 20,
      width: 100,
      height: 40,
    });
    expect(uri).toBe('data:image/png;base64,AAA');
    expect(transport.call).toHaveBeenCalledWith('front_shot', {
      path: '/proj/web',
      name: 'shot-1.png',
      thumb: true,
      maxWidth: 480,
      rect: { x: 10, y: 20, width: 100, height: 40 },
    });

    const failingTransport = {
      call: vi.fn().mockRejectedValue(new Error('timeout')),
    };
    const failed = await fetchFrontShotThumb(failingTransport, '/proj/web', 'shot-1.png');
    expect(failed).toBeNull();
  });
});
