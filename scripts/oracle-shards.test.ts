import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { judgeMutant } from '../node_modules/@tanstack/oracles/oracle-gaps/classify.mjs';
import {
  diffShard,
  quickestFirst,
  ranIn,
} from '../node_modules/@tanstack/oracles/oracle-gaps/plan.mjs';

/** 変えた行数から決めた、検査ごとの分け方 */
const shards = (...changed: [lines: number | '-', path: string][]) =>
  run([], changed.map(([lines, path]) => `${lines}\t0\t${path}\n`).join(''));

function run(args: string[], input: string) {
  const { stdout, stderr } = spawnSync(
    process.execPath,
    [join(import.meta.dirname, 'oracle-shards.mjs'), ...args],
    { input, encoding: 'utf8' },
  );
  expect(stderr).toBe('');
  const { include }: { include: { suite: string; shard: string }[] } = JSON.parse(stdout);
  return Object.fromEntries(
    ['core', 'autosave', 'other'].map((name) => [
      name,
      include.filter(({ suite }) => suite === name).map(({ shard }) => shard),
    ]),
  );
}
const ONE = { core: ['1/1'], autosave: ['1/1'], other: ['1/1'] };

it('変更がなくても、どの検査も 1 台で走らせる', () => {
  expect(shards()).toEqual(ONE);
});

it('決めた行数を超えて変えた検査だけを、もれなく重ならない番号で分ける。4 台まで', () => {
  const at = (lines: number) => shards([lines, 'packages/core/src/usecases/notes.ts']);
  expect(at(80)).toEqual(ONE);
  expect(at(81)).toEqual({ ...ONE, core: ['1/2', '2/2'] });
  expect(at(5000)).toEqual({ ...ONE, core: ['1/4', '2/4', '3/4', '4/4'] });
  // 画面の検査は 1 行が重いので、少ない行数から分ける。2 つのファイルの行は合わせて数える
  const screen = (links: number, books: number) =>
    shards(
      [links, 'apps/web/app/notes/[id]/note-links.tsx'],
      [books, 'apps/web/lib/book-saver.ts'],
      [9, 'packages/core/src/usecases/notes.ts'],
    );
  expect(screen(20, 10)).toEqual(ONE);
  expect(screen(20, 11)).toEqual({ ...ONE, other: ['1/2', '2/2'] });
  expect(screen(80, 12)).toEqual({ ...ONE, other: ['1/4', '2/4', '3/4', '4/4'] });
  // git がバイナリと見なして行数が分からなくても、検査を飛ばさない
  expect(shards(['-', 'packages/core/src/usecases/notes.ts'])).toEqual(at(5000));
  expect(shards([200, 'apps/web/lib/autosave.ts'])).toEqual({ ...ONE, autosave: ['1/2', '2/2'] });
});

it('全体を調べるときは、検査が持つファイルの行数に合わせて、もれなく重ならない番号で分ける', () => {
  const all = run(['--all'], '');
  const lines = (path: string) =>
    readFileSync(join(import.meta.dirname, '..', path), 'utf8').split('\n').length;
  // 自動保存が持つのは 1 ファイルだけなので、行数から台数を確かめられる
  expect(all.autosave).toHaveLength(Math.ceil(lines('apps/web/lib/autosave.ts') / 300));
  for (const shards of Object.values(all))
    expect(shards).toEqual(shards.map((_, i) => `${i + 1}/${shards.length}`));
  // PR の上限（4 台）では、core も画面も 60 分に収まらない
  expect(all.core?.length).toBeGreaterThan(4);
  expect(all.other?.length).toBeGreaterThan(4);
});

it('誤りを入れないファイル（どの検査も owns に書いていないもの）の行は数えない', () => {
  expect(
    shards(
      [900, 'packages/core/src/usecases/notes.test.ts'],
      [900, 'packages/core/src/index.ts'],
      [900, 'apps/web/messages/ja.json'],
      ['-', 'apps/web/app/icon.png'],
    ),
  ).toEqual(ONE);
});

