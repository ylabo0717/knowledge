import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test } from 'vitest';
import { report } from './score.mts';
import type { Run } from './types.mts';

function read(name: string, method: 'fulltext' | 'hybrid'): Run {
  const file = `scripts/search-benchmark/baseline/${name}-${method}.json.gz`;
  const run: Run = JSON.parse(gunzipSync(readFileSync(file)).toString('utf8'));
  expect(`${run.dataset}-${run.scope}`).toBe(name);
  expect(run.method).toBe(method);
  return run;
}

test.each([
  // 入力、質問数、全文検索の空振り、おすすめ検索の上位 3 件に正解がある質問数、同じく空振り
  ['faq-small', 1991, 1990, 1801, 42],
  ['faq-large', 1991, 1982, 1566, 24],
  ['miracl-small', 128, 128, 124, 0],
  ['miracl-large', 860, 860, 798, 0],
] as const)(
  '原文とモデルを使わずに %s の全文検索とおすすめ検索を比べる',
  (name, count, empty, hits, hybridEmpty) => {
    const result = report(read(name, 'fulltext'), read(name, 'hybrid'));
    expect(result.before.metrics).toMatchObject({ count, empty, hit3: 0 });
    expect(result.after?.metrics).toMatchObject({ count, empty: hybridEmpty, hit3: hits / count });
    expect(result.improved).toHaveLength(hits);
    expect(result.regressed).toEqual([]);
  },
);
