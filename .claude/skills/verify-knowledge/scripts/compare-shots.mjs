#!/usr/bin/env node
// 画面の変更の前後を 1 枚に並べる。変わった部分を切り出し、BEFORE を上、AFTER を下に置いた PNG を書く。
//
//   node compare-shots.mjs <前.png> <後.png> <出力.png> [--clip x,y,幅,高さ]
//
// - --clip は画像のピクセルで指定する（deviceScaleFactor 2 で撮ったなら CSS の値の 2 倍）。
//   前と後の両方を同じ位置で切り出す。省くと画像の全体を並べる。
// - 全画面のままだと違いが小さく見落とされるので、変わったところに絞って切り出す。
// - 文字は Playwright の Chromium で描くので、日本語の見出しも化けない。
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const args = process.argv.slice(2);
const clipAt = args.indexOf('--clip');
const clip = clipAt === -1 ? undefined : (args.splice(clipAt, 2)[1] ?? '').split(',').map(Number);
const [beforePath, afterPath, outPath] = args;
if (
  outPath === undefined ||
  (clip !== undefined &&
    (clip.length !== 4 || clip.some(Number.isNaN) || clip[2] <= 0 || clip[3] <= 0))
) {
  console.error('使い方: node compare-shots.mjs <前.png> <後.png> <出力.png> [--clip x,y,幅,高さ]');
  process.exit(2);
}

const dataUri = (path) => `data:image/png;base64,${readFileSync(path).toString('base64')}`;

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
// 画像の実寸のまま並べる。切り出しは枠（overflow: hidden）の中で画像をずらして行う
await page.setContent(`<!doctype html><html><body style="margin:0;background:#fff;font:bold 36px sans-serif;display:inline-block">
  ${[
    ['BEFORE（変更前）', beforePath],
    ['AFTER（変更後）', afterPath],
  ]
    .map(
      ([label, path]) => `<section style="padding:16px 0 24px">
    <div style="padding:0 20px 12px">${label}</div>
    <div class="frame" style="overflow:hidden;outline:2px solid #ccc">
      <img src="${dataUri(path)}" style="display:block">
    </div>
  </section>`,
    )
    .join('')}
</body></html>`);
// 切り出す範囲が画像からはみ出したら、白い余白を黙って並べずに止める（倍率の取り違えに気づけるように）
const outside = await page.evaluate((clip) => {
  if (clip === undefined) return [];
  const [x, y, w, h] = clip;
  return [...document.querySelectorAll('img')]
    .filter((img) => x < 0 || y < 0 || x + w > img.naturalWidth || y + h > img.naturalHeight)
    .map((img) => `${img.naturalWidth}×${img.naturalHeight}`);
}, clip);
if (outside.length > 0) {
  console.error(
    `[compare-shots] --clip ${clip.join(',')} が画像（${outside.join('、')}）からはみ出す。画像のピクセルで指定する`,
  );
  await browser.close();
  process.exit(1);
}
await page.evaluate((clip) => {
  for (const frame of document.querySelectorAll('.frame')) {
    const img = frame.querySelector('img');
    const [x, y, w, h] = clip ?? [0, 0, img.naturalWidth, img.naturalHeight];
    Object.assign(frame.style, { width: `${w}px`, height: `${h}px` });
    Object.assign(img.style, { marginLeft: `${-x}px`, marginTop: `${-y}px` });
  }
}, clip);
await page.locator('body').screenshot({ path: resolve(outPath) });
await browser.close();
console.log(`[compare-shots] ${outPath} を書いた`);
