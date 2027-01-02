import { describe, expect, it } from 'vitest';
import type { Viewer } from '../domain/note.js';
import { type TagNameCount, tagKey, tagOf } from '../domain/tag.js';
import { type DayRange, inBin } from '../domain/usage-stats.js';
import type { ActiveDay, Registration, UsageStatsRepository } from '../ports/index.js';
import { memorySiteSettings } from './memory-site-settings.js';
import {
  getUsageDistribution,
  getUsageRetention,
  getUsageSeries,
  rollupUsage,
} from './usage-stats.js';

/** 日本時間の 2026-12-22（火）の 0 時 30 分。UTC ではまだ 21 日 */
const now = new Date('2026-12-22T00:30:00+09:00');
const admin: Viewer = { kind: 'session', userId: 'admin', role: 'admin' };

const unused = async (): Promise<never> => {
  throw new Error('このテストでは使わない');
};

/** 渡したものを返し、受け取った引数を覚えておく接続口 */
function setup(answers: Partial<UsageStatsRepository> = {}, tags: TagNameCount[] = []) {
  const stats: UsageStatsRepository = {
    rollup: unused,
    deleteActiveDaysBefore: unused,
    activeRange: async () => ({ from: '2026-01-05', to: '2026-12-22' }),
    firstEventDay: unused,
    firstSharedDay: async () => null,
    activeUsers: unused,
    publishers: unused,
    overlaps: unused,
    questCounts: unused,
    searches: unused,
    viewingSeconds: unused,
    stumbles: unused,
    featureDays: unused,
    publishChecks: unused,
    publishedNotes: unused,
    totals: unused,
    entrances: async () => [],
    registrations: unused,
    activeDays: async () => [],
    activeMonths: async () => [],
    publishedMonths: async () => [],
    content: unused,
    readCounts: unused,
    tally: unused,
    stumbled: unused,
    firstReactions: async () => new Map(),
    actors: unused,
    visitors: unused,
    visitCounts: unused,
    firstVisitDay: unused,
    ...answers,
  };
  return {
    stats,
    siteSettings: memorySiteSettings(),
    clock: { now: () => now },
    notes: { countTags: async () => tags },
  };
}

const joined = (userId: string, day: string, disabled = false): Registration => ({
  userId,
  day,
  disabled,
});

describe('rollupUsage', () => {
  async function rolledUp(active: DayRange | null, firstEventDay: string | null) {
    const ranges: DayRange[] = [];
    await rollupUsage(
      setup({
        activeRange: async () => active,
        firstEventDay: async () => firstEventDay,
        rollup: async (range) => {
          ranges.push(range);
        },
      }),
    );
    return ranges;
  }

  it('日本時間の昨日と今日を作り直す', async () => {
    expect(await rolledUp({ from: '2026-01-05', to: '2026-12-22' }, '2026-01-05')).toEqual([
      { from: '2026-12-21', to: '2026-12-22' },
    ]);
  });

  it('止まっていたら、最後に集計した日から作り直す', async () => {
    expect(await rolledUp({ from: '2026-01-05', to: '2026-12-10' }, '2026-01-05')).toEqual([
      { from: '2026-12-10', to: '2026-12-22' },
    ]);
  });

  it('まだ一度も集計していなければ、記録を始めた日から作る。記録もなければ昨日から', async () => {
    expect(await rolledUp(null, '2026-11-30')).toEqual([{ from: '2026-11-30', to: '2026-12-22' }]);
    expect(await rolledUp(null, null)).toEqual([{ from: '2026-12-21', to: '2026-12-22' }]);
  });
});

describe('管理者でない人', () => {
  it.each<[string, Viewer]>([
    ['一般の人', { kind: 'session', userId: 'member', role: 'member' }],
    [
      '管理者のトークン',
      { kind: 'token', userId: 'admin', tokenId: 'token', scopes: ['notes:read'] } as Viewer,
    ],
  ])('%s には、どの統計も返さない', async (_, viewer) => {
    const deps = setup();
    const query = { metric: 'active_users', unit: 'week', from: '2026-12-01', to: '2026-12-22' };
    expect(await getUsageSeries(deps, viewer, query as never)).toBe('forbidden');
    expect(await getUsageDistribution(deps, viewer, {})).toBe('forbidden');
    expect(await getUsageRetention(deps, viewer)).toBe('forbidden');
  });
});

