import { appendFileSync, readFileSync } from 'node:fs';

const [, , pkg, summaryFile, event] = process.argv;
const survey = event === 'schedule' || event === 'workflow_dispatch';
const { provisional, results } = JSON.parse(readFileSync(0, 'utf8'));
// 途中の出力には、まだ判定していない変異が含まれない。空の配列だけで合格にしない。
if (provisional !== false || !Array.isArray(results)) throw new Error('変異検査が完了していません');

// 観測した値が変わらなければ、仕様上区別できない変異もあるので警告にとどめる。
const warnings = new Set([
  'not-observed',
  'not-distinguished',
  'not-infected',
  'branch-never-taken',
  'extra-work',
  'dead-code',
  'outside-annotation',
]);
let killed = 0;
let uncovered = 0;
let warned = 0;
let errors = 0;
for (const result of results) {
  const { outcome, source, line, probeGuard } = result;
  // oracle-gaps の集計と同じく、検査自体を確かめる probeGuard は実装の変異に数えない。
  if (probeGuard) continue;
  if (outcome === 'killed') {
    killed++;
    continue;
  }
  if (outcome === 'uncovered') {
    uncovered++;
    continue;
  }
  const kind = outcome === 'survived' ? result.class : outcome;
  const warning = outcome === 'unreached' || (outcome === 'survived' && warnings.has(kind));
  if (warning) warned++;
  else errors++;

  // ファイル名などに改行や区切りを入れて Actions の別の命令を書き込めないようにする。
  if (
    typeof source !== 'string' ||
    typeof kind !== 'string' ||
    !/^[\w./[\]-]+$/.test(source) ||
    !Number.isSafeInteger(line) ||
    !/^[a-z-]+$/.test(kind)
  ) {
    throw new Error('変異の場所または種類を読み取れません');
  }
  if (!survey)
    console.log(`::${warning ? 'warning' : 'error'} file=${pkg}/${source},line=${line}::${kind}`);
}

const summary = `変異検査（${pkg}） 検出 ${killed} 件、警告 ${warned} 件、要修正 ${errors} 件、対象外 ${uncovered} 件`;
console.log(summary);
if (summaryFile) appendFileSync(summaryFile, `${summary}\n`);
if (errors) {
  if (survey) console.log(`::warning::${summary}`);
  else process.exitCode = 1;
}
