import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

describe('Turborepo から開発元への通信', () => {
  it('開発する人の環境を、利用統計として送らせない', () => {
    const { TURBO_TELEMETRY_DISABLED, DO_NOT_TRACK, ...env } = process.env;
    const status = execFileSync('node', ['scripts/turbo.mjs', 'telemetry', 'status'], {
      cwd: root,
      encoding: 'utf8',
      env,
    });
    expect(status).toContain('Status: Disabled');
  });

  it('pnpm のコマンドと CI は、統計を止める scripts/turbo.mjs からだけ動かす', () => {
    const commands = [
      ...Object.values<string>(JSON.parse(read('package.json')).scripts),
      ...read('.github/workflows/ci.yml').split('\n'),
    ].filter((command) => /\bturbo(\.mjs)? run\b/.test(command));
    expect(commands.length).toBeGreaterThan(0);
    expect(commands.filter((command) => !command.includes('node scripts/turbo.mjs run'))).toEqual(
      [],
    );
  });

  it('新しい版を問い合わせさせない', () => {
    expect(read('turbo.json')).toMatch(/^\s*"noUpdateNotifier": true\b/m);
  });
});