describe('getUsageSeries', () => {
  it('使った人を期間ごとに返す。使った人のいない期間は 0 で埋め、途中の期間には印を付ける', async () => {
    const asked: unknown[] = [];
    const deps = setup({
      activeUsers: async (...args) => {
        asked.push(args);
        return new Map([
          ['2026-12-07', { continuing: 4, returning: 2, first: 1 }],
          ['2026-12-21', { continuing: 1, returning: 0, first: 0 }],
        ]);
      },
    });
    const query = { metric: 'active_users', unit: 'week', to: '2027-03-01' } as const;
    expect(await getUsageSeries(deps, admin, { ...query, from: '2026-12-09' })).toEqual({
      metric: 'active_users',
      unit: 'week',
      recordedSince: '2026-01-05',
      previousTo: '2026-12-06',
      nextTo: null,
      points: [
        {
          from: '2026-12-07',
          to: '2026-12-13',
          complete: true,
          recordsMissing: false,
          users: 7,
          continuing: 4,
          returning: 2,
          first: 1,
        },
        {
          from: '2026-12-14',
          to: '2026-12-20',
          complete: true,
          recordsMissing: false,
          users: 0,
          continuing: 0,
          returning: 0,
          first: 0,
        },
        {
          from: '2026-12-21',
          to: '2026-12-27',
          complete: false,
          recordsMissing: false,
          users: 1,
          continuing: 1,
          returning: 0,
          first: 0,
        },
      ],
    });
    expect(asked).toEqual([['week', { from: '2026-12-07', to: '2026-12-27' }]]);
  });

  it.each([
    ['週は 12 週ずつ', '2026-01-05', 'week', '2026-10-04', '2026-07-12', '2026-12-27'],
    [
      '記録の始まりで切れて 5 週しか並ばなくても、次は 12 週',
      '2026-09-02',
      'week',
      '2026-10-04',
      null,
      '2026-12-27',
    ],
    [
      'うるう日をまたいでも、月は飛ばない',
      '2020-01-05',
      'month',
      '2024-02-10',
      '2023-02-28',
      '2025-02-28',
    ],
    ['途中の期間を含めば、次はない', '2026-01-05', 'day', undefined, '2026-11-24', null],
    ['年はいつも全期間なので、前も次もない', '2020-01-05', 'year', '2024-02-10', null, null],
  ] as const)('%s', async (_, from, unit, to, previousTo, nextTo) => {
    const deps = setup({
      activeRange: async () => ({ from, to: '2026-12-22' }),
      activeUsers: async () => new Map(),
    });
    const series = await getUsageSeries(deps, admin, { metric: 'active_users', unit, to });
    expect(series).toMatchObject({ previousTo, nextTo });
  });

  it('続きの to で読むと、期間が抜けも重なりもしない', async () => {
    const deps = setup({
      activeRange: async () => ({ from: '2020-01-05', to: '2026-12-22' }),
      activeUsers: async () => new Map(),
    });
    const read = async (to: string) => {
      const series = await getUsageSeries(deps, admin, {
        metric: 'active_users',
        unit: 'month',
        to,
      });
      if (series === 'forbidden') throw new Error('管理者なのに断られた');
      return series;
    };
    const leap = await read('2024-02-10');
    const next = await read(leap.nextTo ?? '');
    expect([leap.points.at(-1)?.from, next.points[0]?.from]).toEqual(['2024-02-01', '2024-03-01']);
    expect(next.previousTo).toBe('2024-02-29');
  });

  it('記録を始める前の期間は返さない。記録がなければ、期間は空', async () => {
    const query = { metric: 'active_users', unit: 'month', to: '2026-02-01' } as const;
    const deps = setup({ activeUsers: async () => new Map() });
    const series = await getUsageSeries(deps, admin, { ...query, from: '2020-01-01' });
    expect(series).toMatchObject({ points: [{ from: '2026-01-01' }, { from: '2026-02-01' }] });
    expect(await getUsageSeries(deps, admin, { ...query, from: '2026-03-01' })).toMatchObject({
      points: [],
    });

    const empty = setup({ activeRange: async () => null });
    expect(await getUsageSeries(empty, admin, { ...query, from: '2020-01-01' })).toMatchObject({
      recordedSince: null,
      points: [],
    });
  });

  it.each([
    ['reads', null, '2026-08-20', '2026-08-01'],
    ['likes', '2026-10-05', '2026-08-20', '2026-08-01'],
    ['well_read_notes', '2026-08-20', '2026-10-05', '2026-08-01'],
    // 「使った日」から数えるものは、記録の始まりより前を 0 と言わない
    ['readers', '2026-10-05', '2026-08-20', '2026-10-01'],
    ['published_notes', '2026-10-05', '2026-08-20', '2026-10-01'],
  ] as const)(
    '%s は、使った日の記録が %s から、初めて見せた日が %s なら、%s の月から返す',
    async (metric, active, shared, from) => {
      const deps = setup({
        activeRange: async () => active && { from: active, to: '2026-12-22' },
        firstSharedDay: async () => shared,
        readCounts: async () => new Map(),
        tally: async () => new Map(),
      });
      const query = { metric, unit: 'month', from: '2026-01-01' } as const;
      const series = await getUsageSeries(deps, admin, query);
      expect(series).toMatchObject({
        recordedSince: from === '2026-08-01' ? '2026-08-20' : '2026-10-05',
        points: expect.arrayContaining([expect.objectContaining({ from, recordsMissing: true })]),
      });
      if (series !== 'forbidden') expect(series.points[0]?.from).toBe(from);
    },
  );

  it('はじめのほうの記録が残っていない期間は、終わっていても complete にしない', async () => {
    const deps = setup({
      activeRange: async () => ({ from: '2026-09-27', to: '2026-12-22' }),
      activeUsers: async () => new Map(),
    });
    const series = await getUsageSeries(deps, admin, { metric: 'active_users', unit: 'month' });
    expect(series).toMatchObject({
      points: [
        { from: '2026-09-01', complete: false, recordsMissing: true },
        { from: '2026-10-01', complete: true, recordsMissing: false },
        { from: '2026-11-01', complete: true },
        { from: '2026-12-01', complete: false, recordsMissing: false },
      ],
    });
  });

  it.each([
    ['day', '2026-11-25', 28],
    ['week', '2026-10-05', 12],
    ['month', '2026-01-01', 12],
    ['fiscal_year', '2025-04-01', 2],
    ['year', '2026-01-01', 1],
  ] as const)('期間を省けば、%s では %s から今日まで', async (unit, from, count) => {
    const deps = setup({ activeUsers: async () => new Map() });
    const series = await getUsageSeries(deps, admin, { metric: 'active_users', unit });
    if (series === 'forbidden') throw new Error('管理者なのに断られた');
    expect(series.points[0]?.from).toBe(from);
    expect(series.points).toHaveLength(count);
    expect(series.points.at(-1)?.complete).toBe(false);
  });

  it('頻度は、期間の終わり（途中なら昨日）までの 28 日で割る。記録が 28 日に足りない期間は null', async () => {
    const asked: string[][] = [];
    const deps = setup({
      overlaps: async (days) => {
        asked.push(days);
        // 10 人が 4 週のうち平均 2 週、平日の 20 日のうち平均 5 日使った
        const overlap = { users: 10, userWeeks: 20, weekdayUsers: 8, weekdayUserDays: 40 };
        return new Map([['2026-12-21', overlap]]);
      },
    });
    const series = await getUsageSeries(deps, admin, {
      metric: 'frequency',
      unit: 'month',
      from: '2026-01-01',
      to: '2026-12-22',
    });
    if (series === 'forbidden') throw new Error('管理者なのに断られた');
    // 1 月の終わりまでの 28 日は 1-04 からで、記録を始めた 1-05 より前にかかる
    expect(asked[0]?.[0]).toBe('2026-02-28');
    expect(series.points[0]).toMatchObject({
      ...{ complete: false, recordsMissing: true },
      ...{ weekly: null, daily: null },
    });
    // 使った人がいない期間
    expect(series.points[1]).toMatchObject({ weekly: null, daily: null });
    expect(series.points.at(-1)).toMatchObject({
      ...{ complete: false, recordsMissing: false },
      ...{ weekly: 0.5, daily: 0.25 },
    });
  });

  it('頻度は、期間の初めの記録がなくても、数える 28 日の記録があれば、記録が欠けているとしない', async () => {
    const deps = setup({
      activeRange: async () => ({ from: '2026-09-02', to: '2026-12-22' }),
      overlaps: async () => new Map(),
    });
    const points = async (unit: 'month' | 'year') => {
      const series = await getUsageSeries(deps, admin, { metric: 'frequency', unit });
      if (series === 'forbidden') throw new Error('管理者なのに断られた');
      return series.points;
    };
    // 9 月の終わりまでの 28 日は、記録が始まった 9-02 のあとの 9-03 から
    expect((await points('month'))[0]).toMatchObject({
      ...{ from: '2026-09-01', complete: true, recordsMissing: false },
    });
    expect((await points('year'))[0]).toMatchObject({
      ...{ from: '2026-01-01', complete: false, recordsMissing: false },
    });
  });

  it('頻度は、期間が終わっていてはじめから記録があっても、数える 28 日が記録より前にかかれば、記録が欠けているとする', async () => {
    // 記録は 2026-01-05（月曜）から
    const deps = setup({ overlaps: async () => new Map() });
    const series = await getUsageSeries(deps, admin, {
      ...{ metric: 'frequency', unit: 'week' },
      ...{ from: '2026-01-05', to: '2026-02-01' },
    });
    expect(series).toMatchObject({
      points: [
        { from: '2026-01-05', complete: false, recordsMissing: true, weekly: null },
        { from: '2026-01-12', complete: false, recordsMissing: true },
        { from: '2026-01-19', complete: false, recordsMissing: true },
        // 4 週目の終わりまでで、ちょうど 28 日になる
        { from: '2026-01-26', complete: true, recordsMissing: false },
      ],
    });
  });
});

