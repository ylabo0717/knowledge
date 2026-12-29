import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const editor = args[0] === '--editor';
if (editor) args.shift();
const [path, previous] = args;
const label = editor ? '編集画面' : '自動保存';
const sources = editor
  ? ['app/notes/note-editor.tsx', 'lib/editor-session.ts']
  : ['lib/autosave.ts'];
const { options, provisional, results } = JSON.parse(readFileSync(0, 'utf8'));
if (
  provisional !== false ||
  !Array.isArray(options?.sources) ||
  !sources.every((source) => options.sources.includes(source)) ||
  options.seed !== '1' ||
  options.diffBase ||
  options.only ||
  options.gapsOf ||
  options.sample ||
  options.noMutants ||
  !Array.isArray(results)
) {
  throw new Error(`seed 1 で${label}の全変異を検査してください`);
}

// 行番号や通し番号は無関係な行の挿入でも変わる。式と変異の種類を含む key で追跡する。
const current = new Map();
for (const result of results) {
  const { source } = result;
  if (!sources.includes(source) || result.probeGuard) continue;
  const { key, outcome } = result;
  if (!key?.startsWith(`${source}#`) || current.has(key) || !outcome) {
    throw new Error(`${label}の変異を一意に識別できません`);
  }
  current.set(key, result);
}
for (const source of sources) {
  if (![...current.values()].some((row) => row.source === source))
    throw new Error(`${source} の変異がありません`);
}

function validate(list) {
  if (!Array.isArray(list) || !list.length || new Set(list).size !== list.length) {
    throw new Error(`${label}の検出基準が不正です`);
  }
  for (const source of sources) {
    if (!list.some((key) => key.startsWith(`${source}#`))) {
      throw new Error(`${source} の検出基準がありません`);
    }
  }
  return list;
}

function keys(path) {
  return validate(JSON.parse(readFileSync(path, 'utf8')));
}

if (path === '--record') {
  const detected = [...current.keys()].filter((key) => current.get(key).outcome === 'killed');
  validate(detected);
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
    `${label}の検出基準 ${expected.size} 件、見逃し ${missed} 件、変異の消失 ${missing} 件`,
  );
  let timeouts = 0;
  let uncoveredTimeouts = 0;
  for (const result of current.values()) {
    if (result.outcome === 'timeout') timeouts++;
    if (result.outcome === 'uncovered' && result.detectedOutcome === 'timeout') uncoveredTimeouts++;
  }
  console.log(`時間切れ ${timeouts} 件、対象外の時間切れ ${uncoveredTimeouts} 件`);
  if (missing || missed) process.exitCode = 1;
}
