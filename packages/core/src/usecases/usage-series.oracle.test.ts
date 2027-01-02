import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import type { Viewer } from '../domain/note.js';
import type { UsageStatsRepository } from '../ports/index.js';
import { memorySiteSettings } from './memory-site-settings.js';
import { getUsageSeries } from './usage-stats.js';

/** 今日は 2026-12-22。1 日 1 点で 12-10 から今日まで読む */
const DAYS = Array.from({ length: 13 }, (_, i) => `2026-12-${i + 10}`);
const TODAY = '2026-12-22';
const admin: Viewer = { kind: 'session', userId: 'admin', role: 'admin' };

// 記録なし・読む範囲の前・始まりの日・途中・今日
const starts = [null, '2026-01-05', '2026-12-10', '2026-12-15', TODAY];
/** ノートに残る数で数える指標 */
const KEPT = ['reads', 'likes', 'well_read_notes'] as const;
/** 「使った日」と利用の記録から数える指標 */
const RECORDED = [
  ...(['publishers', 'active_users', 'quests', 'frequency', 'stumbled_readers'] as const),
  ...(['readers', 'published_notes', 'viewing_time', 'publish_checks'] as const),
];
/** active は「使った日」、shared は初めてノートを見せた日、visited は開いたきっかけの記録の、それぞれ始まり */
type Starts = Record<'active' | 'shared' | 'visited', string | null>;
const starting = [...KEPT, ...RECORDED, 'visits' as const];
const histories: (Starts & { metric: (typeof starting)[number] })[] = starting.flatMap((metric) =>
  starts.flatMap((active) =>
    starts.flatMap((shared) => starts.map((visited) => ({ metric, active, shared, visited }))),
  ),
);
const at = (metric: string, active: string | null, shared: string | null, visited = TODAY) => ({
  enumerated: histories.findIndex(
    (h) =>
      h.metric === metric && h.active === active && h.shared === shared && h.visited === visited,
  ),
});

type Seen = { recordedSince: string | null; days: string[] };
const from = (recordedSince: string | null): Seen => ({
  recordedSince,
  days: DAYS.filter((day) => recordedSince !== null && day >= recordedSince),
});

oracleProperty({
  id: 'usage-series-since',
  owns: ['src/usecases/usage-stats.ts#getUsageSeries'],
  law: {
    statement:
      '推移は、その指標が分かるいちばん古い日から、1 日も欠かさず返す。ノートに残る数（読まれた数・いいね・3 人以上に読まれた割合）は「使った日」の記録より前でも初めてノートを見せた日から分かり、開いた回数はきっかけを記録し始めた日から、ほかは「使った日」の記録を始めた日から。分からない日を 0 と言わない',
    authority: '契約の GET /usage/series の recordedSince の説明',
    limits:
      '単位は日だけ。単位の途中から始まる記録は usage-stats.test.ts の recordsMissing で見る。',
  },
  histories,
  label: ({ metric, active, shared, visited }) => `${metric}/${active}/${shared}/${visited}`,
  model: ({ metric, active, shared, visited }): Seen => {
    if (metric === 'visits') return from(visited);
    if (!KEPT.some((kept) => kept === metric) || shared === null) return from(active);
    return from(active === null || shared < active ? shared : active);
  },
  driver: async ({ active, shared, visited, metric }, observe) => {
    const stats = {
      activeRange: async () => active && { from: active, to: TODAY },
      firstSharedDay: async () => shared,
      firstVisitDay: async () => visited,
      visitCounts: async () => new Map(),
      readCounts: async () => new Map(),
      publishers: async () => new Map(),
      activeUsers: async () => new Map(),
      questCounts: async () => new Map(),
      overlaps: async () => new Map(),
      tally: async () => new Map(),
      stumbled: async () => [],
    } as Partial<UsageStatsRepository> as UsageStatsRepository;
    try {
      const found = await getUsageSeries(
        {
          stats,
          siteSettings: memorySiteSettings(),
          clock: { now: () => new Date(`${TODAY}T12:00:00+09:00`) },
          notes: { countTags: async () => [] },
        },
        admin,
        { metric, unit: 'day', from: '2026-12-10' },
      );
      observe(
        '推移',
        found === 'forbidden'
          ? found
          : {
              recordedSince: found.recordedSince,
              days: found.points.map((p) => p.from),
            },
      );
    } catch (error) {
      observe('推移', String(error));
    }
  },
  check: (_, trace, expected) => differs('推移', 'since', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '読まれた数を、「使った日」の記録の始まりで切る',
      history: at('reads', '2026-12-15', '2026-12-10'),
      law: 'since',
      corrupt: (trace: readonly Observation[]) =>
        trace.map((o) => ({ ...o, value: from('2026-12-15') })),
    },
    {
      name: '公開した人を、記録のない日まで 0 として出す',
      history: at('publishers', '2026-12-15', '2026-12-10'),
      law: 'since',
      corrupt: (trace: readonly Observation[]) =>
        trace.map((o) => ({ ...o, value: from('2026-12-10') })),
    },
    {
      name: '開いた回数を、きっかけを記録する前の日まで 0 として出す',
      history: at('visits', '2026-12-10', null, '2026-12-15'),
      law: 'since',
      corrupt: (trace: readonly Observation[]) =>
        trace.map((o) => ({ ...o, value: from('2026-12-10') })),
    },
  ],
});
