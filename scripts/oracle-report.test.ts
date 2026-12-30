import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

it('ページの引数を表す [id] のフォルダーのファイルも、場所を示す', () => {
  const source = 'app/notes/[id]/visibility-control.tsx';
  const { status, output } = report([{ source, line: 307, outcome: 'unreached' }]);
  expect(status).toBe(0);
  expect(output).toContain(`::warning file=apps/web/${source},line=307::unreached`);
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

function baseline(
  keys: string[] | '--record',
  results: object[],
  options = {},
  previous?: string[],
  editor = false,
) {
  const dir = mkdtempSync(join(tmpdir(), 'autosave-'));
  try {
    const args = [join(import.meta.dirname, 'autosave-baseline.mjs')];
    if (editor) args.push('--editor');
    if (keys === '--record') args.push(keys);
    else
      for (const list of previous ? [keys, previous] : [keys]) {
        const path = join(dir, String(args.length));
        writeFileSync(path, JSON.stringify(list));
        args.push(path);
      }
    return spawnSync(process.execPath, args, {
      input: JSON.stringify({
        provisional: false,
        options: { sources: [location.source], seed: '1', ...options },
        results: results.map((r) => ({ ...location, ...r })),
      }),
      encoding: 'utf8',
      env: {},
    });
  } finally {
    rmSync(dir, { recursive: true });
  }
}

const first = { key: 'lib/autosave.ts#first', outcome: 'killed' };
const second = { key: 'lib/autosave.ts#second', outcome: 'killed' };

it('基準外の時間切れを対象内と対象外に分けて表示する', () => {
  const run = baseline(
    [first.key],
    [
      first,
      { ...second, outcome: 'timeout' },
      { key: 'lib/autosave.ts#third', outcome: 'uncovered', detectedOutcome: 'timeout' },
      { key: 'lib/autosave.ts#fourth', outcome: 'timeout', probeGuard: true },
    ],
  );
  expect(run.status).toBe(0);
  expect(run.stdout).toContain('時間切れ 1 件、対象外の時間切れ 1 件');
});

it('行が移動しても同じ変異を検出できれば通す', () => {
  expect(baseline([first.key], [{ ...first, line: 73 }, second]).status).toBe(0);
});

it.each(['uncovered', 'survived', 'unreached'])(
  '検出数が同じでも以前の変異が %s なら落とす',
  (outcome) => {
    const run = baseline([first.key], [{ ...first, outcome }, second]);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(first.key);
  },
);

it('変異が消えたら基準の更新を求め、実装に残る変異は基準から外せない', () => {
  expect(baseline([first.key], [second]).status).toBe(1);
  expect(baseline([second.key], [second], {}, [first.key]).status).toBe(0);
  expect(baseline([second.key], [first, second], {}, [first.key]).status).toBe(1);
});

it('部分検査、重複、検査用の変異だけの結果は受け付けない', () => {
  expect(baseline([first.key], [first], { diffBase: 'HEAD^1' }).status).toBe(1);
  expect(baseline([first.key], [first, first]).status).toBe(1);
  expect(baseline([first.key], [{ ...first, probeGuard: true }]).status).toBe(1);
});

it('編集画面の両方のファイルで検出した変異を照合し、一方の欠落や差し替えを通さない', () => {
  const sources = ['app/notes/note-editor.tsx', 'lib/editor-session.ts'];
  const rows = sources.map((source) => ({ source, key: `${source}#edit`, outcome: 'killed' }));
  const keys = rows.map((row) => row.key);
  const run = (results: object[], options = {}) =>
    baseline(keys, results, { sources, ...options }, undefined, true);
  expect(run(rows).status).toBe(0);
  const record = (results: object[]) => baseline('--record', results, { sources }, undefined, true);
  expect(JSON.parse(record(rows).stdout)).toEqual(keys);
  expect(
    record(rows.map((row, i) => (i === 0 ? { ...row, outcome: 'timeout' } : row))).status,
  ).toBe(1);
  expect(baseline(keys.slice(1), rows, { sources }, undefined, true).status).toBe(1);
  expect(run(rows.slice(1)).status).toBe(1);
  expect(run(rows, { sources: sources.slice(1) }).status).toBe(1);
  expect(run(rows, { only: keys }).status).toBe(1);
  expect(run(rows, { gapsOf: 'prior' }).status).toBe(1);
  const other = { source: sources[0], key: `${sources[0]}#other`, outcome: 'killed' };
  for (const outcome of ['timeout', 'setup-error', 'survived', 'unreached']) {
    const broken = rows.map((row, i) => (i === 0 ? { ...row, outcome } : row));
    const result = run([...broken, other]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(keys[0]);
  }
  const removed = baseline(keys, [...rows, other], { sources }, [...keys, other.key], true);
  expect(removed.status).toBe(1);
  expect(removed.stderr).toContain('実装に残る変異を検出基準から削除しています');
  expect(removed.stderr).toContain(other.key);
});
