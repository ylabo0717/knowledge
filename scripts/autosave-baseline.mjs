import { readFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
// PR では、検出基準にある変異だけを何台かに分けて調べる。ほかの変異の結果は合否に使わない。
// --select <番号/数> で oracle-gaps に渡す引数を出し、その結果を --shard <番号/数> で照合する。
const mode = ['--select', '--shard'].includes(args[0]) ? args.shift() : undefined;
const shard = mode && args.shift();
const editor = args[0] === '--editor';
if (editor) args.shift();
const [path, previous] = args;
const label = editor ? '編集画面' : '自動保存';
const sources = editor
  ? ['app/notes/note-editor.tsx', 'lib/editor-session.ts']
  : ['lib/autosave.ts'];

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

// 基準から外した変異も調べる。実装に残っていれば、外せないので落とす。
const wanted = shard && inShard([...new Set([...keys(path), ...(previous ? keys(previous) : [])])]);

function inShard(list) {
  const [index, total] = shard.split('/').map(Number);
  if (!(Number.isInteger(total) && Number.isInteger(index) && index >= 1 && index <= total)) {
    throw new Error(`分け方が不正です ${shard}`);
  }
  // oracle-gaps は、見つけた変異ごとに同じテストを変異なしでも走らせ、同じ組のテストなら結果を使い回す。
  // 同じ文の変異は届くテストが同じなので、離さずに並べ、続いたまとまりで分ける。
  const place = (key) => key.replace(/#([^:]*):([^:]*):(.*)$/s, '#$1:$3:$2');
  const sorted = list.sort((a, b) => (place(a) < place(b) ? -1 : 1));
  return sorted.slice(
    Math.floor((sorted.length * (index - 1)) / total),
    Math.floor((sorted.length * index) / total),
  );
}

function sameKeys(only, wanted) {
  if (!wanted) return !only;
  return only?.length === wanted.length && wanted.every((key) => only.includes(key));
}

if (mode === '--select') {
  // process.stdout.write は、パイプに書き終える前に exit すると 64 KB で切れる。
  writeFileSync(1, wanted.map((key) => `--only\0${key}\0`).join(''));
  process.exit();
}

const { options, provisional, results } = JSON.parse(readFileSync(0, 'utf8'));
if (
  provisional !== false ||
  !Array.isArray(options?.sources) ||
  !sources.every((source) => options.sources.includes(source)) ||
  options.seed !== '1' ||
  options.diffBase ||
  !sameKeys(options.only, wanted) ||
  options.gapsOf ||
  options.sample ||
  options.noMutants ||
  !Array.isArray(results)
) {
  throw new Error(`seed 1 で${label}の${wanted ? '担当する' : '全'}変異を検査してください`);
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
for (const source of wanted ? [] : sources) {
  if (![...current.values()].some((row) => row.source === source))
    throw new Error(`${source} の変異がありません`);
}

if (path === '--record') {
  const detected = [...current.keys()].filter((key) => current.get(key).outcome === 'killed');
  validate(detected);
  console.log(JSON.stringify(detected.sort(), null, 2));
} else {
  const expected = new Set(keys(path).filter((key) => !wanted || wanted.includes(key)));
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
