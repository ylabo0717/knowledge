import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, it } from 'vitest';

/** 変えたファイルから選んだ例の名前。渡さなければ週次と同じ全部 */
function listed(changed?: string[]) {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [
      join(import.meta.dirname, 'replay-regressions.mjs'),
      '--list',
      ...(changed ? ['--changed'] : []),
    ],
    { input: changed?.map((file) => `${file}\n`).join(''), encoding: 'utf8' },
  );
  expect(stderr).toBe('');
  expect(status).toBe(0);
  return stdout.split('\n').filter((line) => line !== '');
}

it('製品のファイルか検査を変えた PR で、関わる例だけを調べる', () => {
  const moved =
    '#464 一覧の再取得で同じノートが移し直されたら、前の確認も復元済みの扱いも引き継がない';
  expect(listed(['README.md', 'apps/web/app/trash/trash-list.tsx'])).toEqual([moved]);
  expect(listed(['apps/web/app/trash/trash-list.test.tsx'])).toEqual([moved]);
  // 名前の一部だけが同じファイルや、ほかのパッケージの同じ名前のファイルでは選ばない
  expect(listed(['README.md', 'app/trash/trash-list.tsx'])).toEqual([]);
  expect(listed([])).toEqual([]);
});

it('例や調べ方を変えたら、週次と同じく全部を調べる', () => {
  const all = listed();
  expect(all.length).toBeGreaterThan(0);
  expect(listed(['scripts/replay-regressions.mjs'])).toEqual(all);
});
