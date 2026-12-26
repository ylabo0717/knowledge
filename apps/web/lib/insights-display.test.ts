import { describe, expect, it } from 'vitest';
import { wordsIn } from '../i18n/testing';
import {
  type ContributionCell,
  contributionGraph,
  contributionLegend,
  formatCount,
  insightSummary,
  monthRows,
  rankedNotes,
} from './insights-display';

const graphOf = (
  contributions: Parameters<typeof contributionGraph>[0],
  range: Parameters<typeof contributionGraph>[1],
) => contributionGraph(contributions, range, wordsIn('ContributionGraph'), 'ja');
const rowsOf = (months: Parameters<typeof monthRows>[0]) =>
  monthRows(months, wordsIn('MonthRow'), 'ja');

/** API の contributionPeriod と同じく、to（日本時間の今日）を含む 365 日 */
function period(to: string) {
  const from = new Date(Date.parse(`${to}T00:00:00Z`) - 364 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  return { from, to };
}

/** 期間の中のマス（数の入ったマス）だけを、古い順に */
function inRange(cells: ContributionCell[]) {
  return cells.filter((cell) => cell.count !== null);
}

describe('contributionGraph', () => {
  it('今日を含む 365 日を、日曜から土曜までの週に並べる。今日が土曜なら、最初の週は土曜の 1 日だけ', () => {
    // 2026-11-28 は土曜。365 日目は 2025-11-29（土曜）
    const { weeks } = graphOf([], period('2026-11-28'));
    expect(weeks).toHaveLength(53);
    for (const week of weeks) expect(week.days).toHaveLength(7);
    expect(weeks[0]?.days.map((cell) => [cell.day, cell.count])).toEqual([
      ['2025-11-23', null],
      ['2025-11-24', null],
      ['2025-11-25', null],
      ['2025-11-26', null],
      ['2025-11-27', null],
      ['2025-11-28', null],
      ['2025-11-29', 0],
    ]);
    expect(weeks.at(-1)?.days.map((cell) => cell.day)).toEqual([
      '2026-11-22',
      '2026-11-23',
      '2026-11-24',
      '2026-11-25',
      '2026-11-26',
      '2026-11-27',
      '2026-11-28',
    ]);
    const days = inRange(weeks.flatMap((week) => week.days));
    expect(days).toHaveLength(365);
    expect(days.at(-1)?.day).toBe('2026-11-28');
  });

  it('今日が週の途中なら、最後の週の今日より後は期間の外', () => {
    // 2026-11-25 は水曜。365 日目は 2025-11-26（水曜）
    const { weeks } = graphOf([], period('2026-11-25'));
    expect(weeks).toHaveLength(53);
    expect(weeks[0]?.days.map((cell) => cell.count)).toEqual([null, null, null, 0, 0, 0, 0]);
    expect(weeks.at(-1)?.days.map((cell) => [cell.day, cell.count])).toEqual([
      ['2026-11-22', 0],
      ['2026-11-23', 0],
      ['2026-11-24', 0],
      ['2026-11-25', 0],
      ['2026-11-26', null],
      ['2026-11-27', null],
      ['2026-11-28', null],
    ]);
    expect(inRange(weeks.flatMap((week) => week.days)).at(-1)?.day).toBe('2026-11-25');
  });

  it('API が返さなかった日は 0 回。マスの説明は日付と回数で、合計は期間の中の回数を足したもの', () => {
    const graph = graphOf(
      [
        { day: '2025-11-29', count: 2 },
        { day: '2026-11-28', count: 3 },
      ],
      period('2026-11-28'),
    );
    const days = inRange(graph.weeks.flatMap((week) => week.days));
    expect(days[0]).toMatchObject({ day: '2025-11-29', count: 2, label: '2025/11/29: 2 回' });
    expect(days[1]).toMatchObject({ day: '2025-11-30', count: 0, label: '2025/11/30: 0 回' });
    expect(days.at(-1)).toMatchObject({ day: '2026-11-28', count: 3, label: '2026/11/28: 3 回' });
    expect(graph.total).toBe(5);
  });

  it('期間の外の日（365 日より前、今日より後）は、マスにも合計にも入れない', () => {
    const graph = graphOf(
      [
        { day: '2025-11-28', count: 4 },
        { day: '2026-11-28', count: 1 },
        { day: '2026-11-29', count: 7 },
      ],
      period('2026-11-28'),
    );
    expect(graph.total).toBe(1);
    const cells = graph.weeks.flatMap((week) => week.days);
    expect(cells.find((cell) => cell.day === '2025-11-28')?.count).toBeNull();
  });

  it('色の濃さは回数で 5 段階。0 回、1 回、2〜3 回、4〜5 回、6 回以上', () => {
    const counts = [0, 1, 2, 3, 4, 5, 6, 40];
    const graph = graphOf(
      counts.map((count, i) => ({ day: `2026-11-${String(21 + i).padStart(2, '0')}`, count })),
      period('2026-11-28'),
    );
    const days = inRange(graph.weeks.flatMap((week) => week.days)).slice(-counts.length);
    expect(days.map((cell) => [cell.count, cell.level])).toEqual([
      [0, 0],
      [1, 1],
      [2, 2],
      [3, 2],
      [4, 3],
      [5, 3],
      [6, 4],
      [40, 4],
    ]);
    expect(
      contributionLegend.map(({ level }) => [
        level,
        wordsIn('ContributionGraph')(`legend.${level}`),
      ]),
    ).toEqual([
      [0, '0 回'],
      [1, '1 回'],
      [2, '2〜3 回'],
      [3, '4〜5 回'],
      [4, '6 回以上'],
    ]);
  });

  it('月の 1 日を含む週に、その月の名前を付ける', () => {
    const { weeks } = graphOf([], period('2026-11-28'));
    // 最初の週（2025-11-29 の 1 日だけ）は 1 日を含まない
    expect(weeks[0]?.month).toBeNull();
    // 2025-12-01 は月曜なので、2025-11-30 から始まる 2 つ目の週
    expect(weeks[1]?.month).toBe('12月');
    expect(weeks.flatMap((week) => (week.month === null ? [] : [week.month]))).toEqual([
      '12月',
      '1月',
      '2月',
      '3月',
      '4月',
      '5月',
      '6月',
      '7月',
      '8月',
      '9月',
      '10月',
      '11月',
    ]);
  });

  it('期間の外にある 1 日には、月の名前を付けない', () => {
    // 今日が 2026-11-30（月曜）なら、最後の週の 2026-12-01（火曜）は明日で期間の外。最初の日は 2025-12-01（月曜）
    const endOfMonth = graphOf([], period('2026-11-30')).weeks;
    expect(endOfMonth[0]?.month).toBe('12月');
    expect(endOfMonth.at(-1)?.month).toBeNull();
    // 今日が 2026-12-02（水曜）なら、最初の日は 2025-12-03 で、同じ週の 2025-12-01 は期間の外
    const startOfMonth = graphOf([], period('2026-12-02')).weeks;
    expect(startOfMonth[0]?.month).toBeNull();
    expect(startOfMonth.at(-1)?.month).toBe('12月');
  });
});

describe('monthRows', () => {
  const months = [
    { month: '2025-12', readers: 0, aiReferences: 0 },
    { month: '2026-10', readers: 8, aiReferences: 1 },
    { month: '2026-11', readers: 2, aiReferences: 4 },
  ];

  it('月の名前を付け、最後の月（今月）に「今月」と書く', () => {
    expect(rowsOf(months).map((row) => row.label)).toEqual([
      '2025年12月',
      '2026年10月',
      '2026年11月（今月）',
    ]);
  });

  it('棒の長さは、それぞれの数の 12 か月の最大を 100 とした割合', () => {
    expect(
      rowsOf(months).map(({ readers, readersPercent, aiReferences, aiReferencesPercent }) => [
        readers,
        readersPercent,
        aiReferences,
        aiReferencesPercent,
      ]),
    ).toEqual([
      [0, 0, 0, 0],
      [8, 100, 1, 25],
      [2, 25, 4, 100],
    ]);
  });

  it('どの月も 0 なら、棒はどれも 0', () => {
    const rows = rowsOf([
      { month: '2026-10', readers: 0, aiReferences: 0 },
      { month: '2026-11', readers: 0, aiReferences: 0 },
    ]);
    expect(rows.map((row) => [row.readersPercent, row.aiReferencesPercent])).toEqual([
      [0, 0],
      [0, 0],
    ]);
  });
});

describe('insightSummary', () => {
  it('今月（最後の月）の読者数と AI 参照回数、公開したノートの数、いいねの合計を出す', () => {
    expect(
      insightSummary({
        months: [
          { readers: 8, aiReferences: 1 },
          { readers: 3, aiReferences: 5 },
        ],
        notes: [{ likeCount: 2 }, { likeCount: 0 }, { likeCount: 4 }],
      }),
    ).toEqual({ readersThisMonth: 3, aiReferencesThisMonth: 5, notes: 3, likes: 6 });
  });

  it('月もノートもなければ、どれも 0', () => {
    expect(insightSummary({ months: [], notes: [] })).toEqual({
      readersThisMonth: 0,
      aiReferencesThisMonth: 0,
      notes: 0,
      likes: 0,
    });
  });
});

describe('rankedNotes', () => {
  const note = (id: string, readers: number, aiReferences = 0) => ({ id, readers, aiReferences });
  const ids = (notes: { id: string }[]) => notes.map(({ id }) => id).join('');

  it('読者数、AI 参照回数の多い順に並べ、同じなら元の順のまま', () => {
    const { top, rest } = rankedNotes([note('a', 0), note('b', 3), note('c', 0, 5), note('d', 0)]);
    expect(ids(top)).toBe('bcad');
    expect(rest).toEqual([]);
  });

  it('11 本目からは残りに分ける', () => {
    const { top, rest } = rankedNotes([...'abcdefghijkl'].map((id, i) => note(id, i)));
    expect(ids(top)).toBe('lkjihgfedc');
    expect(ids(rest)).toBe('ba');
  });
});

describe('formatCount', () => {
  it('3 桁ごとに区切る', () => {
    expect(formatCount(0)).toBe('0');
    expect(formatCount(1234567)).toBe('1,234,567');
  });
});

it('英語の画面では、月と日付を英語の書き方で出す', () => {
  const { weeks } = contributionGraph(
    [{ day: '2026-11-28', count: 3 }],
    period('2026-11-28'),
    wordsIn('ContributionGraph', 'en'),
    'en',
  );
  const month = (day: string) => weeks.find((week) => week.days.some((d) => d.day === day))?.month;
  expect(month('2026-11-01')).toBe('Nov');
  expect(weeks.at(-1)?.days.at(-1)).toMatchObject({ label: 'Nov 28, 2026: 3 times' });
  const months = ['2026-11-01', '2026-12-01'].map((m) => ({
    month: m,
    readers: 1,
    aiReferences: 0,
  }));
  expect(monthRows(months, wordsIn('MonthRow', 'en'), 'en').map((row) => row.label)).toEqual([
    'November 2026',
    'December 2026 (this month)',
  ]);
});
