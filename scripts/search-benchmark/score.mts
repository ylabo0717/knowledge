import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import type { Row, Run } from './types.mts';

function nonblank(id: unknown) {
  return typeof id === 'string' && id.trim().length > 0;
}

function uniqueIds(ids: string[]) {
  return Array.isArray(ids) && ids.every(nonblank) && new Set(ids).size === ids.length;
}

function validateRows(rows: Row[]) {
  if (!Array.isArray(rows) || !rows.length || !uniqueIds(rows.map((r) => r.id))) {
    throw new Error('質問がないか、質問IDに欠落・重複があります');
  }
  for (const { id, relevant, irrelevant, equivalent, top } of rows) {
    const accepted = equivalent === undefined ? relevant : equivalent;
    if (
      !uniqueIds(relevant) ||
      !relevant.length ||
      !uniqueIds(irrelevant) ||
      !uniqueIds(accepted) ||
      relevant.some((doc) => !accepted.includes(doc)) ||
      irrelevant.some((doc) => accepted.includes(doc)) ||
      !uniqueIds(top) ||
      top.length > 3
    ) {
      throw new Error(`質問 ${id} の判定または順位が不正です`);
    }
  }
}

function metrics(rows: Row[], miracl: boolean, sameText = false) {
  let first = 0;
  let hits = 0;
  let reciprocal = 0;
  let recall = 0;
  let empty = 0;
  let irrelevantFirst = 0;
  let unjudgedFirst = 0;
  for (const row of rows) {
    const { top, irrelevant } = row;
    const relevant = sameText ? (row.equivalent ?? row.relevant) : row.relevant;
    const index = top.findIndex((doc) => relevant.includes(doc));
    if (top[0] === undefined) empty++;
    else if (index === 0) first++;
    else if (irrelevant.includes(top[0])) irrelevantFirst++;
    else unjudgedFirst++;
    if (index >= 0) {
      hits++;
      reciprocal += 1 / (index + 1);
      recall += top.filter((doc) => relevant.includes(doc)).length / relevant.length;
    }
  }
  const count = rows.length;
  return {
    count,
    top1: first / count,
    hit3: hits / count,
    mrr3: reciprocal / count,
    recall3: recall / count,
    empty,
    ...(miracl ? { irrelevantFirst, unjudgedFirst } : {}),
  };
}

function summarize(run: Run) {
  const {
    version,
    dataset,
    scope,
    inputHash,
    commit,
    backend,
    method,
    settings,
    rows,
    originalRows,
  } = run;
  if (
    version !== 1 ||
    !['faq', 'miracl'].includes(dataset) ||
    !['small', 'large'].includes(scope) ||
    typeof inputHash !== 'string' ||
    !/^[0-9a-f]{64}$/.test(inputHash) ||
    ![commit, backend, method].every(nonblank) ||
    !settings ||
    typeof settings !== 'object' ||
    Array.isArray(settings) ||
    !Object.values(settings).every((value) => typeof value === 'string' || Number.isFinite(value))
  ) {
    throw new Error('実行条件が不正です');
  }
  validateRows(rows);
  if (originalRows !== undefined) validateRows(originalRows);
  return {
    version,
    dataset,
    scope,
    inputHash,
    commit,
    backend,
    method,
    settings,
    metrics: metrics(rows, dataset === 'miracl'),
    sameText: dataset === 'faq' ? metrics(rows, false, true) : undefined,
    original: originalRows && metrics(originalRows, false),
  };
}

function compareRows(rows: Row[], other: Row[]) {
  const byId = new Map(other.map((row) => [row.id, row]));
  if (rows.length !== byId.size) throw new Error('質問数が異なります');
  const improved: string[] = [];
  const regressed: string[] = [];
  const changes = [];
  for (const { id, relevant, irrelevant, equivalent, top } of rows) {
    const next = byId.get(id);
    if (
      !next ||
      !isDeepStrictEqual(new Set(relevant), new Set(next.relevant)) ||
      !isDeepStrictEqual(new Set(irrelevant), new Set(next.irrelevant)) ||
      !isDeepStrictEqual(new Set(equivalent ?? relevant), new Set(next.equivalent ?? next.relevant))
    ) {
      throw new Error(`質問 ${id} がないか、判定が異なります`);
    }
    if (isDeepStrictEqual(top, next.top)) continue;
    changes.push({ id, relevant, irrelevant, before: top, after: next.top });
    const hit = (doc: string) => relevant.includes(doc);
    const wasHit = top.some(hit);
    const nowHit = next.top.some(hit);
    if (!wasHit && nowHit) improved.push(id);
    if (wasHit && !nowHit) regressed.push(id);
  }
  return { improved, regressed, changes };
}

export function report(before: Run, after?: Run) {
  const baseline = summarize(before);
  if (after === undefined) return { before: baseline };
  const candidate = summarize(after);
  if (
    before.dataset !== after.dataset ||
    before.scope !== after.scope ||
    before.inputHash !== after.inputHash
  ) {
    throw new Error('セット、検索範囲、または入力のハッシュが異なります');
  }
  compareRows(before.originalRows ?? [], after.originalRows ?? []);
  return { before: baseline, after: candidate, ...compareRows(before.rows, after.rows) };
}

if (import.meta.main) {
  const [before, after, extra] = process.argv.slice(2);
  if (!before || extra !== undefined) throw new Error('node score.mts BEFORE [AFTER]');
  const read = (path: string): Run => JSON.parse(readFileSync(path, 'utf8'));
  console.log(
    JSON.stringify(report(read(before), after === undefined ? undefined : read(after)), null, 2),
  );
}
