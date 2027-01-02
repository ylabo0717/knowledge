import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import type { Viewer } from '../domain/note.js';
import { type TagKey, type TagNameCount, tagKey, tagOf } from '../domain/tag.js';
import type { DayRange } from '../domain/usage-stats.js';
import type { ContentSummary, UsageStatsRepository } from '../ports/index.js';
import { memorySiteSettings } from './memory-site-settings.js';
import { withSharedNames } from './tag-names.js';
import { getUsageContent } from './usage-content.js';
import { getUsageSeries } from './usage-stats.js';

/** 管理者の一覧に並ぶノートに付いた表記と数。集計に出ないタグ（未公開など）の表記も入る */
interface Input {
  name: string;
  /** 数を数えた表記 */
  written: [name: string, count: number][];
  /** 集計が返すタグの鍵。読まれた数の多い順 */
  counted: string[];
}

// 同じタグの表記の組み合わせ（なし・1 つ・多い方・同数）と、集計が返すタグ（0 件・表記のないもの・記号・並び）を掛け合わせる
const writings: Input['written'][] = [
  [],
  [['React', 2]],
  [
    ['react', 1],
    ['React', 3],
  ],
  [
    ['react', 3],
    ['React', 1],
  ],
  [
    ['react', 2],
    ['REACT', 2],
    ['React', 2],
  ],
];
const others: Input['written'][] = [[], [['C++', 1]], [['未公開だけ', 9]]];
const orders = [[], ['react'], ['c++'], ['react', 'c++'], ['c++', 'react'], ['退職', 'react']];

const histories = writings.flatMap((react) =>
  others.flatMap((other) =>
    orders.map((counted): Input => {
      const written = [...react, ...other];
      return { name: JSON.stringify([written, counted]), written, counted };
    }),
  ),
);

/** いちばん多い表記。同数なら文字コードの順で先のもの。どこにもなければ鍵のまま */
function shownName(key: string, written: Input['written']): string {
  const [first] = written
    .filter(([name]) => name.toLowerCase() === key)
    .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1));
  return first?.[0] ?? key;
}

const admin: Viewer = { kind: 'session', userId: 'admin', role: 'admin' };

const dayOf = (day: string) => Number(day.slice(-2));

/** 期間ごとに違う数。ほかの期間の数と取り違えたら分かる */
const totalsOf = ({ from, to }: DayRange) => ({
  ...{ reads: dayOf(from), likes: dayOf(to), averageSeconds: dayOf(from) + 0.5 },
});

/** 2026-11-24 より前の期間は、タグの並びも読まれた数も変える */
const readsOf = (counted: Input['counted'], to: string): [key: string, reads: number][] =>
  to < '2026-11-24'
    ? counted.toReversed().map((key, i) => [key, 5 - i])
    : counted.map((key, i) => [key, 10 - i]);

/** 表記は管理者の一覧のものだけを返す */
const depsOf = ({ written, counted }: Input) => ({
  siteSettings: memorySiteSettings(),
  clock: { now: () => new Date('2026-12-22T12:00:00+09:00') },
  notes: {
    countTags: async ({ readableBy }: { readableBy: string }) =>
      readableBy === admin.userId
        ? written.map(([name, count]): TagNameCount => ({ ...tagOf(name), count }))
        : [],
  },
  stats: {
    activeRange: async () => ({ from: '2026-10-01', to: '2026-12-21' }),
    firstSharedDay: async () => null,
    content: async (range): Promise<ContentSummary> => ({
      ...{ published: 1, readNotes: 1, ...totalsOf(range) },
      tags: {
        total: counted.length,
        items: readsOf(counted, range.to).map(([key, reads]) => ({
          ...{ key: tagKey(key), reads, notes: 1, writers: 1, averageSeconds: null },
        })),
      },
      notes: { total: 0, items: [] },
    }),
    readCounts: async (_, { from, to }) =>
      new Map(
        from === '2026-12-14' && to === '2026-12-20'
          ? [
              [
                from,
                {
                  reads: 1,
                  notes: 1,
                  tags: counted.map((key, i) => ({ key: tagKey(key), reads: 10 - i })),
                },
              ],
            ]
          : [],
      ),
  } as Partial<UsageStatsRepository> as UsageStatsRepository,
});

type Shown = [tag: string, reads: number][];

