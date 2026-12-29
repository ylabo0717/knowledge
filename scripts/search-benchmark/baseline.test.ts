import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test } from 'vitest';
import { report } from './score.mts';
import type { Run } from './types.mts';

test.each([
  ['faq-small', 1991, 1990],
  ['faq-large', 1991, 1982],
  ['miracl-small', 128, 128],
  ['miracl-large', 860, 860],
] as const)('原文とモデルを使わずに %s の全文検索の基準値を再集計する', (name, count, empty) => {
  const file = `scripts/search-benchmark/baseline/${name}-fulltext.json.gz`;
  const run: Run = JSON.parse(gunzipSync(readFileSync(file)).toString('utf8'));
  expect(`${run.dataset}-${run.scope}`).toBe(name);
  expect(report(run).before.metrics).toMatchObject({ count, empty, hit3: 0 });
});
