import { describe, expect, it, vi } from 'vitest';
import { createSharedToggles } from './shared-toggles';

/** 送った値を覚え、テストが決めたときに返す偽の API */
function fakeApi() {
  const sent: boolean[] = [];
  const pending: {
    resolve: (on: boolean) => void;
    reject: (error: Error) => void;
  }[] = [];
  const request = (want: boolean) => {
    sent.push(want);
    return new Promise<boolean>((resolve, reject) => {
      pending.push({ resolve, reject });
    });
  };
  /** いちばん古い、まだ返していない送信に答える */
  const answer = (result: boolean | Error) => {
    const call = pending.shift();
    if (call === undefined) throw new Error('返す送信がない');
    if (result instanceof Error) call.reject(result);
    else call.resolve(result);
  };
  return { sent, request, answer };
}

describe('同じノートのボタンが共有する状態（createSharedToggles）', () => {
  it('この画面でまだ送っていないノートは undefined で、ボタンは描いたときの値を出す', () => {
    const states = createSharedToggles();
    expect(states.get('n1')).toBeUndefined();
  });

  it('送ると API が返した状態を覚え、同じノートのほかの入口のボタンにも知らせる', async () => {
    const states = createSharedToggles();
    const api = fakeApi();
    const card = vi.fn();
    const noteTop = vi.fn();
    states.subscribe(card);
    states.subscribe(noteTop);

    const done = states.send('n1', true, api.request);
    expect(states.get('n1')).toEqual({ on: undefined, sending: true });
    api.answer(true);
    expect(await done).toBe(true);

    // 描いたときの値が古いまま（戻るで出した前の画面）でも、覚えた状態にそろう
    expect(states.get('n1')).toEqual({ on: true, sending: false });
    expect(api.sent).toEqual([true]);
    expect(card).toHaveBeenCalled();
    expect(noteTop).toHaveBeenCalled();
  });

  it('送っている間は、同じノートのどのボタンを押しても送らない（二重送信しない）', async () => {
    const states = createSharedToggles();
    const api = fakeApi();
    const first = states.send('n1', true, api.request);
    // 読む画面の横と下のボタン、続けて 2 回押したとき
    expect(await states.send('n1', true, api.request)).toBeNull();
    expect(await states.send('n1', true, api.request)).toBeNull();
    api.answer(true);
    expect(await first).toBe(true);
    expect(api.sent).toEqual([true]);
  });

  it('ほかのノートは、送っている途中のノートを待たずに送れる', async () => {
    const states = createSharedToggles();
    const api = fakeApi();
    const a = states.send('a', true, api.request);
    const b = states.send('b', true, api.request);
    expect(api.sent).toEqual([true, true]);
    api.answer(true);
    api.answer(true);
    expect([await a, await b]).toEqual([true, true]);
  });

  it('送れなければ覚えた状態を変えずに誤りを投げ、もう一度押せば送り直せる', async () => {
    const states = createSharedToggles();
    const api = fakeApi();
    const saved = states.send('n1', true, api.request);
    api.answer(true);
    await saved;

    const failed = states.send('n1', false, api.request);
    api.answer(new TypeError('Failed to fetch'));
    await expect(failed).rejects.toThrow('Failed to fetch');
    expect(states.get('n1')).toEqual({ on: true, sending: false });

    const retried = states.send('n1', false, api.request);
    api.answer(false);
    expect(await retried).toBe(false);
    expect(api.sent).toEqual([true, false, false]);
  });

  it('やめたあとにもう一度できる', async () => {
    const states = createSharedToggles();
    const api = fakeApi();
    for (const want of [true, false, true]) {
      const done = states.send('n1', want, api.request);
      api.answer(want);
      expect(await done).toBe(want);
    }
    expect(api.sent).toEqual([true, false, true]);
    expect(states.get('n1')).toEqual({ on: true, sending: false });
  });

  it('外した入口は、知らせを受けなくなったボタンを呼ばない', async () => {
    const states = createSharedToggles();
    const api = fakeApi();
    const gone = vi.fn();
    const unsubscribe = states.subscribe(gone);
    unsubscribe();
    const done = states.send('n1', true, api.request);
    api.answer(true);
    await done;
    expect(gone).not.toHaveBeenCalled();
  });
});
