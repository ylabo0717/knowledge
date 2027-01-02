import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { repeat } from './repeat.js';

describe('repeat', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('すぐ 1 回行い、終わってから決めた時間を空けて次を行う（長引いても重ねない）', async () => {
    const finishes: (() => void)[] = [];
    const work = vi.fn(() => new Promise<void>((resolve) => finishes.push(resolve)));
    repeat(work, { waitMs: 1000, retryMs: 60_000, onError: vi.fn() });
    expect(work).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5000);
    expect(work).toHaveBeenCalledTimes(1);

    finishes[0]?.();
    await vi.advanceTimersByTimeAsync(999);
    expect(work).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(work).toHaveBeenCalledTimes(2);
  });

  it('失敗したら知らせ、長めに空けてからまた行う', async () => {
    const failure = new Error('DB につながらない');
    const work = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(undefined);
    const onError = vi.fn();
    repeat(work, { waitMs: 1000, retryMs: 60_000, onError });

    await vi.advanceTimersByTimeAsync(59_999);
    expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
    expect(work).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(work).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(work).toHaveBeenCalledTimes(3);
  });

  it('止めると、行っている回が終わるのを待って返り、次を行わない', async () => {
    let finish = () => {};
    const work = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const stop = repeat(work, { waitMs: 1000, retryMs: 60_000, onError: vi.fn() });

    const stopped = vi.fn();
    void stop().then(stopped);
    await vi.advanceTimersByTimeAsync(5000);
    expect(stopped).not.toHaveBeenCalled();

    finish();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(stopped).toHaveBeenCalled();
    expect(work).toHaveBeenCalledTimes(1);
  });

  it('待たせずに続けている仕事があっても次の回を行い、止めるときは、その仕事が終わるのも待つ', async () => {
    const finishes: (() => void)[] = [];
    const work = vi.fn(async () => [new Promise<void>((resolve) => finishes.push(resolve))]);
    const stop = repeat(work, { waitMs: 1000, retryMs: 60_000, onError: vi.fn() });
    await vi.advanceTimersByTimeAsync(2000);
    expect(work).toHaveBeenCalledTimes(3);

    const stopped = vi.fn();
    void stop().then(stopped);
    finishes[0]?.();
    finishes[2]?.();
    await vi.advanceTimersByTimeAsync(5000);
    expect(stopped).not.toHaveBeenCalled();
    finishes[1]?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toHaveBeenCalled();
    expect(work).toHaveBeenCalledTimes(3);
  });

  it('待たせずに続けている仕事が失敗したら知らせるが、次の回は遅らせない', async () => {
    const failure = new Error('DB につながらない');
    const work = vi
      .fn<() => Promise<Promise<void>[]>>()
      .mockResolvedValueOnce([Promise.reject(failure)])
      .mockResolvedValue([]);
    const onError = vi.fn();
    const stop = repeat(work, { waitMs: 1000, retryMs: 60_000, onError });

    await vi.advanceTimersByTimeAsync(1000);
    expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
    expect(work).toHaveBeenCalledTimes(2);
    await stop();
  });

  it('次を待っている間に止めると、すぐ返る', async () => {
    const work = vi.fn(async () => {});
    const stop = repeat(work, { waitMs: 1000, retryMs: 60_000, onError: vi.fn() });
    await vi.advanceTimersByTimeAsync(0);

    await stop();

    await vi.advanceTimersByTimeAsync(5000);
    expect(work).toHaveBeenCalledTimes(1);
  });
});
