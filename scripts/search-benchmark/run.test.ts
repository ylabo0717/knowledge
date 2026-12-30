import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { negativeOnly, readDataset, writeRun } from './run.mts';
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
  const documents = Array.from({ length: 21 }, (_, i) => ({
    id: String.fromCharCode(97 + i),
    title: 'FAQ',
    text: String(i),
  }));
  const ids = documents.map(({ id }) => id);
  const save = (top: string[]) =>
    writeRun({ ...input, documents }, file, 'memory', 'hybrid', {}, new Map([['1', top]]), true);
  save(ids.slice(0, 20));
  expect(JSON.parse(readFileSync(file, 'utf8')).rows[0]).toMatchObject({
    top: ['a', 'b', 'c'],
    candidates: ids.slice(0, 20),
  });
  expect(() => save(ids)).toThrow();
  expect(() => save(['a', 'b', 'c', 'x'])).toThrow();
  expect(() => save(['a', 'b', 'c', 'c'])).toThrow();
});

it('質問ごとに無関係と判定された段落だけを検索し、判定がない質問は数えない', async () => {
  const data: Dataset = {
    dataset: 'miracl',
    scope: 'small',
    documents: [
      ...input.documents,
      { id: 'd', title: '', text: '段落' },
      { id: 'e', title: '', text: '段落' },
    ],
    queries: [
      { ...question, relevant: ['a'], irrelevant: ['b'] },
      { ...question, id: '2', relevant: ['b'], irrelevant: ['a', 'c'] },
      { ...question, id: '3' },
      { ...question, id: '4', relevant: ['e'], irrelevant: ['a', 'b', 'c', 'd'] },
    ],
  };
  const report = await negativeOnly(data, async ({ queries, documents }) => {
    expect(queries).toHaveLength(1);
    expect(documents.map((doc) => doc.id)).toEqual(queries[0]?.irrelevant);
    const result = documents.filter((doc) => doc.id !== 'b').map((doc) => doc.id);
    return new Map(queries.map(({ id }) => [id, result]));
  });
  expect(report).toMatchObject({
    count: 3,
    withResults: 2,
    skipped: 1,
    rows: [
      { id: '1', irrelevant: ['b'], top: [] },
      { id: '2', irrelevant: ['a', 'c'], top: ['a', 'c'] },
      { id: '4', irrelevant: ['a', 'b', 'c', 'd'], top: ['a', 'c', 'd'] },
    ],
  });
  await expect(negativeOnly(data, async () => new Map())).rejects.toThrow();
  for (const top of [['e'], ['b', 'b'], ['a', 'b', 'c', 'd']]) {
    const rankings = new Map([
      ['1', []],
      ['2', []],
      ['4', top],
    ]);
    await expect(negativeOnly(data, async () => rankings)).rejects.toThrow();
  }
  await expect(negativeOnly(input, async () => new Map())).rejects.toThrow();
});
