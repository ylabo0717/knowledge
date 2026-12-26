import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { settlesWithin } from './settles-within';

describe('settlesWithin', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('時間のうちに届けば true を返し、タイマーを残さない', async () => {
    await expect(settlesWithin(Promise.resolve('中身'), 150)).resolves.toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('時間のうちに失敗しても true を返す（失敗は中身を待つ側が受け取る）', async () => {
    await expect(settlesWithin(Promise.reject(new Error('404')), 150)).resolves.toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('時間を過ぎても届かなければ false を返す', async () => {
    const settled = vi.fn();
    const result = settlesWithin(new Promise(() => {}), 150).then(settled);
    await vi.advanceTimersByTimeAsync(149);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await result;
    expect(settled).toHaveBeenCalledWith(false);
  });
});
