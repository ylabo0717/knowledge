import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

/** CI の準備を裏で走らせる .github/scripts/background.sh。準備の失敗を見落とすと、テストが分かりにくい理由で落ちる */
const script = join(import.meta.dirname, '../.github/scripts/background.sh');
let temp: string;
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'ci-background-'));
});
afterEach(() => rmSync(temp, { recursive: true }));

const background = (...args: string[]) => {
  const { status, stdout } = spawnSync(script, args, {
    env: { ...process.env, RUNNER_TEMP: temp },
    encoding: 'utf8',
  });
  return { status, stdout };
};

it('始めたコマンドの終わりを待ち、出したものをすべて見せる', () => {
  // 読む側が開くまで書き終わらない名前付きパイプで、start がコマンドの終わりを待たずに戻ることを確かめる
  const pipe = join(temp, 'pipe');
  spawnSync('mkfifo', [pipe]);
  expect(background('start', 'one', 'bash', '-c', `cat "${pipe}"; echo err >&2`).status).toBe(0);
  spawnSync('bash', ['-c', `echo out > "${pipe}"`]);
  const { status, stdout } = background('wait', 'one');
  expect(status).toBe(0);
  expect(stdout).toContain('out\nerr\n');
});

it('どれかのコマンドが失敗したら、名前を出して、その終了コードで終わる', () => {
  background('start', 'good', 'true');
  background('start', 'bad', 'bash', '-c', 'echo 理由; exit 3');
  const { status, stdout } = background('wait', 'good', 'bad');
  expect(status).toBe(3);
  expect(stdout).toContain('理由');
  expect(stdout).toContain('「bad」が失敗した');
});

it('始めていないものは待てない', () => {
  expect(background('wait', 'none').status).not.toBe(0);
});
