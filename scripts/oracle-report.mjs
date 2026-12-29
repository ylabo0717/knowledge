import { appendFileSync, readFileSync } from 'node:fs';

const [, , pkg, summaryFile, event] = process.argv;
const survey = event === 'schedule' || event === 'workflow_dispatch';
const { provisional, results } = JSON.parse(readFileSync(0, 'utf8'));
if (provisional !== false || !Array.isArray(results)) throw new Error('変異検査が完了していません');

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

  if (
    typeof source !== 'string' ||
    typeof kind !== 'string' ||
    !/^[\w./-]+$/.test(source) ||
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
