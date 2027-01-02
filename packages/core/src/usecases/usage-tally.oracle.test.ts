import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import type { Viewer } from '../domain/note.js';
import type { TallyMetric } from '../domain/usage-stats.js';
import type { TallyCount, UsageStatsRepository } from '../ports/index.js';
import { memorySiteSettings } from './memory-site-settings.js';
import { getUsageSeries } from './usage-stats.js';

/** 今日は 2026-12-22。1 日 1 点で 12-10 から今日まで読む */
const DAYS = Array.from({ length: 13 }, (_, i) => `2026-12-${i + 10}`);
const TODAY = '2026-12-22';
const admin: Viewer = { kind: 'session', userId: 'admin', role: 'admin' };

/** 件数と人数・割る数がある指標・そのうち 7 日あとまで追う指標 */
const COUNTS: TallyMetric[] = ['readers', 'published_notes', 'likes'];
const DIVIDED: TallyMetric[] = ['viewing_time', 'publish_checks', 'well_read_notes'];
const FOLLOWED: TallyMetric[] = ['publish_checks', 'well_read_notes'];

/** null は、その日の行を接続口が返さないこと */
const tallies: (TallyCount | null)[] = [
  null,
  { count: 0, of: 0 },
  { count: 0, of: 4 },
  { count: 3, of: 4 },
  { count: 7, of: 0 },
];

const histories = [...COUNTS, ...DIVIDED].flatMap((metric) =>
  tallies.flatMap((tally) =>
    // 記録の始まりが、読む範囲の前・途中・今日
    ['2026-01-05', '2026-12-16', TODAY].map((recordedSince) => ({ metric, tally, recordedSince })),
  ),
);

type Point = { from: string; value: number | null; of: number | null; complete: boolean };

oracleProperty({
  id: 'usage-tally-points',
  owns: ['src/usecases/usage-stats.ts#getUsageSeries'],
  law: {
    statement:
      '件数と人数は、記録のない期間を 0 とする。割合と平均は count ÷ of で、of が 0 の期間は値がない。数え終わった期間だけを complete とし、公開と確認を 7 日追う指標では、終わってから 7 日たつまで complete にしない',
    authority: '契約の USAGE_METRICS と、ports の tally',
    limits: '単位は日だけ。期間への分け方は periodStart の検査と、接続口の共通テストで確かめる。',
  },
  histories,
  label: ({ metric, tally, recordedSince }) => JSON.stringify([metric, tally, recordedSince]),
  model: ({ metric, tally, recordedSince }): Point[] =>
    DAYS.filter((day) => day >= recordedSince).map((from) => {
      const { count, of } = tally ?? { count: 0, of: 0 };
      // 12 月の中だけなので、日の数で比べる
      const ago = Number(TODAY.slice(8)) - Number(from.slice(8));
      const complete = ago > (FOLLOWED.includes(metric) ? 7 : 0);
      if (COUNTS.includes(metric)) return { from, value: count, of: null, complete };
      return { from, value: of > 0 ? count / of : null, of, complete };
    }),
  driver: async ({ metric, tally, recordedSince }, observe) => {
    const stats = {
      activeRange: async () => ({ from: recordedSince, to: TODAY }),
      firstSharedDay: async () => null,
      tally: async () => new Map(tally === null ? [] : DAYS.map((day) => [day, tally])),
    } as Partial<UsageStatsRepository> as UsageStatsRepository;
    try {
      const found = await getUsageSeries(
        {
          stats,
          clock: { now: () => new Date(`${TODAY}T12:00:00+09:00`) },
          siteSettings: memorySiteSettings(),
          notes: { countTags: async () => [] },
        },
        admin,
        { metric, unit: 'day', from: '2026-12-10' },
      );
      if (found === 'forbidden') throw new Error('読めない');
      observe(
        '点',
        (found.points as Point[]).map(({ from, value, of, complete }) => ({
          ...{ from, value, of, complete },
        })),
      );
    } catch (error) {
      observe('点', String(error));
    }
  },
  check: (_, trace, expected) => differs('点', 'points', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '追い終わっていない期間を、終わったものとして出す',
      history: {
        enumerated: histories.findIndex(
          (h) => h.metric === 'well_read_notes' && h.tally?.count === 3,
        ),
      },
      law: 'points',
      corrupt: (trace: readonly Observation[]) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: (value as Point[]).map((p) => ({ ...p, complete: p.from < TODAY })),
        })),
    },
    {
      name: '途中の今日を、終わったものとして出す',
      history: { enumerated: histories.findIndex((h) => h.metric === 'readers') },
      law: 'points',
      corrupt: (trace: readonly Observation[]) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: (value as Point[]).map((p) => ({ ...p, complete: true })),
        })),
    },
    {
      name: '割らずに、割られる数のまま出す',
      history: {
        enumerated: histories.findIndex((h) => h.metric === 'viewing_time' && h.tally?.count === 3),
      },
      law: 'points',
      corrupt: (trace: readonly Observation[]) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: (value as Point[]).map((p) => ({ ...p, value: p.value && p.value * (p.of ?? 1) })),
        })),
    },
    {
      name: '割る数のない期間を 0% とする',
      history: {
        enumerated: histories.findIndex((h) => h.metric === 'viewing_time' && h.tally === null),
      },
      law: 'points',
      corrupt: (trace: readonly Observation[]) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: (value as Point[]).map((p) => ({ ...p, value: p.value ?? 0 })),
        })),
    },
    {
      name: '記録のない期間の人数を、分からないとする',
      history: {
        enumerated: histories.findIndex((h) => h.metric === 'readers' && h.tally === null),
      },
      law: 'points',
      corrupt: (trace: readonly Observation[]) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: (value as Point[]).map((p) => ({ ...p, value: null })),
        })),
    },
  ],
});
