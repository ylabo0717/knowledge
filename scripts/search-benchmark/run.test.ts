import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readDataset, writeRun } from './run.mts';
import type { Dataset, Run } from './types.mts';

const question = { id: '1', text: '質問文', relevant: ['a', 'b'], irrelevant: [] };
const input: Dataset = {
  dataset: 'faq',
  scope: 'small',
  documents: ['a', 'b', 'c'].map((id) => ({
    id,
    title: 'FAQ',
    text: id === 'b' ? '回答文' : '同じ回答文',
  })),
  queries: [question],
  originalQueries: [
    { ...question, relevant: ['a'] },
    { ...question, id: '2', relevant: ['b'] },
  ],
};

it('同じ質問の検索結果を元の質問ごとにも記録し、原文を残さない', ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), 'search-'));
  onTestFinished(() => rmSync(dir, { recursive: true }));
  const file = join(dir, 'out.json');
  const save = (top: string[]) =>
    writeRun(input, file, 'memory', 'fulltext', {}, new Map([['1', top]]));
  expect(() => save(['absent'])).toThrow();
  save(['c']);
  const raw = readFileSync(file, 'utf8');
  expect(() => readDataset(file)).toThrow(/検証済み/);
  expect(raw).not.toMatch(/質問文|回答文/);
  const result: Run = JSON.parse(raw);
  expect(result.rows[0]?.equivalent?.sort()).toEqual(['a', 'b', 'c']);
  expect(result.originalRows).toMatchObject([
    { id: '1', relevant: ['a'], top: ['c'] },
    { id: '2', relevant: ['b'], top: ['c'] },
  ]);
});

it('再順位付け用に4位以降も残し、採点は上位3件に限る', ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), 'rank-'));
  onTestFinished(() => rmSync(dir, { recursive: true }));
  const file = join(dir, 'out.json');
  const extended = {
    ...input,
    documents: [...input.documents, { id: 'd', title: 'FAQ', text: '追加' }],
  };
  const save = (last: string) =>
    writeRun(extended, file, 'memory', 'hybrid', {}, new Map([['1', ['c', 'b', 'a', last]]]), true);
  save('d');
  expect(JSON.parse(readFileSync(file, 'utf8')).rows[0]).toMatchObject({
    top: ['c', 'b', 'a'],
    candidates: ['c', 'b', 'a', 'd'],
  });
  expect(() => save('x')).toThrow();
  expect(() => save('c')).toThrow();
});
