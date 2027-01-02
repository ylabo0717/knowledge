import { USAGE_ITEMS_MAX } from '@knowledge/contract';
import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../../../i18n/testing';
import type { UsageContent, UsagePeople } from '../../../lib/api';
import ja from '../../../messages/ja.json';
import Notes from './notes/page';
import Overall from './page';
import Read from './read/page';
import Write from './write/page';

/** 画面が頼んだ期間を覚えておき、数のない答えを返す API */
let recordedSince: string | null;
let notesSince: string | null;
const asked: [string, Record<string, unknown>][] = [];
const ask = (name: string, query: Record<string, unknown> = {}) => asked.push([name, query]);
const usage = {
  metrics: async () => ({ recordedSince, notesSince }),
  series: async (query: { metric: string; unit: string }) => {
    ask('series', query);
    return { ...query, recordedSince, points: [], nextTo: null, previousTo: null };
  },
  distribution: async (range: { from: string; to: string }) => {
    ask('distribution', range);
    return {
      ...{ recordedSince, people: 0, daysUsed: { ...range, bins: [] } },
      published: { ...range, bins: [], topTenth: null },
      reads: { ...range, bins: [], topTenth: null },
      recent: { ...range, segments: [] },
    };
  },
  people: async (range: { from: string; to: string }) => {
    ask('people', range);
    return { ...range, ...people };
  },
  retention: async () => ({
    ...{ steps: { people: 0 }, weekly: { people: 0 }, cohorts: [], publishers: [] },
  }),
  searches: async (query: { from: string; to: string }) => {
    ask('searches', query);
    return {
      ...{ ...query, recordedSince, quests: { direct: 0, retried: 0, notOpened: 0, noResults: 0 } },
      ...{ words: { items: [], total: 0 }, retried: { items: [], total: 0 } },
    };
  },
  reading: async (range: { from: string; to: string }) => {
    ask('reading', range);
    return {
      ...{
        ...range,
        recordedSince,
        entrances: [],
        stumbles: { people: 0, items: [] },
        features: [],
      },
      openings: { count: 0, people: 0, averageSeconds: null, seconds: [] },
    };
  },
  writing: async (range: { from: string; to: string }) => {
    ask('writing', range);
    return {
      ...{
        ...range,
        publications: { people: 0, count: 0 },
        stumbles: { people: 0, items: [] },
        features: [],
      },
      followed: {
        ...{ from: '2026-12-15', to: '2026-12-19', notes: 0, readers: [] },
        checks: { direct: 0, reopened: 0, unpublished: 0 },
        reactions: { days: [], none: 0 },
      },
    };
  },
  content: async (query: { from: string; to: string }) => {
    ask('content', query);
    return {
      ...{ from: query.from, to: query.to, likes: 5, reads: 0, readNotes: 0, published: 8 },
      averageSeconds: null,
      tags: { items: [], total: 0 },
      notes: { items: [], total: 0 },
      previous,
    };
  },
};
let previous: UsageContent['previous'];
const nobody: Omit<UsagePeople, 'from' | 'to'> = {
  ...{ recordedSince: '2026-01-05', people: 0, used: { published: 0, readOnly: 0, neither: 0 } },
  acts: [],
  visits: { recordedSince: null, sources: [], mailOnly: 0 },
};
let people = nobody;
beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-27T00:30:00+09:00'), toFake: ['Date'] });
  recordedSince = '2026-01-05';
  notesSince = null;
  previous = null;
  people = nobody;
  asked.length = 0;
});
afterEach(() => vi.useRealTimers());
vi.mock('server-only', () => ({}));
const admin = {
  settings: { get: async () => ({ searchParaphrases: [] }) },
  usageRecords: { get: async () => ({ keepSearchWords: true }) },
};
vi.mock('../../../lib/api-server', async (original) => ({
  ...(await original<typeof import('../../../lib/api-server')>()),
  serverApi: async () => ({ usage, admin }),
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async (name: Parameters<typeof wordsIn>[0]) => wordsIn(name),
  getLocale: async () => 'ja',
  getTimeZone: async () => 'Asia/Tokyo',
  getMessages: async () => ja,
}));
async function htmlOf(page: ReactNode) {
  const { prelude } = await prerender(<WithMessages>{page}</WithMessages>);
  return await new Response(prelude).text();
}
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh() {} }),
  usePathname: () => '/admin/usage',
}));

