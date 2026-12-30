import { test } from 'vitest';
import { timesInLabel } from './time-condition.js';

/**
 * 日付や数の並ぶ長い文字（10 万文字）から、日付と期間を読む速さ。並びごとに先頭や終わりまで読み直すと数十秒から数分かかり、
 * その間 API のほかの要求も止まる。長さに比例する手間なら 100 ミリ秒以内が目安。CI では走らせず、`pnpm --filter @knowledge/core bench` で測る
 */
const LENGTH = 100_000;
const filled = (piece: string, length = LENGTH) => piece.repeat(length / piece.length);

for (const [name, text] of [
  ['桁区切りの数', `あ${filled('1,')}日`],
  ['並べた数', `あ${filled('1、')}日`],
  ['範囲の記号', `あ${filled('1〜 ')}日`],
  ['3 桁ずつの桁区切り', `あ${filled('111,')}日`],
  ['空白を挟んだ数', `あ${filled('1 ')}日`],
  ['数字だけ', `あ${filled('9')}日`],
  ['全角の空白', `あ${filled('　')}日`],
  ['更新と空白', `あ${filled(`更新${' '.repeat(100)}`)}`],
  ['日付と長い空白', `あ${filled(`10日、${' '.repeat(1000)}`)}`],
  ['更新日', `あ${filled('更新日: 2023/4/1、')}`],
  ['年', `あ${filled('2023年a ')}`],
  ['月日と日数', `あ${filled('4月10日、180日で終わる。')}`],
  ['年と -', `あ${filled('2023-')}`],
  ['リンクの始まり', `あ${filled('](https://')}`],
  ['初めに括弧が続く題', `${filled('(', LENGTH / 2)}${filled(' 2023', LENGTH / 2)}`],
  ['終わりに括弧が続く題', `あ${filled(' 2023', LENGTH / 2)}${filled(')', LENGTH / 2)}あ`],
  ['年と括弧が交互に続く題', `あ${filled(`2023${' '.repeat(996)}`)}あ`],
] as const) {
  test(`timesInLabel: ${name}`, async ({ bench }) => {
    await bench('10 万文字', () => {
      timesInLabel(text);
    }).run();
  });
}
