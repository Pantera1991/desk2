import type { FrontRect, FrontSnapshot } from '@desk2/protocol';
import type { IrohTransport } from '../irohTransport';

export type MobileFrontTransport =
  | IrohTransport
  | {
      call?: (method: string, params?: unknown) => Promise<unknown>;
      request?: (method: string, params?: unknown) => Promise<unknown>;
    };

async function invoke(
  transport: MobileFrontTransport | null | undefined,
  method: string,
  params: unknown,
): Promise<unknown> {
  if (!transport) return null;
  const anyT = transport as {
    call?: (m: string, p?: unknown) => Promise<unknown>;
    request?: (m: string, p?: unknown) => Promise<unknown>;
  };
  if (typeof anyT.call === 'function') return anyT.call(method, params);
  if (typeof anyT.request === 'function') return anyT.request(method, params);
  return null;
}

/**
 * Optional transport adapter for Front ("Ekrany") on mobile.
 * On an older Desk that does not implement front endpoints yet, every read silently returns `null`
 * and shows NO error (item 14).
 */
export async function fetchFrontSnapshot(
  transport: MobileFrontTransport | null | undefined,
  projectPath: string,
): Promise<FrontSnapshot | null> {
  if (!transport || !projectPath) return null;
  try {
    const res = await invoke(transport, 'front_snapshot', { path: projectPath });
    if (!res || typeof res !== 'object' || !('project' in res)) return null;
    return res as FrontSnapshot;
  } catch {
    // Older Desk without front support: silently ignore, never show an error.
    return null;
  }
}

/**
 * Requests a small/thumbnail shot image from Desk on demand (only when the user opens a problem
 * or before/after screen, item 15).
 */
export async function fetchFrontShotThumb(
  transport: MobileFrontTransport | null | undefined,
  projectPath: string,
  shotName: string,
  rect?: FrontRect,
): Promise<string | null> {
  if (!transport || !projectPath || !shotName) return null;
  try {
    const res = await invoke(transport, 'front_shot', {
      path: projectPath,
      name: shotName,
      thumb: true,
      maxWidth: 480,
      rect,
    });
    if (typeof res === 'string' && res.length > 0) return res;
    if (res && typeof res === 'object' && 'dataUrl' in res && typeof (res as { dataUrl: unknown }).dataUrl === 'string') {
      return (res as { dataUrl: string }).dataUrl;
    }
    return null;
  } catch {
    return null;
  }
}

export async function runFrontFix(
  transport: MobileFrontTransport | null | undefined,
  projectPath: string,
  problemIds: string[],
): Promise<void> {
  if (!transport) throw new Error('Brak połączenia z komputerem.');
  await invoke(transport, 'front_fix', { path: projectPath, problemIds });
}

export async function runFrontKeep(
  transport: MobileFrontTransport | null | undefined,
  projectPath: string,
  problemId: string,
  kept: boolean,
): Promise<void> {
  if (!transport) throw new Error('Brak połączenia z komputerem.');
  await invoke(transport, 'front_keep', { path: projectPath, problemId, kept });
}
