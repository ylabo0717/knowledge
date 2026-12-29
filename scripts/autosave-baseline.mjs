import { readFileSync } from 'node:fs';

const source = 'lib/autosave.ts';
const { options, provisional, results } = JSON.parse(readFileSync(0, 'utf8'));
if (
  provisional !== false ||
  !options?.sources?.includes(source) ||
  options.seed !== '1' ||
  options.diffBase ||
  options.only ||
  options.sample ||
  options.noMutants ||
  !Array.isArray(results)
) {
  throw new Error('seed 1 で自動保存の全変異を検査してください');
}

// 行番号や通し番号は無関係な行の挿入でも変わる。式と変異の種類を含む key で追跡する。
const current = new Map();
for (const result of results) {
  if (result.source !== source || result.probeGuard) continue;
  const { key, outcome } = result;
  if (!key?.startsWith(`${source}#`) || current.has(key) || !outcome) {
    throw new Error('自動保存の変異を一意に識別できません');
  }
  current.set(key, result);
}
if (!current.size) throw new Error('自動保存の変異がありません');

function keys(path) {
  const list = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(list) || !list.length || new Set(list).size !== list.length) {
    throw new Error('自動保存の検出基準が不正です');
  }
  return list;
}

const [, , path, previous] = process.argv;
if (path === '--record') {
  const detected = [...current.keys()].filter((key) => current.get(key).outcome === 'killed');
  if (!detected.length) throw new Error('検出できた変異がありません');
  console.log(JSON.stringify(detected.sort(), null, 2));
} else {
  const expected = new Set(keys(path));
  // 基準を更新する PR でも、実装に残る変異を基準から外して通せないようにする。
  if (previous) {
    for (const key of keys(previous)) {
      if (current.has(key) && !expected.has(key)) {
        throw new Error(`実装に残る変異を検出基準から削除しています ${JSON.stringify(key)}`);
      }
    }
  }
  let missing = 0;
  let missed = 0;
  for (const key of expected) {
    const result = current.get(key);
    if (result?.outcome === 'killed') continue;
    if (result) missed++;
    else missing++;
    console.error(
      '検出基準との差分 ' +
        JSON.stringify({ key, line: result?.line, outcome: result?.outcome ?? 'missing' }),
    );
  }
  console.log(
    `自動保存の検出基準 ${expected.size} 件、見逃し ${missed} 件、変異の消失 ${missing} 件`,
  );
  if (missing || missed) process.exitCode = 1;
}
