import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import { blockOutbound } from './outbound.ts';
import { SWEEP_TAG } from './tests/sweep-data.ts';

// Secure Cookie を HTTP の localhost に送らない WebKit も、手元では既定で検査する
const tls = process.env.E2E_HTTP !== '1';

// 値は .env.example のもの（手元の開発と同じ接続先）。もう設定されている環境変数はそのまま使う
process.loadEnvFile(new URL('../../.env.example', import.meta.url));

const web = 'http://localhost:3000';
const baseURL = tls ? 'https://localhost:3443' : web;
const ci = Boolean(process.env.CI);
// API とジョブ処理の DB の接続先。CI では、本番と同じく権限を絞った利用者を渡す。渡し忘れて、何でもできる利用者で通ってしまわないよう、
// CI では DATABASE_URL で補わずに空にし、API とジョブ処理の起動で落とす（この設定は、E2E を動かさないテストも読むので、ここでは落とさない）
const shared = ci ? '' : process.env.DATABASE_URL;
process.env.API_DATABASE_URL ??= shared;
process.env.WORKER_DATABASE_URL ??= shared;
const root = fileURLToPath(new URL('../..', import.meta.url));

/**
 * 主要な流れを、本番のビルドの画面・API・ジョブ処理と、本物の PostgreSQL・ストレージ・メール（Mailpit）で通して確かめる。
 * 手元の HTTP の pnpm dev を使うときは E2E_HTTP=1 を指定し、WebKit を除いて実行する
 */
export default defineConfig({
  testDir: 'tests',
  globalTeardown: './outbound.ts',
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
    baseURL,
    ignoreHTTPSErrors: tls,
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    screenshot: 'only-on-failure',
  },
  // 全ページの巡回と、管理者のログインを共有して設定を変えずに操作するテストは sweep にまとめる。それ以外は flows に入る
  projects: [
    { name: 'sweep-data', testMatch: 'sweep-data.setup.ts', teardown: 'sweep-data-cleanup' },
    { name: 'sweep-data-cleanup', testMatch: 'sweep-data.teardown.ts' },
    { name: 'sweep', grep: new RegExp(SWEEP_TAG), dependencies: ['sweep-data'] },
    { name: 'flows', grepInvert: new RegExp(SWEEP_TAG) },
    // 入力・画像・図の編集から、公開、検索、読者の変更までを別のエンジンでも通す
    { name: 'firefox', testMatch: '**/notes.spec.ts', use: devices['Desktop Firefox'] },
    { name: 'webkit', testMatch: '**/notes.spec.ts', use: devices['Desktop Safari'] },
  ],
  webServer: [
    ...(tls ? [{ command: 'node https.mjs', port: 3443 }] : []),
    {
      name: 'api',
      command: 'pnpm --filter @knowledge/api start',
      cwd: root,
      url: 'http://localhost:8787/api/v1/health',
      env: {
        ...blockOutbound('api'),
        NODE_ENV: 'production',
        WEB_ORIGIN: baseURL,
        DATABASE_URL: process.env.API_DATABASE_URL ?? '',
      },
      reuseExistingServer: !ci,
    },
    {
      name: 'worker',
      command: 'pnpm --filter @knowledge/worker start',
      cwd: root,
      env: {
        ...blockOutbound('worker'),
        NODE_ENV: 'production',
        WEB_ORIGIN: baseURL,
        DATABASE_URL: process.env.WORKER_DATABASE_URL ?? '',
      },
      // 待ち受ける口がないので、起動を待たない。検索のテストは、索引に入るまで探し直す
    },
    {
      name: 'web',
      command: 'pnpm --filter @knowledge/web start',
      cwd: root,
      url: `${web}/login`,
      env: { ...blockOutbound('web'), WEB_ORIGIN: baseURL },
      reuseExistingServer: !ci,
    },
  ],
});
