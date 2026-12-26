import { describe, expect, it } from 'vitest';
import { checkReadiness, type ReadinessDeps } from './readiness.js';

const now = new Date('2026-12-24T10:00:00.000+09:00');
const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
const down = new Error('つながらない');
const fail = () => Promise.reject(down);

/** すべて動いている状態から、変えたいところだけを渡す */
const check = (changes: Partial<ReadinessDeps> = {}) =>
  checkReadiness({
    storage: { get: async () => null },
    outbox: { oldestDueAt: async () => null },
    jobs: { lastCompletedAt: async () => minutesAgo(1) },
    clock: { now: () => now },
    ...changes,
  });

describe('checkReadiness', () => {
  it('すべて動いていれば、使えない部分はない', async () => {
    expect(await check()).toEqual([]);
  });

  it('ストレージを読めなければ storage', async () => {
    expect(await check({ storage: { get: fail } })).toEqual([{ part: 'storage', error: down }]);
  });

  it('DB を読めなければ database だけを返し、ジョブ処理が止まったとは言わない', async () => {
    const outbox = { oldestDueAt: fail };
    expect(await check({ outbox, jobs: { lastCompletedAt: fail } })).toEqual([
      { part: 'database', error: down },
    ]);
  });

  it('DB とストレージの両方が使えなければ、両方を返す', async () => {
    const unready = await check({ storage: { get: fail }, jobs: { lastCompletedAt: fail } });
    expect(unready.map(({ part }) => part)).toEqual(['storage', 'database']);
  });

  it.each([
    ['5 分前なら動いている', minutesAgo(5), []],
    ['5 分より前なら止まっている', new Date(minutesAgo(5).getTime() - 1), [{ part: 'processing' }]],
    ['1 度も終わっていなければ、まだ動いていない', null, [{ part: 'processing' }]],
  ])('最後にジョブが終わったのが %s', async (_name, last, expected) => {
    expect(await check({ jobs: { lastCompletedAt: async () => last } })).toEqual(expected);
  });

  it.each([
    ['5 分前なら待つ', minutesAgo(5), []],
    ['5 分より前なら止まっている', new Date(minutesAgo(5).getTime() - 1), [{ part: 'events' }]],
  ])('配る時刻の来たイベントの記録が %s', async (_name, due, expected) => {
    expect(await check({ outbox: { oldestDueAt: async () => due } })).toEqual(expected);
  });
});
