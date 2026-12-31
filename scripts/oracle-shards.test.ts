import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { diffShard } from '../node_modules/@tanstack/oracles/oracle-gaps/plan.mjs';

/** 変えた行数から決めた、検査ごとの分け方 */
function shards(...changed: [lines: number | '-', path: string][]) {
  const { stdout, stderr } = spawnSync(
    process.execPath,
    [join(import.meta.dirname, 'oracle-shards.mjs')],
    {
      input: changed.map(([lines, path]) => `${lines}\t0\t${path}\n`).join(''),
      encoding: 'utf8',
    },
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
  expect(at(150)).toEqual(ONE);
  expect(at(151)).toEqual({ ...ONE, core: ['1/2', '2/2'] });
  expect(at(5000)).toEqual({ ...ONE, core: ['1/4', '2/4', '3/4', '4/4'] });
  expect(
    shards(
      [100, 'apps/web/app/notes/[id]/note-links.tsx'],
      [100, 'apps/web/lib/book-saver.ts'],
      [9, 'packages/core/src/usecases/notes.ts'],
    ),
  ).toEqual({ ...ONE, other: ['1/2', '2/2'] });
  // git がバイナリと見なして行数が分からなくても、検査を飛ばさない
  expect(shards(['-', 'packages/core/src/usecases/notes.ts'])).toEqual(at(5000));
  expect(shards([200, 'apps/web/lib/autosave.ts'])).toEqual({ ...ONE, autosave: ['1/2', '2/2'] });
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