const open = (Page: typeof Overall, url = '') =>
  htmlOf(<Page searchParams={Promise.resolve(Object.fromEntries(new URLSearchParams(url)))} />);

it('数字も推移も内訳も、選んだ 1 つの期間で頼み、すぐ前の同じ長さの期間と比べる', async () => {
  const html = await open(Overall, 'days=7');
  const range = { from: '2026-12-20', to: '2026-12-26' };
  expect(asked).toContainEqual(['series', { metric: 'active_users', unit: 'day', ...range }]);
  expect(asked.filter(([name]) => name === 'distribution')).toEqual([
    ['distribution', range],
    ['distribution', { from: '2026-12-13', to: '2026-12-19' }],
  ]);
  expect(html).toContain('前の期間より ±0人');
});

it('使った人の内訳・したことがある人とない人・開いたきっかけを、選んだ期間で示す', async () => {
  const source = (from: 'direct' | 'mail' | 'link', count: number, times: number) => ({
    ...{ from, people: count, count: times },
  });
  people = {
    ...{ recordedSince, people: 40, used: { published: 3, readOnly: 15, neither: 2 } },
    acts: [{ act: 'like', during: 7, before: 4, never: 29 }],
    visits: {
      recordedSince: '2026-12-22',
      sources: [source('direct', 12, 50), source('mail', 9, 21), source('link', 0, 0)],
      mailOnly: 6,
    },
  };
  const html = await open(Overall, 'days=7');
  const range = { from: '2026-12-20', to: '2026-12-26' };
  expect(asked).toContainEqual(['people', range]);
  expect(asked).toContainEqual(['series', { metric: 'visits', unit: 'day', ...range }]);
  const row = (name: string) =>
    new RegExp(`<dt>${name}</dt>.*?<dd[^>]*>(.*?)</dd>`).exec(html)?.[1]?.replace(/<[^>]*>/g, ' ');
  expect(row('読んだだけ')).toMatch(/15人 +38%/);
  expect(row('使っていない')).toMatch(/20人 +50%/);
  expect(row('いいねした')).toMatch(/ある 11人 +ない 29人/);
  expect(row('通知メール')).toMatch(/9人 +21回/);
  expect(html).toContain('通知メールからだけ開いた人は 6人');
  // きっかけは、ほかの記録より後に始まった
  expect(html).toContain('2026/12/20〜12/26のうち、2026/12/22より前の記録はありません。');
});

it('きっかけをまだ記録していなかった期間では、0人と言わない', async () => {
  people = { ...nobody, visits: { ...nobody.visits, recordedSince: '2026-12-27' } };
  const html = await open(Overall, 'days=7');
  expect(html).toContain('2026/12/20〜12/26の記録はありません。記録は 2026/12/27に始まりました。');
  expect(html).not.toContain('通知メールからだけ開いた人');
});

it('前の期間の記録がそろわなければ、頼まず、比べない', async () => {
  recordedSince = '2026-12-14';
  expect(await open(Overall, 'days=7')).not.toContain('前の期間より');
  expect(asked.filter(([name]) => name === 'distribution')).toHaveLength(1);
});

it('選んだ期間に記録がなければ、実測の 0 と読める数字を出さず、いつからかを示す', async () => {
  recordedSince = '2026-12-27';
  const html = await open(Overall);
  expect(html).toContain('2026/11/29〜12/26の記録はありません。記録は 2026/12/27に始まりました。');
  expect(html).not.toMatch(/0人|<dl/);
  expect(asked).toEqual([]);
  recordedSince = null;
  expect(await open(Overall)).toContain(ja.UsageParts.empty);
});

