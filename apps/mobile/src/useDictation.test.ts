import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntime, deferred, flush, type Runtime } from './testing/hookRuntime';
vi.mock('react', async () => (await import('./testing/hookRuntime')).reactMock);
const env=vi.hoisted(()=>({voice:null as any}));
vi.mock('./callVoice',()=>({loadCallVoice:()=>env.voice}));
import { useDictation } from './useDictation';
let rt:Runtime;
beforeEach(()=>{rt=createRuntime();});
afterEach(()=>rt.unmount());
describe('dictation only after an explicit tap',()=>{
  it('uses the recognizer result instead of a scripted PR sentence and never sends it',async()=>{
    let handlers:any;
    env.voice={requestPermissions:vi.fn(async()=>true),listen:vi.fn(h=>{handlers=h;}),stopListening:vi.fn()};
    const receive=vi.fn();
    const render=()=>rt.render(()=>useDictation(true,receive));
    expect(render().recording).toBe(false);
    expect(env.voice.requestPermissions).not.toHaveBeenCalled();
    await render().toggle();
    handlers.onInterim('początek');
    expect(render().interim).toBe('początek');
    handlers.onFinal('prawdziwe słowa'); handlers.onEnd();
    expect(receive).toHaveBeenCalledExactlyOnceWith('prawdziwe słowa');
    expect(render().recording).toBe(false);
  });
  it('shows denied/unavailable errors and stops when the screen closes',async()=>{
    const receive=vi.fn();
    env.voice={requestPermissions:vi.fn(async()=>false),listen:vi.fn(),stopListening:vi.fn()};
    const render=(enabled=true)=>rt.render(()=>useDictation(enabled,receive));
    await render().toggle();
    expect(render().error).toBe('permission');
    expect(env.voice.listen).not.toHaveBeenCalled();
    env.voice.requestPermissions.mockResolvedValue(true);
    await render().toggle();
    render(false);
    expect(env.voice.stopListening).toHaveBeenCalled();
  });
  it('ignores a permission result after leaving the screen',async()=>{
    const gate=deferred<boolean>();
    env.voice={requestPermissions:()=>gate.promise,listen:vi.fn(),stopListening:vi.fn()};
    const receive=vi.fn();
    const render=(enabled=true)=>rt.render(()=>useDictation(enabled,receive));
    void render().toggle();
    render(false);
    gate.resolve(true); await flush();
    expect(env.voice.listen).not.toHaveBeenCalled();
    expect(receive).not.toHaveBeenCalled();
  });
});

it('does not insert speech into another session after changing tabs', async () => {
  let handlers:any;
  env.voice={requestPermissions:async()=>true,listen:(h:any)=>{handlers=h;},stopListening:vi.fn()};
  const receive=vi.fn();
  const render=(scope:string)=>rt.render(()=>useDictation(true,receive,scope));
  await render('first').toggle();
  const previous=handlers;
  render('second');
  previous.onFinal('for first');
  expect(receive).not.toHaveBeenCalled();
  expect(render('second').recording).toBe(false);
});

describe('encrypted dictation through Desk TinyASR with lossless fallback', () => {
  it('streams live interim and final text from Desk when connected and flushes on stop', async () => {
    let onEvent: any;
    const handle = { setSpeaker: vi.fn(), setMuted: vi.fn(), bargeIn: vi.fn(), stop: vi.fn(async () => {}) };
    const transport = {
      openDictationAudio: vi.fn(async (opts: any) => {
        onEvent = opts.onEvent;
        return handle;
      }),
    };
    env.voice = { requestPermissions: vi.fn(async () => true), listen: vi.fn(), stopListening: vi.fn() };
    const receive = vi.fn();
    const render = () => rt.render(() => useDictation(true, receive, 's1', { transport, online: true }));

    await render().toggle();
    expect(transport.openDictationAudio).toHaveBeenCalledOnce();
    expect(env.voice.requestPermissions).toHaveBeenCalledWith(false);
    expect(env.voice.listen).not.toHaveBeenCalled();
    expect(render().source).toBe('desk');

    onEvent({ kind: 'interim', text: 'zrób commit' });
    expect(render().interim).toBe('zrób commit');
    onEvent({ kind: 'final', text: 'zrób commit na branchu' });
    expect(receive).toHaveBeenCalledWith('zrób commit na branchu');
    expect(render().interim).toBe('');

    // Partial in flight when tapping Stop: bargeIn asks Desk to flush, and empty ack commits interim instead of losing it.
    onEvent({ kind: 'interim', text: 'i wypchnij' });
    await render().toggle();
    expect(handle.bargeIn).toHaveBeenCalledOnce();
    onEvent({ kind: 'final', text: '' });
    expect(receive).toHaveBeenCalledWith('i wypchnij');
    expect(handle.stop).toHaveBeenCalledOnce();
    expect(render().recording).toBe(false);
  });

  it('keeps already-recognized text if the connection drops mid-dictation', async () => {
    let onEvent: any;
    const handle = { setSpeaker: vi.fn(), setMuted: vi.fn(), bargeIn: vi.fn(), stop: vi.fn(async () => {}) };
    const transport = {
      openDictationAudio: vi.fn(async (opts: any) => {
        onEvent = opts.onEvent;
        return handle;
      }),
    };
    env.voice = { requestPermissions: vi.fn(async () => true), listen: vi.fn(), stopListening: vi.fn() };
    const receive = vi.fn();
    const render = () => rt.render(() => useDictation(true, receive, 's1', { transport, online: true }));

    await render().toggle();
    onEvent({ kind: 'interim', text: 'ważne zdanie przed zerwaniem' });
    onEvent({ kind: 'fallback', reason: 'stream_closed' });

    expect(receive).toHaveBeenCalledExactlyOnceWith('ważne zdanie przed zerwaniem');
    expect(render().recording).toBe(false);
    expect(render().error).toBe('');
  });

  it('falls back seamlessly to system recognition when offline, on older Desk, or without model', async () => {
    for (const scenario of [
      { online: false, open: vi.fn() },
      { online: true, open: vi.fn(async () => { throw new Error('no_call:no such call'); }) },
      { online: true, open: vi.fn(async () => { throw new Error('unavailable:tinyasr is not ready'); }) },
    ]) {
      rt.unmount();
      rt = createRuntime();
      let handlers: any;
      env.voice = { requestPermissions: vi.fn(async () => true), listen: vi.fn((h) => { handlers = h; }), stopListening: vi.fn() };
      const receive = vi.fn();
      const render = () => rt.render(() => useDictation(true, receive, 's1', { transport: { openDictationAudio: scenario.open }, online: scenario.online }));

      await render().toggle();
      expect(render().source).toBe('phone');
      expect(render().error).toBe('');
      handlers.onFinal('tekst systemowy');
      handlers.onEnd();
      expect(receive).toHaveBeenCalledExactlyOnceWith('tekst systemowy');
    }
  });
});
