import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

/**
 * 依存の向きの決まり（.dependency-cruiser.cjs）そのものの検査。決まりを破る例をリポジトリに残さないよう、
 * 同じ並びの小さなツリーを一時フォルダーに作り、pnpm depcheck と同じ設定で調べる。
 * 調べる道具の起動は重いので、すべての例を 1 つのツリーに置いて 1 回だけ調べる
 */
const root = import.meta.dirname;

/** 外部のパッケージ。実物の多くと同じく、入口は dist/ に置く */
const library = (name: string) => ({
  [`node_modules/${name}/package.json`]: JSON.stringify({ name, main: 'dist/index.js' }),
  // 外部のパッケージの中の循環は、中までたどらないので数えない
  [`node_modules/${name}/dist/index.js`]: "require('./inner.js');",
  [`node_modules/${name}/dist/inner.js`]: "require('./index.js');",
});

const tree: Record<string, string> = {
  'tsconfig.base.json': '{}',
  ...library('some-lib'),
  ...library('vitest'),
  ...library('@ui-sdk/react'),
  ...library('@opentelemetry/instrumentation-http'),
  ...library('@opentelemetry/auto-instrumentations-node'),
  ...library('nodemailer'),
  ...library('@sentry/node'),
  ...library('posthog-js'),

  'packages/core/src/index.ts': "export * from './note.js';",
  'packages/core/src/note.ts': 'export const note = 1;',
  'packages/core/src/note.test.ts': "import 'vitest'; import './note.js';",
  'packages/core/src/note.bench.ts': "import 'vitest'; import './note.js';",
  'packages/core/src/uses-library.ts': "import 'some-lib';",
  'packages/core/src/uses-node.ts': "import 'node:fs';",

  'packages/contract/src/index.ts': "import '../../core/src/index.js'; import 'some-lib';",
  'packages/db/src/index.ts': "import '../../../apps/web/page.js';",
  'packages/db/dist/index.js': "import '../../../apps/web/page.js';",

  'packages/markdown/src/index.ts': 'export const markdown = 1;',

  'apps/web/page.ts': "import '../../packages/core/src/index.js'; import 'some-lib';",
  'apps/web/uses-markdown.ts': "import '../../packages/markdown/src/index.js';",
  'apps/web/uses-markdown.test.ts': "import '../../packages/markdown/src/index.js';",
  'apps/web/page.test.ts': "import '../../packages/db/src/index.js';",
  'apps/web/uses-ui-sdk.ts': "import '@ui-sdk/react';",
  'apps/web/components/ui/button.ts': "import '@ui-sdk/react';",
  'packages/metrics/src/http.ts': "import '@opentelemetry/instrumentation-http';",
  'packages/metrics/src/node.ts': "import '@opentelemetry/auto-instrumentations-node';",
  'packages/adapters/src/outbound/request.ts': "import 'node:https';",
  'packages/adapters/src/mail/smtp.ts': "import 'nodemailer';",
  'packages/adapters/src/sends.ts': "import 'nodemailer'; import 'node:https';",
  'packages/adapters/src/sends.test.ts': "import 'node:http';",
  'apps/api/src/types.ts': "import type { Server } from 'node:http'; export type S = Server;",
  'apps/api/src/errors.ts': "import '@sentry/node';",
  'apps/web/track.ts': "import 'posthog-js';",
  'apps/api/a.ts': "import './b.js';",
  'apps/api/b.ts': "import './a.js';",
};

/** 破った決まり。「決まりの名前: 読み込んだ側 → 読み込んだ先」の形 */
let violations: string[];

