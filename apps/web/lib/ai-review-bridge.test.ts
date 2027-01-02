// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { askExtension, onExtensionReady } from './ai-review-bridge';

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** 拡張の代わりに、頼みに答える */
const answer = (id: number, given: unknown) =>
  window.dispatchEvent(
    new MessageEvent('message', {
      source: window,
      origin: location.origin,
      data: { knowledge: 'ai-review', id, answer: given },
    }),
  );

it('続けて頼んでも、答えを取り違えない', async () => {
  const posted = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
  const asks = [askExtension({ type: 'agents' }), askExtension({ type: 'agents' })];
  const [first, second] = posted.mock.calls.map(([message]) => message.id);
  const list = (installed: boolean) => ({
    ok: true,
    agents: [{ agent: 'codex', installed }],
    preferred: null,
  });
  // あとから頼んだほうが先に答える
  answer(second, list(true));
  answer(first, list(false));
  expect(await Promise.all(asks)).toEqual([list(false), list(true)]);
});

it.each([
  ['hello', { type: 'hello' }, 3_000],
  ['agents', { type: 'agents' }, 15_000],
  ['stop', { type: 'stop', reviewId: 'r1' }, 3_000],
  // 連携プログラムは 10 分で CLI を止める。それより長く待つ
  ['review', { type: 'review', reviewId: 'r1', secret: 's1' }, 15 * 60_000],
] as const)('%s は、決めた時間が過ぎるまで答えを待つ', async (_, ask, limit) => {
  const posted = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
  const waited = askExtension(ask);
  vi.advanceTimersByTime(limit - 1);
  answer(posted.mock.calls[0]?.[0].id, { ok: false, trouble: 'host_missing' });
  expect(await waited).toEqual({ ok: false, trouble: 'host_missing' });
  const ignored = askExtension(ask);
  vi.advanceTimersByTime(limit);
  expect(await ignored).toBeNull();
});

it('拡張がページに入るたびに、画面に知らせる。2 度入っても、答えるのは 1 つだけ', async () => {
  const posted = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
  const sendMessage = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal('chrome', { runtime: { sendMessage } });
  for (const _ of ['登録から', '差し込みから']) {
    vi.resetModules();
    const script = '../public/ai-review/extension/content.js';
    await import(script);
  }
  // 許すのをやめてから許し直したときも、残っていた content.js の所にもう 1 度入る
  expect(posted).toHaveBeenCalledTimes(2);
  const arrive = (data: unknown, source: Window | null = window) =>
    window.dispatchEvent(new MessageEvent('message', { source, origin: location.origin, data }));
  const ready = vi.fn();
  const stop = onExtensionReady(ready);
  const [message, origin] = posted.mock.calls[0] as unknown as [unknown, string];
  expect(origin).toBe(location.origin);
  arrive(message);
  expect(ready).toHaveBeenCalledTimes(1);
  arrive(message, null);
  arrive({ knowledge: 'ai-review', id: 1, ask: { type: 'stop' } });
  stop();
  arrive(message);
  expect(ready).toHaveBeenCalledTimes(1);
  // 知らせは、頼みとして拡張に届けない
  expect(sendMessage.mock.calls).toEqual([[{ type: 'stop' }]]);
});
