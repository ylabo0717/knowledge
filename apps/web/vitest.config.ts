import { globSync, readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';
import { reuseModules, timeouts } from '../../vitest.shared.ts';

const all = '**/*.test.{ts,tsx}';
const outside = ['**/node_modules/**', '.next/**'];

/**
 * モジュールを差し替える（vi.mock など）か、DOM を使うテスト。読み込んだモジュールをほかのファイルと使い回すと、
 * 差し替えや DOM が漏れて、走る順番によって落ちるので、1 ファイルごとに読み込み直す
 */
const isolated = globSync(all, { cwd: import.meta.dirname, exclude: outside })
  .filter((file) =>
    /\bvi\.(mock|doMock|resetModules)\(|@vitest-environment/.test(
      readFileSync(`${import.meta.dirname}/${file}`, 'utf8'),
    ),
  )
  // app/notes/[id]/ のような記号を、パターンではなく文字として扱わせる
  .map((file) => file.replaceAll(/[[\]()]/g, '\\$&'));

export default defineConfig({
  // tsconfig.json の jsx は Next.js が変換するための preserve なので、部品のテストではここで変換する
  oxc: { jsx: { runtime: 'automatic' } },
  test: {
    // 既定では CPU を 1 つ空けるので、2 コアの CI ではテストのファイルを 1 つずつしか走らせない
    maxWorkers: '100%',
    ...timeouts,
    setupFiles: ['./vitest.setup.ts'],
    projects: [
      { extends: true, test: { name: 'isolated', include: isolated } },
      {
        extends: true,
        test: {
          name: 'shared',
          include: [all],
          exclude: [...outside, ...isolated],
          ...reuseModules,
        },
      },
    ],
  },
});
