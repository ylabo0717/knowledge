#!/usr/bin/env node
// 押してから、目当てのものが画面に出るまでの時間を測る。毎回ページを開き直して押し、回ごとの値と中央値を書く。
//
//   SA=<セッションの値> node timing.mjs <開くページの URL> <押すもの> <出るもの> [回数]
//
// - <押すもの> と <出るもの> は CSS のセレクター。<押すもの> は初めに一致した 1 つを押す。
//   <出るもの> は、押す前には一致しないもの（移った先の .note-body、[aria-pressed="true"] など）を選ぶ。
// - 1 回目はキャッシュやサーバーの準備の分だけ遅いので捨てる。
// - 読み込み中の形（スケルトン）が出た時間も書く。中身より先に出ていれば、待たせている。
// - 中央値が目安（200ms）を超えたら終了コード 1。
import { createRequire } from 'node:module';

const LIMIT_MS = 200;
const TIMEOUT_MS = 10_000;

const [url, press, appear, count = '7'] = process.argv.slice(2);
const times = Number(count);
if (appear === undefined || !Number.isInteger(times) || times < 1) {
  console.error('使い方: SA=<セッション> node timing.mjs <URL> <押すもの> <出るもの> [回数]');
  process.exit(2);
}

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch();
try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    locale: 'ja-JP',
  });
  if (process.env.SA) {
    await context.addCookies([
      {
        name: '__Host-knowledge-session',
        value: process.env.SA,
        domain: new URL(url).hostname,
        path: '/',
        secure: true,
        httpOnly: true,
        sameSite: 'Lax',
      },
    ]);
  }
  const page = await context.newPage();
  const samples = [];
  for (let i = 0; i <= times; i++) {
    await page.goto(url, { waitUntil: 'networkidle' });
    const sample = await page.evaluate(
      async ({ press, appear, timeout }) => {
        const target = document.querySelector(press);
        if (target === null) return { error: `押すもの（${press}）がない` };
        if (document.querySelector(appear) !== null) {
          return { error: `出るもの（${appear}）が押す前からある` };
        }
        const start = performance.now();
        const elapsed = () => Math.round(performance.now() - start);
        let skeleton = null;
        target.click();
        while (document.querySelector(appear) === null) {
          if (skeleton === null && document.querySelector('[aria-label="読み込み中"]') !== null) {
            skeleton = elapsed();
          }
          if (elapsed() > timeout) return { error: `${timeout}ms 待っても ${appear} が出ない` };
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        return { shown: elapsed(), skeleton };
      },
      { press, appear, timeout: TIMEOUT_MS },
    );
    if (sample.error !== undefined) {
      console.error(`[timing] ${sample.error}`);
      process.exitCode = 2;
      break;
    }
    if (i > 0) samples.push(sample);
  }
  if (process.exitCode !== 2) {
    const shown = samples.map((sample) => sample.shown).sort((a, b) => a - b);
    const median = shown[Math.floor(shown.length / 2)];
    const skeletons = samples.map((sample) => sample.skeleton).filter((ms) => ms !== null);
    console.log(`出るまで: ${samples.map((sample) => sample.shown).join(' ')} ms`);
    console.log(
      `読み込み中の形: ${skeletons.length === 0 ? '出ない' : `${skeletons.join(' ')} ms`}`,
    );
    console.log(
      `中央値 ${median} ms（目安 ${LIMIT_MS} ms ${median > LIMIT_MS ? 'を超えた' : '以内'}）`,
    );
    if (median > LIMIT_MS) process.exitCode = 1;
  }
} finally {
  await browser.close();
}
