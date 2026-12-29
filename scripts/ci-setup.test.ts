import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { parse } from 'yaml';

const action = readFileSync(
  new URL('../.github/actions/setup/action.yml', import.meta.url),
  'utf8',
);
const steps: { run?: string }[] = parse(action).runs.steps;
const pin = `ARG PNPM_SHA256=${createHash('sha256').update('配布物').digest('hex')}`;

function setup({ hash = pin, content = '配布物', packStatus = 0, version = '1.2.3' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ci-setup-'));
  try {
    mkdirSync(join(dir, 'deploy'));
    writeFileSync(join(dir, 'deploy/Dockerfile'), `ARG PNPM_VERSION=${version}\n${hash}\n`);
    writeFileSync(join(dir, 'package.json'), '{"packageManager":"pnpm@1.2.3"}');
    const commands = `
      npm() {
        if [[ "$1" == pack ]]; then
          local package="\${!#}"
          while [[ "$1" != --pack-destination ]]; do shift; done
          local file="$2/\${package/@/-}.tgz"
          printf '%s' "$CONTENT" > "$file"
          echo "$file" > fetched
          return "$PACK_STATUS"
        fi
        echo "\${!#}" >> installed
      }
      pnpm() { echo "$*" >> installed; }
      ${steps.map((step) => step.run).join('\n')}
    `;
    writeFileSync(join(dir, 'installed'), '');
    writeFileSync(join(dir, 'fetched'), '');
    const { status, error } = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', commands], {
      cwd: dir,
      env: { PATH: process.env.PATH, CONTENT: content, PACK_STATUS: String(packStatus) },
    });
    if (error) throw error;
    const fetched = readFileSync(join(dir, 'fetched'), 'utf8').trim();
    const installed = readFileSync(join(dir, 'installed'), 'utf8');
    return { status, fetched, installed };
  } finally {
    rmSync(dir, { recursive: true });
  }
}

it('CI は Docker と同じ SHA-256 に合うファイルをそのまま入れてから、依存を入れる', () => {
  const { status, fetched, installed } = setup();
  expect(status).toBe(0);
  expect(fetched).toMatch(/\/pnpm-1\.2\.3\.tgz$/);
  expect(installed).toBe(`${fetched}\ninstall --frozen-lockfile\n`);
});

it.each([
  { reason: '配布物が違う', content: '違う配布物' },
  { reason: 'ハッシュがない', hash: '' },
  { reason: 'ハッシュが空', hash: 'ARG PNPM_SHA256=' },
  { reason: 'ハッシュが重複する', hash: `${pin}\n${pin}` },
  { reason: '末尾で空のハッシュに上書きした', hash: `${pin}\nARG PNPM_SHA256=` },
  { reason: '取得に失敗した', packStatus: 1 },
  { reason: 'Docker と版が違う', version: '1.2.4' },
])('何も入れずに止まる（$reason）', (scenario) => {
  const { status, installed } = setup(scenario);
  expect(status).not.toBe(0);
  expect(installed).toBe('');
});
