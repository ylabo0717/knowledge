import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Turborepo は、結果に関わるファイルが変わらなければ前回の合格を使い回す。関わるファイルの数え漏れがあると、
 * 壊れたコードでも手元の pnpm check が通ってしまうので、turbo.json の数え方を turbo 自身に聞いて確かめる
 */
const root = import.meta.dirname;

type Task = {
  taskId: string;
  resolvedTaskDefinition: { env: string[] };
  task: string;
  package: string;
  directory: string;
  command: string;
  dependencies: string[];
  inputs: Record<string, string>;
};

const plan: { globalCacheInputs: { files: Record<string, string> }; tasks: Task[] } = JSON.parse(
  execFileSync('node_modules/.bin/turbo', ['run', 'test', 'typecheck', '--dry=json'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, TURBO_TELEMETRY_DISABLED: '1' },
    maxBuffer: 64 * 1024 * 1024,
  }),
);
const tasks = new Map(plan.tasks.map((task) => [task.taskId, task]));
const directories = new Map(plan.tasks.map((task) => [task.package, task.directory]));

/** 始点から next でたどれるものすべて（始点を含む） */
const reachable = (start: string, next: (id: string) => string[]): Set<string> => {
  const found = new Set([start]);
  for (const id of found) for (const to of next(id)) found.add(to);
  return found;
};

/** package.json に書いた、リポジトリの中のパッケージへの依存 */
const workspaceDependencies = (name: string): string[] => {
  const manifest = JSON.parse(
    readFileSync(join(root, directories.get(name) ?? '', 'package.json'), 'utf8'),
  );
  return Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).filter((to) =>
    directories.has(to),
  );
};

describe('前回の合格を使い回す条件', () => {
  const checks = plan.tasks.filter(
    ({ task, command }) => (task === 'test' || task === 'typecheck') && command !== '<NONEXISTENT>',
  );

  it.each(checks.map(({ taskId }) => taskId))(
    '%s は、依存するパッケージが変わればやり直す',
    (taskId) => {
      const counted = [...reachable(taskId, (id) => tasks.get(id)?.dependencies ?? [])].map(
        (id) => tasks.get(id)?.package,
      );
      const needed = reachable(tasks.get(taskId)?.package ?? '', workspaceDependencies);
      expect(counted).toEqual(expect.arrayContaining([...needed]));
    },
  );

  it('接続口のテストは、読んで実行するスクリプトが変わればやり直す', () => {
    expect(Object.keys(tasks.get('@knowledge/adapters#test')?.inputs ?? {})).toContain(
      '../../deploy/record-backup.sh',
    );
  });

  it('操作列の長さや乱数の種を指定したら、接続口のテストに渡して前回の結果を使わない', () => {
    expect(tasks.get('@knowledge/adapters#test')?.resolvedTaskDefinition.env).toEqual(
      expect.arrayContaining([
        'EXTENDED_SESSION_TEST',
        'ATTACHMENT_HISTORY_SEED',
        'TRASH_HISTORY_SEED',
      ]),
    );
  });

  it('API のテストは、画面が配る Claude Desktop の中継が変わればやり直す', () => {
    expect(Object.keys(tasks.get('@knowledge/api#test')?.inputs ?? {})).toContain(
      '../web/public/claude-desktop/server.mjs',
    );
  });

  it('DB のテストは、バックアップから戻したあとの SQL が変わればやり直す', () => {
    expect(Object.keys(tasks.get('@knowledge/db#test')?.inputs ?? {})).toContain(
      '../../deploy/after-restore.sql',
    );
  });

  it('画面のテストは、突き合わせるスキルの文書と API の検査の一覧が変わればやり直す', () => {
    expect(Object.keys(tasks.get('@knowledge/web#test')?.inputs ?? {})).toEqual(
      expect.arrayContaining([
        '../../.claude/skills/verify-knowledge/features/web-notes.md',
        '../../.claude/skills/wording/SKILL.md',
        '../api/src/confirmation-tests.json',
      ]),
    );
  });

  it('TypeScript の共通の設定が変われば、すべてやり直す', () => {
    expect(Object.keys(plan.globalCacheInputs.files)).toContain('tsconfig.base.json');
  });
});
