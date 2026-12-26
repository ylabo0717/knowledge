import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';

/** 別のプロセスで動かすコードに書く、モジュールの場所 */
const moduleAt = (path: string) => JSON.stringify(new URL(path, import.meta.url).href);

it.each([
  ['起動の途中の失敗', 'throw error'],
  ['待たれていない Promise の失敗', 'void Promise.reject(error)'],
])('logUncaught は、%sの値を落として 1 件 1 行の JSON で書き、失敗の状態で止まる', (_, fail) => {
  const script = `
    import { getLogger, setupLogger } from ${moduleAt('./index.ts')};
    import { logUncaught } from ${moduleAt('./uncaught.ts')};
    setupLogger();
    logUncaught(getLogger(['api']));
    const error = Object.assign(new TypeError('Invalid URL'), { input: 'user:himitsu@host' });
    ${fail};
  `;
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ['--input-type=module', '--eval', script],
    { encoding: 'utf8', env: { ...process.env, NODE_ENV: 'production' } },
  );
  const lines = `${stdout}${stderr}`.trim().split('\n');
  expect(lines).toHaveLength(1);
  expect(JSON.parse(lines[0] ?? '')).toMatchObject({
    level: 'FATAL',
    logger: 'api',
    properties: { error: { name: 'TypeError', message: 'Invalid URL' } },
  });
  expect(lines[0]).not.toContain('himitsu');
  expect(status).toBe(1);
});
