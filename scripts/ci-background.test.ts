import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  const { status, stdout, error } = spawnSync(script, args, {
    env: { ...process.env, RUNNER_TEMP: temp },
    encoding: 'utf8',
    timeout: 10_000,
  });
  if (error) throw error;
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

it('終了した準備のプロセスが回収されていなくても、終了コードを返す', () => {
  const dir = join(temp, 'background');
  mkdirSync(dir);
  // wait を同期的に呼ぶ間は Node.js が子を回収しないので、終了後も PID が残る
  const child = spawn('true', [], { stdio: 'ignore' });
  writeFileSync(join(dir, 'one.pid'), String(child.pid));
  writeFileSync(join(dir, 'one.log'), '');
  writeFileSync(join(dir, 'one.status'), '0\n');
  expect(background('wait', 'one').status).toBe(0);
});

it('始めていないものは待てない', () => {
  expect(background('wait', 'none').status).not.toBe(0);
});

it('CI のどのジョブも、裏で始めた準備を待つ', () => {
  const ci = readFileSync(join(import.meta.dirname, '../.github/workflows/ci.yml'), 'utf8');
  const jobs = ci.split(/^ {2}(?=[\w-]+:$)/m);
  // 待たずに終わると、準備の失敗を見落とし、作りかけのものをキャッシュに保存する
  for (const name of ['middleware', 'browser']) {
    const started = jobs.filter((job) => job.includes(`uses: ./.github/actions/${name} `));
    expect(started).not.toEqual([]);
    for (const job of started)
      expect(job).toMatch(new RegExp(`background\\.sh wait .*\\b${name}\\b`));
  }
});
