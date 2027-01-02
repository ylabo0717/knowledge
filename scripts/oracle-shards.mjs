import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// 変えた行が多いと、変異検査が 1 台では 5 分に収まらない。変えた行数から、何台に分けるかを決める。
// 標準入力に git diff --numstat の結果を渡すと、oracle.yml の gaps の行列（JSON）を出す。空なら、どの検査も 1 台で走らせる。
// 全体を調べるとき（週次と手動）は、すべての行を変えたものとして渡し、--all を付ける。対象が増えれば、台数も増える

// PR で 1 つの検査を分ける台数の上限。同時に走れるジョブは 20 までなので、分けすぎると空きを待って遅くなる
const JOBS_MAX = 4;

// 全体を調べるとき、1 台に任せる行数。1 台で調べていたときは、60 分でも全体の 3 割に届かなかった（#653）。300 行ずつに
// 分けると、平均は core が約 5 分、画面（other）が約 7 分だが、編集画面の重い検査が集まった台は 26 分かかった（2027-01-02）。
// 重さが偏っても 60 分の上限に届かないよう、平均をずっと短くしておく
const WHOLE_LINES = 300;

// lines は、1 台に任せる行数。準備と、担当する検査を誤りなしで走らせる確認に、長いと 2〜3 分かかるので、残りが 2 分ほどで終わるようにする。
// core は 1 行あたり約 1 秒だが、変えた所で重さが偏る（308 行を 2 台に分けたら、約 1 分半と約 4 分半かかった）。
// 画面（other）は画面ごと動かす検査があって 1 行が重く、92 行の変更で、準備を除いて約 480 秒（1 行あたり約 5 秒）かかった。
// autosave は 1 行の重さを測っていない
const suites = [
  { package: 'packages/core', config: 'vitest.config.ts', suite: 'core', lines: 80 },
  { package: 'apps/web', config: 'vitest.oracle.config.ts', suite: 'autosave', lines: 150 },
  { package: 'apps/web', config: 'vitest.oracle.config.ts', suite: 'other', lines: 30 },
];

// 誤りを入れるのは、検査（*.oracle.test.*）が owns に書いたファイルだけ。どの検査が持つかで、数える先を決める。
// 数え違えても台数が変わるだけで、調べる誤りは変わらないので、owns を解釈せずに、書いてあるパスを探す（依存を入れる前に走る）
const owners = new Map();
const found = execFileSync(
  'git',
  ['grep', '-oE', `['"][^'"#]+\\.tsx?(#[^'"]*)?['"]`, '--', ':(glob)**/*.oracle.test.*'],
  {
    cwd: join(import.meta.dirname, '..'),
    encoding: 'utf8',
  },
);
for (const row of found.split('\n')) {
  const [, dir, test, path] = /^(packages\/core|apps\/web)\/([^:]+):['"]([^'"#]+)/.exec(row) ?? [];
  if (!dir) continue;
  const web = test.startsWith('lib/autosave') ? 'autosave' : 'other';
  owners.set(`${dir}/${path}`, dir === 'apps/web' ? web : 'core');
}

const changed = {};
for (const row of readFileSync(0, 'utf8').split('\n')) {
  const [added, , path] = row.split('\t');
  const suite = owners.get(path);
  // git がバイナリと見なすと、行数が「-」になる。何行か分からないので、多いほうに数える
  if (suite) changed[suite] = (changed[suite] ?? 0) + (added === '-' ? Infinity : Number(added));
}

const whole = process.argv.includes('--all');
const include = suites.flatMap(({ lines, ...suite }) => {
  const wanted = Math.max(
    1,
    Math.ceil((changed[suite.suite] ?? 0) / (whole ? WHOLE_LINES : lines)),
  );
  const total = whole ? wanted : Math.min(JOBS_MAX, wanted);
  return Array.from({ length: total }, (_, i) => ({ ...suite, shard: `${i + 1}/${total}` }));
});
console.log(JSON.stringify({ include }));
