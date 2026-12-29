import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, it } from 'vitest';

function report(results: unknown[], provisional = false, event = 'pull_request') {
  const run = spawnSync(
    process.execPath,
    [join(import.meta.dirname, 'oracle-report.mjs'), 'apps/web', '', event],
    {
      input: JSON.stringify({ provisional, results }),
      encoding: 'utf8',
      env: {},
    },
  );
  return { status: run.status, output: run.stdout };
}

const location = { source: 'lib/autosave.ts', line: 42 };

it('変異がないときと、検出済み・対象外・観測が変わらない変異だけのときは通す', () => {
  expect(report([]).status).toBe(0);
  const { status, output } = report([
    { outcome: 'killed' },
    { outcome: 'uncovered' },
    { ...location, outcome: 'survived', class: 'not-observed' },
    { ...location, outcome: 'unreached' },
  ]);
  expect(status).toBe(0);
  expect(output).toContain('検出 1 件、警告 2 件、要修正 0 件、対象外 1 件');
  expect(output).toContain('::warning file=apps/web/lib/autosave.ts,line=42::not-observed');
});

it.each(['not-judged', 'crashed', 'timeout', 'unknown'])('%s は変更行に示して落とす', (kind) => {
  const outcome = kind === 'not-judged' ? { outcome: 'survived', class: kind } : { outcome: kind };
  const { status, output } = report([{ ...location, ...outcome }]);
  expect(status).toBe(1);
  expect(output).toContain(`::error file=apps/web/lib/autosave.ts,line=42::${kind}`);
});

it('途中の集計は通さず、ファイル名から別の命令を出せない', () => {
  expect(report([], true).status).toBe(1);
  const { status, output } = report([{ outcome: 'crashed', line: 2, source: 'a\n::notice::bad' }]);
  expect(status).toBe(1);
  expect(output).not.toContain('::notice');
});

it.each(['schedule', 'workflow_dispatch'])(
  '%s では全体の見逃しを報告し、未完了なら落とす',
  (event) => {
    const { status, output } = report(
      [{ ...location, outcome: 'survived', class: 'not-judged' }],
      false,
      event,
    );
    expect(status).toBe(0);
    expect(output).toContain('::warning::変異検査');
    expect(output).toContain('要修正 1 件');
    expect(report([], true, event).status).toBe(1);
  },
);
