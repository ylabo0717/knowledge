import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import type { Dataset, Row, Run } from './types.mts';

const knownInputs = new Set([
  '95d1fc83d6c9a172a35d32bf145f0dfb8a83032e161ddeeb0221dfa22398f684',
  'f47fd2d730c90300cea75761bca97d4d60baa03c0587923e14ba6af6baf10af0',
  '7ad7ae87cda6a5687a931d14d25c3aa00ecbe999d661a9187610ea2ecca2a0b1',
  '9020dfecb54b2952b72e4bfbbe32da6529e71ea253fd208f16535dab301814e8',
]);

function fingerprint(data: Dataset) {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

export function readDataset(path: string): Dataset {
  const data: Dataset = JSON.parse(readFileSync(path, 'utf8'));
  if (!knownInputs.has(fingerprint(data)))
    throw new Error('検証済みの入力と一致しません。prepare.py で作り直してください');
  return data;
}

export function runMetadata(
  input: Dataset,
  backend: string,
  method: string,
  settings: Run['settings'],
) {
  return {
    version: 1 as const,
    dataset: input.dataset,
    scope: input.scope,
    inputHash: fingerprint(input),
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    backend,
    method,
    settings: { ...settings, node: process.version, icu: process.versions.icu ?? 'none' },
  };
}

export function writeRun(
  input: Dataset,
  output: string,
  backend: string,
  method: string,
  settings: Run['settings'],
  rankings: Map<string, string[]>,
  keepCandidates = false,
) {
  const idsByText = new Map<string, string[]>();
  const texts = new Map<string, string>();
  for (const { id, text } of input.documents) {
    if (!id || texts.has(id)) throw new Error('文書 ID の欠落または重複');
    texts.set(id, text);
    const group = idsByText.get(text) ?? [];
    group.push(id);
    idsByText.set(text, group);
  }
  const queryIds = new Map(input.queries.map((q) => [q.text, q.id]));
  function row({ id, text, relevant, irrelevant }: Dataset['queries'][number]): Row {
    const key = queryIds.get(text);
    const top = key && rankings.get(key);
    if (
      !top ||
      top.length > (keepCandidates ? 20 : 3) ||
      new Set(top).size !== top.length ||
      [...top, ...relevant, ...irrelevant].some((doc) => !texts.has(doc))
    ) {
      throw new Error(`検索結果または文書 ID が不正です (${id})`);
    }
    const result: Row = { id, relevant, irrelevant, top: top.slice(0, 3) };
    if (keepCandidates) result.candidates = top;
    if (input.dataset === 'faq') {
      const same = relevant.flatMap((doc) => idsByText.get(texts.get(doc) ?? '') ?? []);
      result.equivalent = [...new Set(same)];
    }
    return result;
  }
  const run: Run = {
    ...runMetadata(input, backend, method, settings),
    rows: input.queries.map(row),
    originalRows: input.originalQueries?.map(row),
  };
  writeFileSync(output, `${JSON.stringify(run)}\n`);
}

// 通常の採点とは別に、正解も未判定の段落も入れず、質問ごとに新しい索引で検索する。
export async function negativeOnly(
  input: Dataset,
  search: (data: Dataset) => Promise<Map<string, string[]>>,
) {
  if (input.dataset !== 'miracl') throw new Error('無関係な段落の検査には MIRACL が必要です');
  const rows = [];
  for (const query of input.queries) {
    const { id, irrelevant } = query;
    if (!irrelevant.length) continue;
    const documents = input.documents.filter((doc) => irrelevant.includes(doc.id));
    const rankings = await search({ ...input, documents, queries: [query] });
    const top = rankings.get(id);
    if (
      !top ||
      top.length > 3 ||
      new Set(top).size !== top.length ||
      top.some((doc) => !irrelevant.includes(doc))
    )
      throw new Error(`無関係な段落の検索結果が不正です (${id})`);
    rows.push({ id, irrelevant, top });
  }
  return {
    count: rows.length,
    withResults: rows.filter((row) => row.top.length).length,
    skipped: input.queries.length - rows.length,
    rows,
  };
}
