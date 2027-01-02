// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { askExtension } from './ai-review-bridge';

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
afterEach(() => void vi.useRealTimers());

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