oracleProperty({
  id: 'usage-tag-names',
  owns: [
    'src/usecases/usage-content.ts#getUsageContent',
    'src/usecases/usage-stats.ts#getUsageSeries',
  ],
  law: {
    statement:
      '記事の統計（前の期間も）と読まれた数の推移は、集計が返したタグだけを、数と並びを変えずに、一覧でいちばん多い表記で返す。一覧にない表記は鍵のまま',
    authority: 'issue #272 の完了条件（タグの表記と件数を保つ）、tag-names.ts の sharedNames',
    limits: '表記は同じタグに 3 つまで、集計のタグは 2 つまで。SQL は共通テストで確かめる。',
  },
  histories,
  label: ({ name }) => name,
  model: ({ written, counted }): Record<string, Shown> => {
    const shown = (to: string): Shown =>
      readsOf(counted, to).map(([key, reads]) => [shownName(key, written), reads]);
    return { 記事: shown('2026-12-21'), 前の期間: shown('2026-11-23'), 推移: shown('2026-12-20') };
  },
  driver: async (input, observe) => {
    const shown = (tags: { tag: string; reads: number }[]): Shown =>
      tags.map(({ tag, reads }) => [tag, reads]);
    const attempt = async (read: () => Promise<unknown>) => {
      try {
        return await read();
      } catch (error) {
        return { error: String(error) };
      }
    };
    observe(
      '記事',
      await attempt(async () => {
        const found = await getUsageContent(depsOf(input), admin, { limit: 5 });
        return found === 'forbidden' ? found : shown(found.tags.items);
      }),
    );
    observe(
      '前の期間',
      await attempt(async () => {
        const found = await getUsageContent(depsOf(input), admin, { limit: 5, compare: true });
        return found === 'forbidden' || found.previous === null
          ? found
          : shown(found.previous.tags);
      }),
    );
    observe(
      '推移',
      await attempt(async () => {
        const query = { metric: 'reads', unit: 'week', from: '2026-12-14' } as const;
        const found = await getUsageSeries(depsOf(input), admin, { ...query, to: '2026-12-20' });
        return found === 'forbidden' || found.metric !== 'reads'
          ? found
          : found.points.flatMap(({ tags }) => shown(tags));
      }),
    );
  },
  check: (_, trace, expected) =>
    trace
      .map(({ checkpoint, value }) => differs(checkpoint, 'names', value, expected[checkpoint]))
      .find((difference) => difference !== null && difference !== undefined) ?? pass,
  calibrations: ['記事', '前の期間', '推移'].map((checkpoint) => ({
    name: `${checkpoint}の表記が鍵のまま`,
    // React が 1 つだけで、集計にも React がある場面
    history: { enumerated: histories.findIndex((h) => h.name === '[[["React",2]],["react"]]') },
    law: 'names',
    corrupt: (trace: readonly Observation[]) =>
      trace.map((one) =>
        one.checkpoint === checkpoint
          ? { ...one, value: (one.value as Shown).map(([, reads]) => ['react', reads]) }
          : one,
      ),
  })),
});

oracleProperty({
  id: 'tag-names-of-keys',
  owns: ['src/usecases/tag-names.ts#sharedNames', 'src/usecases/tag-names.ts#withSharedNames'],
  law: {
    statement:
      'タグを渡すと、その鍵だけを重なりなく 1 度で読み、いちばん多い表記にする。一覧になければ渡した表記のまま。タグがなければ読まない',
    authority: 'tag-names.ts の sharedNames',
    limits: '表記は同じタグに 3 つまで、渡すタグは 2 つまでと、同じタグの重なり。',
  },
  histories,
  label: ({ name }) => name,
  model: ({ written, counted }) => ({
    names: [...counted, ...counted].map((key) => shownName(key, written)),
    asked: counted.length === 0 ? [] : [counted],
  }),
  driver: async ({ written, counted }, observe) => {
    const asked: (readonly TagKey[] | undefined)[] = [];
    const notes = {
      countTags: async ({ keys }: { keys?: readonly TagKey[] | undefined }) => {
        asked.push(keys);
        return written
          .map(([name, count]): TagNameCount => ({ ...tagOf(name), count }))
          .filter(({ key }) => keys?.includes(key));
      },
    };
    const tags = [...counted, ...counted].map((key) => ({ key: tagKey(key), name: key }));
    try {
      const named = await withSharedNames({ notes }, admin, tags);
      observe('表記', { names: named.map(({ name }) => name), asked });
    } catch (error) {
      observe('表記', { error: String(error) });
    }
  },
  check: (_, trace, expected) => differs('表記', 'names', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'タグがないのに読む',
      history: { enumerated: '[[],[]]' },
      law: 'names',
      corrupt: () => [{ checkpoint: '表記', value: { names: [], asked: [[]] } }],
    },
  ],
});