describe('getUsageDistribution', () => {
  const total = (userId: string, days: number, reads = 0, published = 0) => ({
    userId,
    days,
    reads,
    published,
    quests: 0,
    found: 0,
  });

  it('昨日までの 1 年に使った日数ごとに、登録から 1 年たった人とたたない人を分けて数える。無効な人は数えない', async () => {
    const ranges: DayRange[] = [];
    const deps = setup({
      activeRange: async () => ({ from: '2024-04-01', to: '2026-12-22' }),
      registrations: async () => [
        joined('old', '2024-04-01'),
        joined('idle', '2025-12-22'),
        joined('new', '2025-12-23'),
        joined('left', '2024-04-01', true),
        joined('today', '2026-12-22'),
      ],
      totals: async (range) => {
        ranges.push(range);
        return [total('old', 200), total('new', 2), total('left', 3), total('today', 1)];
      },
    });
    const distribution = await getUsageDistribution(deps, admin, {});
    if (distribution === 'forbidden') throw new Error('管理者なのに断られた');
    const { people, daysUsed } = distribution;
    expect(people).toBe(3);
    expect(daysUsed).toMatchObject({ from: '2025-12-22', to: '2026-12-21' });
    expect(ranges[0]).toEqual({ from: '2025-12-22', to: '2026-12-21' });
    const binOf = (days: number) => daysUsed.bins.find((bin) => inBin(bin, days));
    expect(binOf(0)).toMatchObject({ registeredBefore: 1, registeredWithin: 0 });
    expect(binOf(2)).toMatchObject({ registeredBefore: 0, registeredWithin: 1 });
    expect(binOf(200)).toMatchObject({ registeredBefore: 1, registeredWithin: 0 });
    expect(daysUsed.bins.reduce((n, b) => n + b.registeredBefore + b.registeredWithin, 0)).toBe(3);
  });

  it('記録が 1 年に足りなければ、記録を始めた日から数える', async () => {
    const deps = setup({ registrations: async () => [], totals: async () => [] });
    expect(await getUsageDistribution(deps, admin, { to: '2026-06-30' })).toMatchObject({
      recordedSince: '2026-01-05',
      daysUsed: { from: '2026-01-05', to: '2026-06-30' },
      recent: { from: '2026-06-03', to: '2026-06-30' },
    });
    // 今日はまだ途中なので、昨日までにする
    expect(await getUsageDistribution(deps, admin, { to: '2026-12-22' })).toMatchObject({
      recent: { from: '2026-11-24', to: '2026-12-21' },
    });
  });

  it('from を渡すと、読んだ回数・公開した数・使った日数での分け方をその期間で数え、使った日数の分布だけは 1 年のまま', async () => {
    const ranges: DayRange[] = [];
    const deps = setup({
      registrations: async () => [joined('alice', '2026-01-05')],
      totals: async (range) => {
        ranges.push(range);
        return range.from === '2026-12-15'
          ? [total('alice', 4, 1, 2)]
          : [total('alice', 200, 300, 60)];
      },
    });
    expect(await getUsageDistribution(deps, admin, { from: '2026-12-15' })).toMatchObject({
      daysUsed: { from: '2026-01-05', to: '2026-12-21' },
      reads: { from: '2026-12-15', to: '2026-12-21', topTenth: 1 },
      published: { from: '2026-12-15', to: '2026-12-21' },
      recent: {
        from: '2026-12-15',
        to: '2026-12-21',
        segments: [
          { group: 'often', min: 4, people: 1, reads: 1 },
          { group: 'weekly', min: 1, max: 3, people: 0 },
          { group: 'never', people: 0 },
        ],
      },
    });
    expect(ranges).toHaveLength(2);
    // 記録より前と、終わりより後の from は、数えられる範囲に収める
    expect(await getUsageDistribution(deps, admin, { from: '2025-01-01' })).toMatchObject({
      recent: { from: '2026-01-05', to: '2026-12-21' },
    });
    expect(
      await getUsageDistribution(deps, admin, { from: '2026-12-30', to: '2026-12-01' }),
    ).toMatchObject({ recent: { from: '2026-12-01', to: '2026-12-01' } });
  });

  it('1 年に読んだ回数ごとの人数と、多く読む 1 割の人が占める割合を返す', async () => {
    const ids = Array.from({ length: 11 }, (_, i) => `p${i}`);
    const deps = setup({
      registrations: async () => ids.map((userId) => joined(userId, '2026-01-05')),
      totals: async () => [
        total('p0', 9, 200),
        total('p1', 9, 100),
        total('p2', 9, 100),
        total('利用を終了した人', 9, 999),
      ],
    });
    // 11 人の 1 割は、切り上げて 2 人
    expect(await getUsageDistribution(deps, admin, {})).toMatchObject({
      reads: {
        from: '2026-01-05',
        to: '2026-12-21',
        bins: [
          { min: 0, people: 8 },
          { min: 1, people: 0 },
          { min: 2, people: 0 },
          { min: 10, people: 0 },
          { min: 50, people: 2 },
          { min: 200, people: 1 },
        ],
        topTenth: 0.75,
      },
    });
    const nobody = setup({ registrations: async () => [], totals: async () => [] });
    expect(await getUsageDistribution(nobody, admin, {})).toMatchObject({
      reads: { topTenth: null },
    });
  });

  it('公開したノートの数ごとの人数と、公開した人のうち多く書く 1 割の人が占める割合を返す', async () => {
    const deps = setup({
      registrations: async () =>
        Array.from({ length: 100 }, (_, i) => joined(`u${i}`, '2026-01-05')),
      // 11 人が公開した。1 割は切り上げて 2 人
      totals: async () =>
        Array.from({ length: 11 }, (_, i) => ({
          ...total(`u${i}`, 1),
          published: i === 0 ? 60 : i === 1 ? 12 : 2,
        })),
    });
    expect(await getUsageDistribution(deps, admin, {})).toMatchObject({
      published: {
        from: '2026-01-05',
        to: '2026-12-21',
        bins: [
          { min: 0, people: 89 },
          { min: 1, people: 0 },
          { min: 2, people: 9 },
          { min: 5, people: 0 },
          { min: 12, people: 1 },
          { min: 50, people: 1 },
        ],
        topTenth: 0.8,
      },
    });
    const nobody = setup({ registrations: async () => [], totals: async () => [] });
    expect(await getUsageDistribution(nobody, admin, {})).toMatchObject({
      published: { topTenth: null },
    });
  });

  it('期間ごとの、公開した人の数を返す', async () => {
    const deps = setup({
      publishers: async () => new Map([['2026-12-14', { continuing: 2, returning: 1, first: 3 }]]),
    });
    const query = { metric: 'publishers', unit: 'week', from: '2026-12-14' } as const;
    expect(await getUsageSeries(deps, admin, query)).toMatchObject({
      metric: 'publishers',
      points: [
        { from: '2026-12-14', complete: true, users: 6, continuing: 2, returning: 1, first: 3 },
        { from: '2026-12-21', complete: false, users: 0 },
      ],
    });
  });

  it('期間ごとの、記事とタグが読まれた数を返す。タグは一覧と同じ表記にし、読まれなかった期間は 0', async () => {
    const tags = [
      { key: tagKey('llm'), reads: 3 },
      { key: tagKey('社内'), reads: 1 },
    ];
    const deps = setup(
      { readCounts: async () => new Map([['2026-12-14', { reads: 5, notes: 2, tags }]]) },
      [{ ...tagOf('LLM'), count: 3 }],
    );
    const query = { metric: 'reads', unit: 'week', from: '2026-12-14' } as const;
    expect(await getUsageSeries(deps, admin, query)).toMatchObject({
      metric: 'reads',
      points: [
        {
          from: '2026-12-14',
          complete: true,
          recordsMissing: false,
          reads: 5,
          notes: 2,
          tags: [
            { tag: 'LLM', reads: 3 },
            { tag: '社内', reads: 1 },
          ],
        },
        { from: '2026-12-21', complete: false, reads: 0, notes: 0, tags: [] },
      ],
    });
  });

  it('読まれた数の推移でも、タグの表記は、集計が終わるのを待たずに読み始める', async () => {
    const order: string[] = [];
    const deps = setup({
      readCounts: async () => {
        await Promise.resolve();
        order.push('集計が終わった');
        return new Map();
      },
    });
    deps.notes.countTags = async () => {
      order.push('表記を読み始めた');
      return [];
    };
    await getUsageSeries(deps, admin, { metric: 'reads', unit: 'week' });
    expect(order).toEqual(['表記を読み始めた', '集計が終わった']);
  });

  it('読むときにつまずいた人を、期間ごとに 1 人と数える。書くときと管理者の操作は数えない', async () => {
    const at = (period: string, userId: string, operation: string | null, code = 'FORBIDDEN') => ({
      ...{ period, userId, operation, code },
    });
    const deps = setup({
      stumbled: async () => [
        at('2026-12-14', 'a', 'comments.create'),
        at('2026-12-14', 'a', 'likes.set'),
        at('2026-12-14', 'b', 'comments.create'),
        at('2026-12-14', 'c', null, 'FILE_TOO_LARGE'),
        at('2026-12-14', 'd', 'admin.users.list'),
      ],
    });
    const query = { metric: 'stumbled_readers', unit: 'week', from: '2026-12-14' } as const;
    expect(await getUsageSeries(deps, admin, query)).toMatchObject({
      points: [
        { from: '2026-12-14', value: 2, of: null },
        { from: '2026-12-21', value: 0, of: null },
      ],
    });
  });

  it('期間ごとの探しものの数を返す。なかった期間は 0', async () => {
    const deps = setup({
      questCounts: async () => new Map([['2026-12-14', { quests: 4, found: 3 }]]),
    });
    const query = { metric: 'quests', unit: 'week', from: '2026-12-14' } as const;
    expect(await getUsageSeries(deps, admin, query)).toMatchObject({
      metric: 'quests',
      points: [
        { from: '2026-12-14', complete: true, quests: 4, found: 3 },
        { from: '2026-12-21', complete: false, quests: 0, found: 0 },
      ],
    });
  });

  it('開いた回数は、きっかけを記録し始めた期間から、きっかけごとに返す。記録のない期間は 0 で埋める', async () => {
    const query = { metric: 'visits', unit: 'week', from: '2026-11-30' } as const;
    const deps = setup({
      firstVisitDay: async () => '2026-12-09',
      visitCounts: async () => new Map([['2026-12-07', { direct: 5, mail: 2, link: 1 }]]),
    });
    expect(await getUsageSeries(deps, admin, query)).toMatchObject({
      metric: 'visits',
      recordedSince: '2026-12-09',
      points: [
        { from: '2026-12-07', complete: false, direct: 5, mail: 2, link: 1 },
        { from: '2026-12-14', complete: true, direct: 0, mail: 0, link: 0 },
        { from: '2026-12-21', complete: false, direct: 0, mail: 0, link: 0 },
      ],
    });
    const unrecorded = setup({ firstVisitDay: async () => null });
    expect(await getUsageSeries(unrecorded, admin, query)).toMatchObject({
      recordedSince: null,
      points: [],
    });
  });

  it('直近 28 日に使った日数で人を分け、読んだ数・公開した人・いちばん多い入口・新しい人を比べる', async () => {
    const deps = setup({
      registrations: async () => [
        joined('daily', '2026-01-05'),
        joined('some', '2026-09-22'),
        joined('few', '2026-09-23'),
        joined('none', '2026-12-01'),
      ],
      totals: async () => [
        { ...total('daily', 15, 30, 1), quests: 4, found: 3 },
        total('some', 3, 2),
        total('few', 1),
      ],
      entrances: async () => [
        { userId: 'daily', from: 'updates', count: 3 },
        { userId: 'some', from: 'search', count: 2 },
        { userId: 'some', from: 'updates', count: 3 },
        { userId: 'few', from: 'search', count: 2 },
      ],
    });
    const distribution = await getUsageDistribution(deps, admin, {});
    if (distribution === 'forbidden') throw new Error('管理者なのに断られた');
    const none = {
      people: 0,
      readers: 0,
      publishers: 0,
      reads: 0,
      quests: 0,
      found: 0,
      topEntrance: null,
      newcomers: 0,
    };
    expect(distribution.recent.segments).toEqual([
      {
        group: 'often',
        min: 15,
        max: null,
        people: 1,
        readers: 1,
        publishers: 1,
        reads: 30,
        quests: 4,
        found: 3,
        topEntrance: 'updates',
        newcomers: 0,
      },
      { group: 'weekly', min: 4, max: 14, ...none },
      {
        group: 'sometimes',
        min: 1,
        max: 3,
        people: 2,
        readers: 1,
        publishers: 0,
        reads: 2,
        quests: 0,
        found: 0,
        topEntrance: 'search',
        newcomers: 2,
      },
      { group: 'never', min: 0, max: 0, ...none, people: 1, newcomers: 1 },
    ]);
  });
});

