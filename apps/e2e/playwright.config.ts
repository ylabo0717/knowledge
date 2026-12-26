import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import { SWEEP_TAG } from './tests/sweep-data.ts';

// 値は .env.example のもの（手元の開発と同じ接続先）。もう設定されている環境変数はそのまま使う
process.loadEnvFile(new URL('../../.env.example', import.meta.url));

const web = 'http://localhost:3000';
const ci = Boolean(process.env.CI);
/** API とジョブ処理の DB の接続先。CI では、本番と同じく権限を絞った利用者にする。渡し忘れて、何でもできる利用者で通ってしまわないようにする */
function databaseUrl(name: string): string {
  const url = process.env[name] ?? (ci ? undefined : process.env.DATABASE_URL);
  if (url === undefined) throw new Error(`${name} が設定されていません`);
  return url;
}
const root = fileURLToPath(new URL('../..', import.meta.url));

/**
 * 主要な流れを、本番のビルドの画面・API・ジョブ処理と、本物の PostgreSQL・ストレージ・メール（Mailpit）で通して確かめる。
 * 手元で pnpm dev が動いていれば、それを使う
 */
export default defineConfig({
  testDir: 'tests',
  fullyParallel: true,
  workers: 4,
  // まれに落ちるテストを隠さない。落ちたら原因を直す
  retries: 0,
  forbidOnly: ci,
  // 時間の上限は止まったテストを見つけるためだけのもの。遅い機械でも届かない長さにする
  timeout: 120_000,
  expect: { timeout: 30_000 },
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: web,
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    screenshot: 'only-on-failure',
  },
  // 全ページの巡回だけは、1 度用意したデータを使い回す。sweep でないものはすべて flows に入る
  projects: [
    { name: 'sweep-data', testMatch: 'sweep-data.setup.ts' },
    { name: 'sweep', grep: new RegExp(SWEEP_TAG), dependencies: ['sweep-data'] },
    { name: 'flows', grepInvert: new RegExp(SWEEP_TAG) },
  ],
  webServer: [
    {
      name: 'api',
      command: 'pnpm --filter @knowledge/api start',
      cwd: root,
      url: 'http://localhost:8787/api/v1/health',
      env: { NODE_ENV: 'production', DATABASE_URL: databaseUrl('API_DATABASE_URL') },
      reuseExistingServer: !ci,
    },
    {
      name: 'worker',
      command: 'pnpm --filter @knowledge/worker start',
      cwd: root,
      env: { NODE_ENV: 'production', DATABASE_URL: databaseUrl('WORKER_DATABASE_URL') },
      // 待ち受ける口がないので、起動を待たない。検索のテストは、索引に入るまで探し直す
    },
    {
      name: 'web',
      command: 'pnpm --filter @knowledge/web start',
      cwd: root,
      url: `${web}/login`,
      reuseExistingServer: !ci,
    },
  ],
});
