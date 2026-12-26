import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import ja from '../messages/ja.json';
import {
  axisMax,
  checkTotals,
  duration,
  heatLevel,
  nextMonthReturns,
  notesReadBy,
  partialReason,
  percent,
  questRows,
  questTotals,
  recentTotals,
  seriesRange,
  signed,
  sortThemes,
  tagsToGrow,
  usagePath,
  usageView,
} from './usage-display';

describe('usageView', () => {
  it('既定は、今日までの週ごと', () => {
    expect(usageView({})).toEqual({ unit: 'week' });
    expect(usageView({ unit: 'hour', to: '2026-02-30' })).toEqual({ unit: 'week' });
    expect(usageView({ unit: ['day', 'week'], to: 'きのう' })).toEqual({ unit: 'week' });
    // API が断る日
    expect(usageView({ to: '0000-01-01' })).toEqual({ unit: 'week' });
  });

  it.each([
    [{ unit: 'week' }, '/admin/usage'],
    [{ unit: 'day', to: '2026-11-24' }, '/admin/usage?unit=day&to=2026-11-24'],
    [{ unit: 'month', all: true }, '/admin/usage?unit=month&all=1'],
  ] as const)('%o は URL にしても同じ', (view, path) => {
    expect(usagePath('/admin/usage', view)).toBe(path);
    expect(usageView(Object.fromEntries(new URL(path, 'http://localhost').searchParams))).toEqual(
      view,
    );
  });
});

it('ほかの画面でも、選んだ単位を持ち越す', () => {
  expect(usagePath('/admin/usage/read', { unit: 'month' })).toBe('/admin/usage/read?unit=month');
});

describe('seriesRange', () => {
  it('全期間は記録の前の日から頼み、ほかは終わりの日だけを頼む', () => {
    expect(seriesRange({ unit: 'week' })).toEqual({});
    expect(seriesRange({ unit: 'week', to: '2026-11-24' })).toEqual({ to: '2026-11-24' });
    expect(seriesRange({ unit: 'month', all: true })).toEqual({ from: '2000-01-01' });
  });
});

describe('数', () => {
  it('割合は整数の %。だれもいなければ割合にしない', () => {
    expect(percent(2, 3)).toBe('67%');
    expect(percent(0, 0)).toBe('−');
  });

  it('差には符号を付ける', () => {
    expect([18, 0, -3].map(signed)).toEqual(['+18', '±0', '−3']);
  });

  it.each([
    [[], 2],
    [[1, 2], 2],
    [[3], 4],
    [[88], 100],
    [[101], 200],
    [[350], 400],
  ])('%j の縦の軸は %i まで', (values, max) => {
    expect(axisMax(values)).toBe(max);
  });

  it('定着率は、高いほど濃くする', () => {
    expect([0, 0.25, 0.5, 0.75].map(heatLevel)).toEqual([1, 2, 3, 4]);
  });
});

describe('recentTotals', () => {
  it('使っていない人を除いて、分け方ごとの数を合わせる', () => {
    const segment = (min: number, people: number) => ({
      min,
      max: null,
      people,
      readers: people,
      publishers: 1,
      reads: people * 2,
      quests: 0,
      found: 0,
      topEntrance: null,
      newcomers: 0,
    });
    const recent = {
      from: '2026-11-24',
      to: '2026-12-21',
      segments: [segment(15, 3), segment(1, 4), { ...segment(0, 5), readers: 0, publishers: 0 }],
    };
    const daysUsed = { from: '2026-01-05', to: '2026-12-21', bins: [] };
    const reads = { ...daysUsed, topTenth: null };
    expect(
      recentTotals({ recordedSince: null, people: 12, daysUsed, reads, published: reads, recent }),
    ).toEqual({
      people: 12,
      used: 7,
      readers: 7,
      publishers: 2,
      reads: 14,
    });
  });
});

describe('nextMonthReturns', () => {
  it('翌月が終わった月を、新しい順に 2 つまで返す', () => {
    const cohort = (month: string, returned: number[]) => ({ month, people: 10, returned });
    expect(
      nextMonthReturns([
        cohort('2026-08-01', [5, 4]),
        cohort('2026-09-01', [6]),
        cohort('2026-10-01', [7]),
      ]),
    ).toEqual([
      { month: '2026-10-01', people: 10, returned: 7 },
      { month: '2026-09-01', people: 10, returned: 6 },
    ]);
    expect(nextMonthReturns([])).toEqual([]);
  });
});