it('分けた変異を合わせると、どの件数でも、もれも重なりもなく元の並びに戻る', () => {
  for (const total of [1, 2, 3, 4]) {
    for (let count = 0; count <= 9; count++) {
      const mutants = Array.from({ length: count }, (_, i) => i);
      const parts = Array.from({ length: total }, (_, i) =>
        diffShard(mutants, `${i + 1}/${total}`),
      );
      expect(parts.flat(), `${count} 件を ${total} 台`).toEqual(mutants);
    }
  }
});

it('分け方の指定が読めなければ、黙って飛ばさずに断る', () => {
  for (const shard of ['', '1', '0/4', '5/4', '1.5/4', 'a/4', '1/b'])
    expect(diffShard([1, 2], shard), shard).toBeUndefined();
});

it('走らせるテストが早く終わる検査のファイルから走らせる', () => {
  const tests = new Map([
    ['画面全体', [{ key: '長い', ms: 900 }]],
    // 読み込んだだけで届くと、ファイル全体を走らせる
    ['全体を走らせる', [{ key: '全部', ms: 2000 }]],
    [
      '一部だけ走らせる',
      [
        { key: '走らせる', ms: 200 },
        { key: '走らせない', ms: 5000 },
      ],
    ],
    // 100 ミリ秒に満たない差は、測るたびに変わるので、順番を変えない
    ['速い', [{ key: '速い', ms: 30 }]],
    ['少し速い', [{ key: '少し速い', ms: 20 }]],
  ]);
  const selections = new Map([
    ['画面全体', [['長い']]],
    ['全体を走らせる', [null]],
    ['一部だけ走らせる', [['走らせる']]],
    ['速い', [['速い']]],
    ['少し速い', [['少し速い']]],
  ]);
  expect(quickestFirst(selections, tests)).toEqual([
    '速い',
    '少し速い',
    '一部だけ走らせる',
    '画面全体',
    '全体を走らせる',
  ]);
});

it('誤りを見つけたあとは、見つけるまでに走ったテストだけを、誤りなしで確かめ直す', () => {
  const unit = (...states: [string, string][]) => ({
    rows: states.map(([key, state]) => [key, { state }]),
  });
  const selection = ['a', 'b', 'c'];
  expect(ranIn(selection, unit(['a', 'pass'], ['b', 'fail'], ['c', 'skip']))).toEqual(['a', 'b']);
  expect(ranIn(selection, unit(['a', 'pass'], ['b', 'pass'], ['c', 'fail']))).toEqual(selection);
  // テストの外（読み込み）で見つけたときは、どれが関わったか分からないので減らさない
  expect(ranIn(selection, unit(['a', 'skip'], ['b', 'skip'], ['c', 'skip']))).toEqual(selection);
  expect(ranIn(selection, {})).toEqual(selection);
});

it('分けて走らせた検査の、飛ばした回の記録で、走った回の観測を「変わった」ことにしない', () => {
  const row = (key: string, observed?: string) => [
    key,
    observed ? { key, observed, state: 'pass' } : { key, state: 'skip' },
  ];
  const keys = ['a.test.ts > 速い', 'a.test.ts > 遅い'] as const;
  const ran = { file: 'a.test.ts', seconds: 1, tests: [], setupErrors: [], unhandled: [] };
  const judge = (slow: string) =>
    judgeMutant(
      { number: 1, operator: 'field-drop' },
      {
        owners: new Set(['a.test.ts']),
        listed: new Set(['約束']),
        targets: { oracleKeys: keys, oracleTargets: ['a.test.ts'] },
        units: [
          { ...ran, rows: [row(keys[0], '同じ'), row(keys[1])] },
          { ...ran, rows: [row(keys[0]), row(keys[1], slow)] },
        ],
        baseline: {
          leftOut: new Set(),
          nondeterministic: new Set(),
          work: new Map(),
          firstRows: new Map([row(keys[0], '同じ'), row(keys[1], '同じ')] as never),
        },
      },
    );
  expect(judge('同じ')).toMatchObject({ outcome: 'survived', changedTests: [] });
  expect(judge('違う')).toMatchObject({ class: 'not-judged', changedTests: [keys[1]] });
});
