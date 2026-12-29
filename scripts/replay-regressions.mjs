/**
 * node scripts/replay-regressions.mjs （pnpm install 済みで、下記の修正とその親を含む履歴が必要）
 * HEAD の検査を一時ディレクトリで実行し、製品の修正だけを取り消すと同じ検査が想定した理由で落ちるか確かめる。
 */
import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const cases = [
  {
    pr: 209,
    fix: '5cfcd3a1dd69b47499b9ddce4c8d69ebee6ce1c2',
    files: ['lib/link-previews.ts'],
    test: 'lib/body-cards.test.ts',
    title: '読み直した時点で開けないリンクを箇所ごとに示し、戻ったら印を外す',
    failure: /^AssertionError: expected .* not to contain '\/notes\/'/,
  },
  {
    pr: 243,
    fix: 'fe22226672b8333813279549e5fcf115c508884e',
    files: ['app/notes/[id]/edit/left-draft.tsx'],
    test: 'app/notes/[id]/edit/left-draft.test.tsx',
    title: 'ほかの人に替わったら、残した原稿の題とコピー操作も隠す',
    failure: /^AssertionError: expected .* not to contain '手順書'/,
  },
  {
    pr: 280,
    fix: 'b866b3276d8682877e808ca2dfb2c9b9bf8f530f',
    files: ['app/notes/note-editor.tsx', 'lib/editor-session.ts'],
    test: 'app/notes/new-note-return.oracle.test.tsx',
    title: '「書く」を押す→書く、離れて「戻る」（応答は離れている間、元の画面は捨てられる）',
    failure:
      /^OracleViolation: new-note-return violated at checkpoint "見に来た画面" \(law: 戻った原稿\)/,
  },
];

const root = resolve(import.meta.dirname, '..');
const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 64 * 1024 * 1024 });
const head = git('rev-parse', 'HEAD').toString().trim();
const archive = git('archive', head, 'apps/web', 'vitest.shared.ts', 'tsconfig.base.json');

function run(dir, { test, title, failure }, reverted) {
  const report = join(dir, reverted ? 'before.json' : 'after.json');
  const result = spawnSync(
    join(root, 'node_modules/.bin/vitest'),
    [
      'run',
      test,
      '-t',
      `(?:^| )${RegExp.escape(title)}$`,
      '--reporter=json',
      `--outputFile=${report}`,
    ],
    { cwd: join(dir, 'apps/web'), encoding: 'utf8' },
  );
  if (result.error) throw result.error;
  if (result.signal) throw new Error(`Vitest が ${result.signal} で停止しました`);
  const data = JSON.parse(readFileSync(report, 'utf8'));
  const tests = data.testResults
    .flatMap((suite) => suite.assertionResults)
    .filter((item) => item.status !== 'pending' && item.status !== 'skipped');
  assert.deepEqual(
    tests.map((item) => item.title),
    [title],
  );
  assert.equal(tests[0].status, reverted ? 'failed' : 'passed', tests[0].failureMessages[0]);
  assert.equal(result.status, reverted ? 1 : 0, result.stderr + result.stdout);
  if (reverted) assert.match(tests[0].failureMessages[0], failure);
}

console.log(`検査するコミット ${head}`);
for (const entry of cases) {
  const { fix, files, pr, title } = entry;
  const parent = git('rev-parse', `${fix}^`).toString().trim();
  console.log(`#${pr} ${title}\n${parent} → ${fix}`);
  const patch = git(
    '--literal-pathspecs',
    'diff',
    '--no-ext-diff',
    '--no-color',
    '--default-prefix',
    fix,
    parent,
    '--',
    ...files.map((file) => `apps/web/${file}`),
  );
  const dir = mkdtempSync(join(tmpdir(), 'knowledge-replay-'));
  try {
    execFileSync('tar', ['-xf', '-'], { cwd: dir, input: archive });
    for (const path of ['node_modules', 'apps/web/node_modules']) {
      symlinkSync(join(root, path), join(dir, path), 'dir');
    }
    run(dir, entry, false);
    execFileSync('git', ['apply', '--no-index'], { cwd: dir, input: patch });
    run(dir, entry, true);
    console.log('現行で成功、修正を取り消すと不具合を検出');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
