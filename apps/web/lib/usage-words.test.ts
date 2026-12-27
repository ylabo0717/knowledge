import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import en from '../messages/en.json';
import ja from '../messages/ja.json';
import { usageWords } from './usage-words';

const inJapanese = usageWords(
  createTranslator({ locale: 'ja', messages: ja, namespace: 'UsageWords' }),
  'ja',
);
const inEnglish = usageWords(
  createTranslator({ locale: 'en', messages: en, namespace: 'UsageWords' }),
  'en',
);

describe('期間の名前', () => {
  it.each([
    ['week', '2026-10-05', undefined, '10/5', 'Oct 5'],
    ['month', '2026-12-01', undefined, '2026年12月', 'Dec 2026'],
    ['month', '2027-01-01', '2026-12-01', '2027年1月', 'Jan 2027'],
    ['month', '2027-02-01', '2027-01-01', '2月', 'Feb'],
    ['fiscal_year', '2026-04-01', undefined, '2026年度', 'FY2026'],
    ['year', '2026-01-01', undefined, '2026年', '2026'],
  ] as const)(
    '%s の始まりの日 %s（前は %s）は、%s・%s',
    (unit, from, previous, japanese, english) => {
      expect(inJapanese.periodLabel(unit, from, previous)).toBe(japanese);
      expect(inEnglish.periodLabel(unit, from, previous)).toBe(english);
    },
  );

  it.each([
    ['2026-10-05', '2026-12-27', '2026/10/5〜12/27', 'Oct 5 – Dec 27, 2026'],
    ['2025-12-22', '2026-12-21', '2025/12/22〜2026/12/21', 'Dec 22, 2025 – Dec 21, 2026'],
  ])('日の範囲 %s から %s は、年が変わるときだけ両方に年を書く', (from, to, japanese, english) => {
    expect(inJapanese.rangeLabel({ from, to })).toBe(japanese);
    expect(inEnglish.rangeLabel({ from, to })).toBe(english);
  });
});

describe('区切りの名前', () => {
  it('日数・回数・人数の区切り', () => {
    const bins = [
      { min: 1, max: 1 },
      { min: 2, max: 5 },
      { min: 150, max: null },
    ];
    expect(bins.map((bin) => inJapanese.binLabel(bin, 'days'))).toEqual([
      '1 日',
      '2〜5 日',
      '150 日以上',
    ]);
    expect(bins.map((bin) => inEnglish.binLabel(bin, 'people'))).toEqual([
      '1 person',
      '2–5 people',
      '150+ people',
    ]);
  });

  it('見ていた時間の区切りを、次の区切りの始まりで書く', () => {
    const bins = [
      { min: 0, max: 9 },
      { min: 10, max: 59 },
      { min: 60, max: 179 },
      { min: 600, max: null },
    ];
    expect(bins.map(inJapanese.secondsLabel)).toEqual([
      '10 秒未満',
      '10 秒〜1 分',
      '1〜3 分',
      '10 分以上',
    ]);
    expect(bins.map(inEnglish.secondsLabel)).toEqual([
      'Less than 10 sec',
      '10 sec–1 min',
      '1–3 min',
      '10 min or more',
    ]);
  });

  it('最初の反応までの区切りを、何日目かで書く', () => {
    const bins = [
      { min: 0, max: 0 },
      { min: 1, max: 6 },
      { min: 7, max: null },
    ];
    expect(bins.map(inJapanese.reactionLabel)).toEqual(['1 日のうち', '2〜7 日目', '8 日目から']);
    expect(bins.map(inEnglish.reactionLabel)).toEqual([
      'Within 1 day',
      'Days 2–7',
      'Day 8 or later',
    ]);
  });
});

it('見つからずに終わった言葉は、終わり方の多いほうを書く', () => {
  const quests = { direct: 5, retried: 2, notOpened: 1, noResults: 2 };
  expect(inJapanese.unfoundEnd(quests)).toBe('0 件');
  expect(inJapanese.unfoundEnd({ ...quests, notOpened: 3 })).toBe('開かず');
  expect(inEnglish.unfoundEnd(quests)).toBe('No results');
  expect(inEnglish.unfoundEnd({ ...quests, notOpened: 3 })).toBe('Not opened');
});

it('つまずきを、起きたこととわけで書く。知らない操作とわけは、そのまま出す', () => {
  const { stumbleText } = inJapanese;
  expect(stumbleText({ operation: null, code: 'PAGE_ERROR' })).toEqual({
    what: '画面を表示できなかった',
  });
  expect(stumbleText({ operation: null, code: 'FILE_TOO_LARGE' })).toEqual({
    what: 'ファイルを添付できなかった',
    why: '大きすぎる',
  });
  expect(stumbleText({ operation: 'auth.login', code: 'LOGIN_FAILED' })).toEqual({
    what: 'ログインコードが正しくなかった',
    why: 'コードが正しくないか、期限切れ',
  });
  expect(stumbleText({ operation: 'notes.changeStatus', code: 'NOT_FOUND' })).toEqual({
    what: 'ノートの「情報が古い」を変更できなかった',
    why: 'ノートがない',
  });
  expect(
    stumbleText({ operation: 'attachments.upload', code: 'UPLOAD_QUOTA_EXCEEDED' }),
  ).toMatchObject({ why: '添付ファイルの合計が 1 人あたりの上限を超える' });
  expect(stumbleText({ operation: 'x.y', code: 'NEW' })).toEqual({
    what: '操作を進められなかった（x.y）',
    why: 'NEW',
  });
  expect(inEnglish.stumbleText({ operation: 'auth.login', code: 'LOGIN_FAILED' })).toEqual({
    what: 'Login code was incorrect',
    why: 'Code is incorrect or expired',
  });
  expect(inEnglish.stumbleText({ operation: 'x.y', code: 'NEW' })).toEqual({
    what: "Couldn't complete an action (x.y)",
    why: 'NEW',
  });
});

describe('28 日集計の記録範囲', () => {
  const range = { from: '2026-11-29', to: '2026-12-26' };
  it('初日は前日までの数値を実測の 0 と区別する', () => {
    expect(inJapanese.fixedPeriod(range, '2026-12-27')).toBe(
      '28 日集計（2026/11/29〜12/26）は記録なし。記録開始は2026/12/27です。利用記録の 0 は実測値ではありません。',
    );
  });
  it('集計期間の途中から記録があるときは初日を示す', () => {
    expect(inJapanese.fixedPeriod(range, '2026-12-26')).toContain('2026/12/26からの記録のみ');
  });
  it('全期間を記録していれば集計期間だけを示す', () => {
    expect(inEnglish.fixedPeriod(range, range.from)).toBe('28-day totals (Nov 29 – Dec 26, 2026)');
  });
});

it('英語でも未記録と一部記録を区別する', () => {
  const range = { from: '2026-11-29', to: '2026-12-26' };
  expect(inEnglish.fixedPeriod(range, '2026-12-27')).toContain('No records');
  expect(inEnglish.fixedPeriod(range, '2026-12-01')).toContain('Records only from Dec 1, 2026');
});
