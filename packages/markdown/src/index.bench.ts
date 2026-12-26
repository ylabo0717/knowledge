import { test } from 'vitest';
import { renderNote } from './index.js';

/**
 * 1 つの段落にリンクやメンションが大量にある本文を変換する速さ。
 * リンクごとに段落の全体を読み直すと 2 万件で 30 秒ほどかかり、変換の時間の上限を超えて公開できなくなる。
 * 長さに比例する手間なら、件数を 2 倍にしても時間は 2 倍ほど。CI では走らせず、`pnpm --filter @knowledge/markdown bench` で測る
 */
const COUNTS = [10_000, 20_000];
/** 1 回が秒の単位なので、既定（64 回以上）ではなく 5 回だけ測る */
const RUNS = { iterations: 5, time: 0, warmupIterations: 1, warmupTime: 0 };
const list = (count: number, write: (i: number) => string) =>
  Array.from({ length: count }, (_, i) => write(i + 1)).join(' ');

for (const count of COUNTS) {
  test(`renderNote: ${count} 個のノートへのリンク`, async ({ bench }) => {
    const markdown = list(count, (i) => `#${i}`);
    await bench('番号のリンク', async () => {
      await renderNote(markdown, { resolveNumber: (n) => `n${n}` });
    }).run(RUNS);
  });

  test(`renderNote: ${count} 個の [[題]] と日本語の続く URL`, async ({ bench }) => {
    const markdown = list(count, (i) => `[[題${i}]]はhttps://example.com/${i}を見る。`);
    await bench('題のリンクと URL', async () => {
      await renderNote(markdown);
    }).run(RUNS);
  });

  test(`renderNote: ${count} 人のメンション`, async ({ bench }) => {
    const markdown = list(count, (i) => `@u${i}`);
    await bench('別々の人', async () => {
      await renderNote(markdown, { resolveMention: (handle) => handle });
    }).run(RUNS);
  });
}

test('renderNote: 同じ人を 7 万回呼ぶ本文', async ({ bench }) => {
  // 段落を分けた文字とリンクは 14 万個になる。まとめて引数に渡すと、引数の数の上限を超えて落ちる
  const markdown = list(70_000, () => '@a');
  await bench('同じ人', async () => {
    await renderNote(markdown, { resolveMention: (handle) => handle });
  }).run(RUNS);
});

test('renderNote: @ と記号が 20 万文字並ぶ本文', async ({ bench }) => {
  // 境目を探す手間が長さの 2 乗になると、ここが桁違いに遅くなる
  const markdowns = [
    '@'.repeat(200_000),
    `@${'a-'.repeat(100_000)}/x`,
    `@a${'-'.repeat(200_000)}/x`,
    `@a${'-'.repeat(200_000)}`,
  ];
  await bench('@ と記号', async () => {
    for (const markdown of markdowns) {
      await renderNote(markdown, { resolveMention: (handle) => handle });
    }
  }).run(RUNS);
});
