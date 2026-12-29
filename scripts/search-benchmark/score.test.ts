import { expect, test } from 'vitest';
import { report } from './score.mts';
import type { Row, Run } from './types.mts';

const row: Row = { id: 'a', relevant: ['1', '2'], irrelevant: ['3'], top: ['3', '1', '2'] };
const run: Run = {
  version: 1,
  dataset: 'miracl',
  scope: 'small',
  inputHash: 'a'.repeat(64),
  commit: 'b'.repeat(40),
  backend: 'memory',
  method: 'hybrid',
  settings: {},
  rows: [
    row,
    { ...row, id: 'b', top: ['4', '3', '1'] },
    { ...row, id: 'c', top: ['2'] },
    { ...row, id: 'd', top: [] },
  ],
};

test('複数正解の一部だけを返した質問と0件の質問も同じ重みで採点する', () => {
  expect(report(run).before.metrics).toEqual({
    count: 4,
    top1: 1 / 4,
    hit3: 3 / 4,
    mrr3: (1 / 2 + 1 / 3 + 1) / 4,
    recall3: (1 + 1 / 2 + 1 / 2) / 4,
    empty: 1,
    irrelevantFirst: 1,
    unjudgedFirst: 1,
  });
});

test('FAQの同文回答を含む集計と重複統合前の集計は、文書IDでの集計と分ける', () => {
  const faq = { ...row, irrelevant: [], equivalent: ['1', '2', '3'] };
  const before = report({
    ...run,
    dataset: 'faq',
    rows: [faq],
    originalRows: [
      { ...faq, relevant: ['1'] },
      { ...faq, id: 'b', relevant: ['2'] },
    ],
  }).before;
  expect(before.metrics.top1).toBe(0);
  expect(before.sameText?.top1).toBe(1);
  expect(before.original?.count).toBe(2);
  expect(before.original?.mrr3).toBe((1 / 2 + 1 / 3) / 2);
});

test('質問IDで対応付け、Hit@3の増減が相殺しても両方向と順位だけの差を残す', () => {
  const after = {
    ...run,
    backend: 'postgres',
    rows: [
      { ...row, id: 'd', top: ['1'] },
      { ...row, id: 'c', top: ['3'] },
      ...run.rows.slice(1, 2),
      { ...row, top: ['1', '3', '2'] },
    ],
  };
  expect(report(run, after)).toMatchObject({
    improved: ['d'],
    regressed: ['c'],
    changes: [
      { id: 'a', before: ['3', '1', '2'], after: ['1', '3', '2'] },
      { id: 'c', before: ['2'], after: ['3'] },
      { id: 'd', before: [], after: ['1'] },
    ],
  });
  expect(report(run, run)).toMatchObject({ improved: [], regressed: [], changes: [] });
});

test('入力、質問、判定が変わった結果は比較しない', () => {
  for (const changed of [
    { dataset: 'faq' as const },
    { inputHash: 'c'.repeat(64) },
    { scope: 'large' as const },
    { rows: run.rows.slice(1) },
    { rows: [{ ...row, id: 'z' }, ...run.rows.slice(1)] },
    { rows: [{ ...row, relevant: ['2'] }, ...run.rows.slice(1)] },
    { rows: [{ ...row, irrelevant: [] }, ...run.rows.slice(1)] },
  ]) {
    expect(() => report(run, { ...run, ...changed })).toThrow();
  }
});

test('不正な判定や順位は単独の再集計でも拒否する', () => {
  for (const rows of [
    [],
    [row, row],
    [{ ...row, id: '' }],
    [{ ...row, relevant: [] }],
    [{ ...row, irrelevant: ['1'] }],
    [{ ...row, equivalent: ['2'] }],
    [{ ...row, equivalent: ['1', '2', '3'] }],
    [{ ...row, top: [''] }],
    [{ ...row, top: ['1', '1'] }],
    [{ ...row, top: ['1', '2', '3', '4'] }],
  ]) {
    expect(() => report({ ...run, rows })).toThrow();
  }
});