describe('getUsageRetention', () => {
  const used = (userId: string, day: string, more: Partial<ActiveDay> = {}): ActiveDay => ({
    userId,
    day,
    reads: 0,
    published: 0,
    quests: 0,
    found: 0,
    ...more,
  });

  async function retention(answers: Partial<UsageStatsRepository>) {
    const result = await getUsageRetention(setup(answers), admin);
    if (result === 'forbidden') throw new Error('管理者なのに断られた');
    return result;
  }

  it('登録した月ごとに、そのあとの月にも使った人を数える。終わっていない月と、記録を始める前に登録した人は数えない', async () => {
    const { cohorts } = await retention({
      registrations: async () => [
        joined('before', '2026-01-04'),
        joined('a', '2026-04-10'),
        joined('b', '2026-10-01'),
        joined('c', '2026-10-31'),
        joined('late', '2026-11-01'),
      ],
      activeMonths: async () => [
        { userId: 'a', month: '2026-04-01' },
        { userId: 'a', month: '2026-06-01' },
        { userId: 'b', month: '2026-10-01' },
        { userId: 'b', month: '2026-11-01' },
        { userId: 'c', month: '2026-12-01' },
      ],
    });
    expect(cohorts).toEqual([
      { month: '2026-04-01', people: 1, returned: [0, 1, 0, 0, 0, 0] },
      // 1 か月後の 11 月は終わったが、12 月はまだ途中
      { month: '2026-10-01', people: 2, returned: [1] },
    ]);
  });

  it('はじめて公開した月ごとに、そのあとの月にも公開した人を数える', async () => {
    const { publishers } = await retention({
      registrations: async () => [],
      publishedMonths: async () => [
        // 記録の順によらず、いちばん古い月をはじめての月とする
        { userId: 'a', month: '2026-10-01' },
        { userId: 'a', month: '2026-08-01' },
        { userId: 'b', month: '2026-08-01' },
        { userId: 'b', month: '2026-12-01' },
        { userId: 'c', month: '2026-10-01' },
        // 翌月がまだ終わっていない月と、12 か月分より前の月
        { userId: 'd', month: '2026-11-01' },
        { userId: 'e', month: '2025-10-01' },
        { userId: 'e', month: '2026-08-01' },
      ],
    });
    expect(publishers).toEqual([
      { month: '2026-08-01', people: 2, returned: [0, 1, 0] },
      { month: '2026-10-01', people: 1, returned: [0] },
    ]);
  });

  it('登録から 8 週たった人が、1〜8 週後の週にも使ったかを数える', async () => {
    const asked: string[][] = [];
    const { weekly } = await retention({
      registrations: async () => [
        // 12-21 で 9 週目（8 週後の週）が終わる人と、まだ終わらない人
        joined('done', '2026-10-20'),
        joined('not yet', '2026-10-21'),
        // 数える 12 週分の、いちばん古い日と、その前の日
        joined('oldest', '2026-07-29'),
        joined('too old', '2026-07-28'),
      ],
      activeDays: async (userIds) => {
        asked.push(userIds);
        return [
          used('done', '2026-10-26'),
          used('done', '2026-10-27'),
          used('done', '2026-12-21'),
          used('oldest', '2026-08-11'),
          used('oldest', '2026-12-01'),
        ];
      },
    });
    expect(asked).toContainEqual(['done', 'oldest']);
    expect(weekly).toEqual({ people: 2, returned: [2, 0, 0, 0, 0, 0, 0, 1] });
  });

  it('登録から 28 日のうちに、読んだ・公開した・反応をもらった・2 本目を公開した人を数える', async () => {
    const { steps } = await retention({
      registrations: async () => [
        joined('writer', '2026-11-24'),
        joined('reader', '2026-11-01'),
        joined('slow', '2026-11-01'),
        joined('not yet', '2026-11-25'),
      ],
      activeDays: async () => [
        used('writer', '2026-11-24', { reads: 1, published: 1 }),
        used('writer', '2026-12-21', { published: 1 }),
        used('reader', '2026-11-28', { reads: 2 }),
        // 28 日を過ぎてからのことは数えない
        used('slow', '2026-11-29', { reads: 1, published: 2 }),
      ],
      firstReactions: async () =>
        new Map([
          ['writer', '2026-12-21'],
          ['slow', '2026-11-29'],
        ]),
    });
    expect(steps).toEqual({ people: 3, read: 2, published: 1, reacted: 1, publishedTwice: 1 });
  });

  it('まだ記録がなければ、だれも数えない', async () => {
    expect(await retention({ activeRange: async () => null })).toEqual({
      recordedSince: null,
      cohorts: [],
      publishers: [],
      weekly: { people: 0, returned: [0, 0, 0, 0, 0, 0, 0, 0] },
      steps: { people: 0, read: 0, published: 0, reacted: 0, publishedTwice: 0 },
    });
  });
});