/** '2026-10-27/2026-11-23' の形から */
const rangeIn = (text: string): DayRange => {
  const [from = '', to = ''] = text.split('/');
  return { from, to };
};

const comparisons = [
  // 28 日。前の 28 日の最初の日の、前後 1 日
  { from: '2026-11-24', to: '2026-12-21', since: null, before: null },
  { from: '2026-11-24', to: '2026-12-21', since: '2026-12-01', before: null },
  { from: '2026-11-24', to: '2026-12-21', since: '2026-11-24', before: null },
  { from: '2026-11-24', to: '2026-12-21', since: '2026-10-28', before: null },
  { from: '2026-11-24', to: '2026-12-21', since: '2026-10-27', before: '2026-10-27/2026-11-23' },
  { from: '2026-11-24', to: '2026-12-21', since: '2026-10-26', before: '2026-10-27/2026-11-23' },
  // うるう日と年をまたぐ
  { from: '2024-03-01', to: '2024-03-28', since: '2024-02-02', before: '2024-02-02/2024-02-29' },
  { from: '2026-01-01', to: '2026-01-28', since: '2025-12-05', before: null },
  { from: '2026-01-01', to: '2026-01-28', since: '2025-12-04', before: '2025-12-04/2025-12-31' },
  // 30 日と 1 日
  { from: '2026-11-22', to: '2026-12-21', since: '2026-10-24', before: null },
  { from: '2026-11-22', to: '2026-12-21', since: '2026-10-23', before: '2026-10-23/2026-11-21' },
  { from: '2026-12-21', to: '2026-12-21', since: '2026-12-21', before: null },
  { from: '2026-12-21', to: '2026-12-21', since: '2026-12-20', before: '2026-12-20/2026-12-20' },
].flatMap((one) => [true, false].map((compare) => ({ ...one, compare })));

oracleProperty({
  id: 'usage-content-previous',
  owns: [
    'src/usecases/usage-content.ts#getUsageContent',
    'src/usecases/usage-content.ts#previousContent',
    'src/domain/usage-stats.ts#daysIn',
  ],
  law: {
    statement:
      '頼まれ、すぐ前の同じ長さの期間の記録がすべてそろうときだけ、その期間を集計し、集計が返した数のまま返す。そろわなければ集計もしない',
    authority: 'issue #272（全件の集計を省く条件は #494 で決めた）',
    limits: '1 日・28 日・30 日の集計で、記録なし、期間内、境界の前後、うるう日と年をまたぐ日付。',
  },
  histories: comparisons,
  label: ({ from, to, since, compare }) => `${from}/${to}/${since}/${compare}`,
  model: ({ from, to, before, compare }) => {
    const previous = compare ? before : null;
    const totals = previous && totalsOf(rangeIn(previous));
    return {
      previous,
      totals,
      counted: [`${from}/${to}`, ...(previous === null ? [] : [previous])],
    };
  },
  driver: async ({ from, to, since, compare }, observe) => {
    const deps = depsOf({ name: '', written: [], counted: [] });
    const { content } = deps.stats;
    const counted: string[] = [];
    deps.stats.activeRange = async () => (since === null ? null : { from: since, to });
    deps.stats.content = (range, limit) => {
      counted.push(`${range.from}/${range.to}`);
      return content(range, limit);
    };
    try {
      const found = await getUsageContent(deps, admin, { from, to, limit: 5, compare });
      const previous = found === 'forbidden' ? found : found.previous;
      observe('比較', {
        previous:
          typeof previous === 'string' ? previous : previous && `${previous.from}/${previous.to}`,
        totals:
          typeof previous === 'string'
            ? previous
            : previous && {
                reads: previous.reads,
                likes: previous.likes,
                averageSeconds: previous.averageSeconds,
              },
        counted: counted.toSorted().toReversed(),
      });
    } catch (error) {
      observe('比較', { error: String(error) });
    }
  },
  check: (_, trace, expected) => differs('比較', 'previous', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '27 日だけで比べる',
      history: { enumerated: '2026-11-24/2026-12-21/2026-10-28/true' },
      law: 'previous',
      corrupt: () => [
        {
          checkpoint: '比較',
          value: {
            previous: '2026-10-28/2026-11-23',
            totals: { reads: 28, likes: 23, averageSeconds: 28.5 },
            counted: ['2026-11-24/2026-12-21', '2026-10-28/2026-11-23'],
          },
        },
      ],
    },
  ],
});
