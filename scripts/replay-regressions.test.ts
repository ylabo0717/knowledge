import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

const script = join(import.meta.dirname, 'replay-regressions.mjs');

/** 変えたファイルから選んだ例の名前。渡さなければ週次と同じ全部 */
function listed(changed?: string[]) {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [script, '--list', ...(changed ? ['--changed'] : [])],
    { input: changed?.map((file) => `${file}\n`).join(''), encoding: 'utf8' },
  );
  expect(stderr).toBe('');
  expect(status).toBe(0);
  return stdout.split('\n').filter((line) => line !== '');
}

it('製品のファイルか検査を変えた PR で、関わる例だけを調べる', () => {
  const moved = expect.stringMatching(
    /^#464 一覧の再取得で同じノートが移し直されたら、前の確認も復元済みの扱いも引き継がない（/,
  );
  expect(listed(['README.md', 'apps/web/app/trash/trash-list.tsx'])).toEqual([moved]);
  expect(listed(['apps/web/app/trash/trash-list.test.tsx'])).toEqual([moved]);
  // 名前の一部だけが同じファイルや、ほかのパッケージの同じ名前のファイルでは選ばない
  expect(listed(['README.md', 'app/trash/trash-list.tsx'])).toEqual([]);
  expect(listed([])).toEqual([]);
});

it('例や調べ方を変えたら、週次と同じく全部を調べる', () => {
  const all = listed();
  expect(all.length).toBeGreaterThan(0);
  // 名前が重なると、崩れたのがどの例か、出力から分からない
  expect(new Set(all).size).toBe(all.length);
  expect(listed(['scripts/replay-regressions.mjs'])).toEqual(all);
});

it('例が崩れても残りをすべて調べ、崩れた例の一覧を出して失敗する', () => {
  // 製品のファイルが 1 つもないリポジトリに写すと、どの例も崩れる
  const dir = mkdtempSync(join(tmpdir(), 'replay-regressions-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(script, join(dir, 'scripts/replay-regressions.mjs'));
  // Git フックから走らせたとき、GIT_DIR などで元のリポジトリを見ないようにする
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')),
  );
  const run = (command: string, ...args: string[]) =>
    spawnSync(command, args, { cwd: dir, env, encoding: 'utf8' });
  expect(run('git', 'init', '-q').status).toBe(0);
  const author = ['-c', 'user.name=test', '-c', 'user.email=test@example.com'];
  const commit = ['commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'empty'];
  expect(run('git', ...author, ...commit).status).toBe(0);

  const { status, stdout, stderr } = run(process.execPath, 'scripts/replay-regressions.mjs');
  const all = listed();
  expect(stderr.match(/^失敗 .*$/gm)?.toSorted()).toEqual(
    all.map((name) => `失敗 ${name}`).toSorted(),
  );
  const [, summary = ''] = stderr.split(`再現できなかった例: ${all.length} 例\n`);
  expect(summary.trim().split('\n').toSorted()).toEqual(all.toSorted());
  expect(stdout).toContain('不具合を検出: 0 例');
  expect(status).toBe(1);
});
