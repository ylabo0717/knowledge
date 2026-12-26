import { test } from 'vitest';
import { lineDiff } from './revision.js';

/**
 * 長い本文が丸ごと違うときの差分の速さ。探す手間に上限があるので、10 万行ずつでも 1 秒かからないのが目安
 * （上限なしに最小の差分を探すと数分かかり、何 GB も使う）。CI では走らせず、`pnpm --filter @knowledge/core bench` で測る
 */
test('lineDiff: 10 万行ずつが丸ごと違う本文', async ({ bench }) => {
  const lines = (prefix: string) =>
    Array.from({ length: 100_000 }, (_, i) => `${prefix} ${i} 行目`).join('\n');
  const before = lines('前');
  const after = lines('後');
  await bench('すべて消してすべて足す', () => {
    lineDiff(before, after);
  }).run();
});