const of = (rule: string) => violations.filter((v) => v.startsWith(`${rule}: `));

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dependency-rules-'));
  try {
    for (const [path, content] of Object.entries(tree)) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), content);
    }
    const output = await new Promise<string>((resolve, reject) => {
      // JSON の出力では、違反があっても終了コードは 0
      execFile(
        join(root, 'node_modules/.bin/depcruise'),
        ['apps', 'packages', '--config', join(root, '.dependency-cruiser.cjs'), '-T', 'json'],
        { cwd: dir },
        (error, stdout) => (error === null ? resolve(stdout) : reject(error)),
      );
    });
    const { summary } = JSON.parse(output) as {
      summary: { violations: { rule: { name: string }; from: string; to: string }[] };
    };
    violations = summary.violations.map(({ rule, from, to }) => `${rule.name}: ${from} → ${to}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  // 起動は混んだ機械で数秒かかる。上限は止まったときに気づくためだけのもの
}, 120_000);

describe('依存の向きの決まり', () => {
  it('中核は、外部のパッケージと Node.js の組み込みのモジュールを読み込めない。相対の読み込みと、テストとベンチマークの vitest は通す', () => {
    expect(of('core-is-pure').toSorted()).toEqual([
      'core-is-pure: packages/core/src/uses-library.ts → node_modules/some-lib/dist/index.js',
      'core-is-pure: packages/core/src/uses-node.ts → fs',
    ]);
  });

  it('外へつなぐ部品を読み込めるのは、決めた入口だけ。型だけの読み込みとテストは通す', () => {
    expect(of('outbound-entry-points').toSorted()).toEqual([
      'outbound-entry-points: packages/adapters/src/sends.ts → https',
      'outbound-entry-points: packages/adapters/src/sends.ts → node_modules/nodemailer/dist/index.js',
    ]);
  });

  it('利用者の情報を集めて送る部品は、どこからも読み込めない', () => {
    expect(of('no-analytics').toSorted()).toEqual([
      'no-analytics: apps/api/src/errors.ts → node_modules/@sentry/node/dist/index.js',
      'no-analytics: apps/web/track.ts → node_modules/posthog-js/dist/index.js',
    ]);
  });

  it('契約は中核を読み込めない', () => {
    expect(of('contract-has-no-implementation')).toEqual([
      'contract-has-no-implementation: packages/contract/src/index.ts → packages/core/src/index.ts',
    ]);
  });

  it('画面は中核を読み込めない。テストでも同じ', () => {
    expect(of('web-is-display-only').toSorted()).toEqual([
      'web-is-display-only: apps/web/page.test.ts → packages/db/src/index.ts',
      'web-is-display-only: apps/web/page.ts → packages/core/src/index.ts',
    ]);
  });

  it('画面は公開の変換（packages/markdown）を読み込めない。同じ構造に戻ることを確かめるテストだけは読み込める', () => {
    expect(of('web-does-not-convert')).toEqual([
      'web-does-not-convert: apps/web/uses-markdown.ts → packages/markdown/src/index.ts',
    ]);
  });

  it('UI SDK を読み込めるのは components/ui だけ', () => {
    expect(of('ui-sdk-only-in-components-ui')).toEqual([
      'ui-sdk-only-in-components-ui: apps/web/uses-ui-sdk.ts → node_modules/@ui-sdk/react/dist/index.js',
    ]);
  });

  it('計測の自動計装は、どこからも読み込めない', () => {
    expect(of('no-auto-instrumentation').toSorted()).toEqual([
      'no-auto-instrumentation: packages/metrics/src/http.ts → node_modules/@opentelemetry/instrumentation-http/dist/index.js',
      'no-auto-instrumentation: packages/metrics/src/node.ts → node_modules/@opentelemetry/auto-instrumentations-node/dist/index.js',
    ]);
  });

  it('パッケージはアプリを読み込めない。ビルドの出力は調べない', () => {
    expect(of('packages-do-not-depend-on-apps')).toEqual([
      'packages-do-not-depend-on-apps: packages/db/src/index.ts → apps/web/page.ts',
    ]);
  });

  it('循環を断る。外部のパッケージの中の循環は数えない', () => {
    expect(of('no-circular').map((v) => v.split(' → ')[0])).toEqual(['no-circular: apps/api/a.ts']);
  });
});