describe('読む人の使い方', () => {
  it('見ていた時間を、分と秒で書く', () => {
    const t = createTranslator({ locale: 'ja', messages: ja, namespace: 'UsageTable' });
    expect([0, 59.6, 107.7].map((seconds) => duration(seconds, t))).toEqual([
      '0 秒',
      '1 分 0 秒',
      '1 分 48 秒',
    ]);
  });

  it('探しものの終わり方を、見つかった数と見つからなかった数に分ける', () => {
    const quests = { direct: 5, retried: 2, notOpened: 1, noResults: 2 };
    expect(questTotals(quests)).toEqual({ found: 7, unfound: 3, all: 10 });
  });

  it('言葉を記録しない設定では、すぐ見つかった分と探し直して見つかった分をまとめる', () => {
    const quests = { direct: 5, retried: 2, notOpened: 1, noResults: 2 };
    const unfound = [
      ['notOpened', 1],
      ['noResults', 2],
    ];
    expect(questRows(quests, true)).toEqual([['direct', 5], ['retried', 2], ...unfound]);
    expect(questRows(quests, false)).toEqual([['found', 7], ...unfound]);
  });
});

describe('書く人の使い方', () => {
  it('確認を開いたノートのうち公開まで進んだ数と、3 人以上に読まれたノートの数を数える', () => {
    const followed = {
      ...{ from: '2026-11-17', to: '2026-12-14', notes: 12 },
      checks: { direct: 7, reopened: 2, unpublished: 1 },
      readers: [
        { min: 0, max: 0, notes: 1 },
        { min: 1, max: 2, notes: 2 },
        { min: 3, max: 9, notes: 4 },
        { min: 10, max: null, notes: 5 },
      ],
      reactions: { days: [], none: 12 },
    };
    expect(checkTotals(followed.checks)).toEqual({ published: 9, all: 10 });
    expect(notesReadBy(3, followed)).toBe(9);
  });
});

it('1 記事あたり平均より読まれ、書いた人が 3 人までのタグを、1 記事あたりの多い順に選ぶ', () => {
  const tag = (name: string, reads: number, notes: number, writers: number) => ({
    ...{ tag: name, reads, notes, writers, averageSeconds: null },
  });
  const content = {
    ...{ from: '2026-11-24', to: '2026-12-21', published: 20, readNotes: 15, reads: 60 },
    ...{ likes: 0, averageSeconds: null, notes: { total: 0, items: [] } },
    tags: {
      total: 4,
      items: [
        tag('平均と同じ', 30, 10, 1),
        tag('書く人が多い', 20, 4, 4),
        tag('経費', 16, 4, 3),
        tag('契約', 5, 1, 1),
      ],
    },
  };
  expect(tagsToGrow(content).map((t) => [t.tag, t.perNote])).toEqual([
    ['契約', 5],
    ['経費', 4],
  ]);
});

it('タグの表は、選んだ列の多い順に並べる。同じ値は読まれた数の多い順で、値のないタグは最後', () => {
  const theme = (tag: string, reads: number, change: number | null) => ({
    ...{ tag, reads, change },
    ...{ notes: 1, writers: 1, perNote: reads, averageSeconds: null, trend: [] },
  });
  const themes = [
    theme('なし・少', 1, null),
    theme('減った', 9, -2),
    theme('なし・多', 5, null),
    theme('増えた・少', 3, 4),
    theme('増えた・多', 7, 4),
  ];
  expect(sortThemes(themes, 'change').map((t) => t.tag)).toEqual([
    '増えた・多',
    '増えた・少',
    '減った',
    'なし・多',
    'なし・少',
  ]);
  expect(sortThemes(themes, 'reads').map((t) => t.reads)).toEqual([9, 7, 5, 3, 1]);
});

describe('ほかの期間と比べられない理由', () => {
  const period = { from: '2026-09-01', complete: false };

  it('はじめのほうの記録が残っていない期間を、まだ途中の期間と分ける', () => {
    expect(partialReason(period, '2026-09-27')).toBe('recordsMissing');
    expect(partialReason(period, '2026-09-01')).toBe('ongoing');
  });

  it('比べられる期間には、理由がない', () => {
    expect(partialReason({ ...period, complete: true }, '2026-08-01')).toBeUndefined();
  });
});