it('利用者の記録がない時も、ノートに残る公開件数といいねを示す', async () => {
  recordedSince = null;
  const html = await open(Notes);
  expect(html).toContain('公開中の 8件');
  expect(html).toContain('5件');
});

it('ノートに残る数は、利用の記録より前の分も数え、滞留時間だけ、いつからの記録かを示す', async () => {
  recordedSince = '2026-12-20';
  notesSince = '2025-04-01';
  const html = await open(Notes, 'days=90');
  expect(asked).toContainEqual(['content', expect.objectContaining({ from: '2026-09-28' })]);
  expect(html).toContain('滞留時間は 2026/12/20からの記録');
});

it('公開のあと 7 日を追う数の推移は、上の数字と同じく 7 日前にずらして頼む', async () => {
  const html = await open(Write, 'days=7&trend=well_read_notes');
  const range = { from: '2026-12-13', to: '2026-12-19' };
  expect(asked).toContainEqual(['series', { metric: 'well_read_notes', unit: 'day', ...range }]);
  expect(html).toContain('3 人以上に読まれた割合の推移');
});

it.each([
  ['', ['reads']],
  ['trend=reads', ['reads']],
  ['trend=likes', ['reads', 'likes']],
])('ノートの画面（%s）では、タグの推移と同じものを 2 度頼まない', async (url, metrics) => {
  await open(Notes, url);
  expect(asked.flatMap(([name, query]) => (name === 'series' ? [query.metric] : []))).toEqual(
    metrics,
  );
});

it('「読む」と「書く」も、選んだ期間と、すぐ前の同じ長さの期間で頼む', async () => {
  const range = { from: '2026-12-20', to: '2026-12-26' };
  const before = { from: '2026-12-13', to: '2026-12-19' };
  const queries = (name: string) => asked.flatMap(([n, query]) => (n === name ? [query] : []));
  await open(Read, 'days=7');
  expect(queries('series')).toEqual([{ metric: 'readers', unit: 'day', ...range }]);
  expect(queries('searches')).toEqual([{ ...range, limit: USAGE_ITEMS_MAX }]);
  expect(queries('reading')).toEqual([range, before]);
  expect(queries('distribution')).toEqual([range, before]);
  asked.length = 0;
  await open(Write, 'days=7');
  expect(queries('series')).toEqual([{ metric: 'publishers', unit: 'day', ...range }]);
  expect(queries('writing')).toEqual([range, before]);
  expect(queries('distribution')).toEqual([range]);
  // 前の期間の記録がそろわなければ、頼まない
  recordedSince = '2026-12-14';
  asked.length = 0;
  await open(Read, 'days=7');
  await open(Write, 'days=7');
  expect([...queries('reading'), ...queries('writing')]).toEqual([range, range]);
});

it('公開の確認を記録していなかった期間では、0 件と言わず、いつからかを示す', async () => {
  recordedSince = '2026-12-24';
  const html = await open(Write);
  expect(html).toContain('2026/12/15〜12/19の記録はありません。記録は 2026/12/24に始まりました。');
  expect(html).not.toContain(ja.UsageWrite.checks.empty);
  expect(html).not.toMatch(/0件のうち/);
});

it.each([
  [null, false],
  [
    { from: '2026-11-01', to: '2026-11-28', reads: 0, likes: 2, averageSeconds: null, tags: [] },
    true,
  ],
])('ノートの前の期間の数が返ったときだけ、差を示す', async (answer, compared) => {
  previous = answer;
  const html = await open(Notes);
  // 全ノートの集計は時間がかかるので、前の期間も 1 度に頼む
  expect(asked.filter(([name]) => name === 'content')).toEqual([
    ['content', { from: '2026-11-29', to: '2026-12-26', limit: USAGE_ITEMS_MAX, compare: 'true' }],
  ]);
  expect(html).toContain('公開中の 8件');
  expect(html.includes('前の期間より +3件')).toBe(compared);
});
