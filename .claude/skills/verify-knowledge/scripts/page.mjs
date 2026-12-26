#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
// 画面を Playwright（Chromium）で開き、証拠として次の 4 つを保存する。
//   <出力先>.png        画面全体のスクリーンショット
//   <出力先>.aria.txt   ARIA のスナップショット（見出しや文言の確認用）
//   <出力先>.headers.txt 応答のステータスとヘッダー
//   <出力先>.console.txt ブラウザーのコンソールに出たエラーと警告（CSP 違反を含む）
// 使い方: node page.mjs <URL> <出力先（拡張子なし）>
// playwright はリポジトリの依存にないので、グローバルに入っているものを使う（../SKILL.md の「操作」）。
import { createRequire } from 'node:module';

const [url, out] = process.argv.slice(2);
if (!url || !out) {
  console.error('使い方: node page.mjs <URL> <出力先（拡張子なし）>');
  process.exit(2);
}

const require = createRequire(import.meta.url);
let chromium;
try {
  // NODE_PATH に入っているグローバルの playwright も、createRequire の require なら見つかる
  ({ chromium } = require('playwright'));
} catch {
  console.error(
    'playwright が見つかりません。npm i -g playwright && npx playwright install chromium を実行してください',
  );
  process.exit(2);
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1, locale: 'ja-JP' });
  const messages = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') messages.push(`[${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => messages.push(`[pageerror] ${e.message}`));
  const res = await page.goto(url, { waitUntil: 'networkidle' });
  const headers = Object.entries((await res?.allHeaders()) ?? {})
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');
  writeFileSync(`${out}.headers.txt`, `${res?.status()} ${url}\n${headers}\n`);
  writeFileSync(`${out}.aria.txt`, `${await page.locator('body').ariaSnapshot()}\n`);
  writeFileSync(`${out}.console.txt`, messages.join('\n') + (messages.length ? '\n' : ''));
  await page.screenshot({ path: `${out}.png`, fullPage: true });
  console.log(`status ${res?.status()} -> ${out}.{png,aria.txt,headers.txt,console.txt}`);
} finally {
  await browser.close();
}
