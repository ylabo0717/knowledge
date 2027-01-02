import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';
import base from './playwright.config.ts';

/**
 * claude.ai のクラウド環境に入っている Chromium。入っている版が @playwright/test の求める版と違うと、Playwright は見つけられない。
 * ブラウザーは外から取れないので、版の付かない名前のほうを直に使う。ほかの環境にはないので、いつもの版を使う
 */
const preinstalled = join(process.env.PLAYWRIGHT_BROWSERS_PATH ?? '', 'chromium');

/**
 * 「使い方」（packages/manual）の画像を撮り直す。確かめるテストではないので、CI では走らせない。
 * ほかのノートが写り込まないよう、空のデータで起動した画面に向ける（手順は verify-knowledge スキルの features/help.md）。サーバーは起動しない
 */
export default defineConfig({
  ...base,
  testDir: 'manual',
  testMatch: '*.shots.ts',
  projects: undefined,
  webServer: [],
  globalSetup: './manual/setup.ts',
  // 外への接続を確かめるのは、サーバーを起動するテストだけ
  globalTeardown: undefined,
  // 前のページのノートを片付けてから、次を撮る
  workers: 1,
  fullyParallel: false,
  use: {
    ...base.use,
    baseURL: 'http://localhost:3000',
    ignoreHTTPSErrors: false,
    // 本文の幅（768px）でほぼ等倍に見える幅にして、画像の中の文字を読める大きさに保つ
    viewport: { width: 900, height: 760 },
    // packages/manual/src/index.ts は、倍の細かさで撮ってあるものとして大きさを決める
    deviceScaleFactor: 2,
    actionTimeout: 5_000,
    launchOptions: existsSync(preinstalled) ? { executablePath: preinstalled } : {},
  },
});
