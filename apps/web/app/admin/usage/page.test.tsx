import { USAGE_ITEMS_MAX } from '@knowledge/contract';
import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../../../i18n/testing';
import type { UsageContent } from '../../../lib/api';
import ja from '../../../messages/ja.json';
import Notes from './notes/page';
import Overall from './page';

/** 画面が頼んだ期間を覚えておき、数のない答えを返す API */
let recordedSince: string | null;
const asked: [string, Record<string, unknown>][] = [];
const ask = (name: string, query: Record<string, unknown> = {}) => asked.push([name, query]);
const usage = {
  metrics: async () => ({ recordedSince }),
  series: async (query: { metric: string; unit: string }) => {
    ask('series', query);
    return { ...query, recordedSince, points: [], nextTo: null, previousTo: null };
  },
  distribution: async (range: { from: string; to: string }) => {
    ask('distribution', range);
    return {
      ...{ recordedSince, people: 0, daysUsed: { ...range, bins: [] } },
      recent: { ...range, segments: [] },
    };
  },
  retention: async () => ({ steps: { people: 0 }, weekly: { people: 0 }, cohorts: [] }),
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
beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-27T00:30:00+09:00'), toFake: ['Date'] });
  recordedSince = '2026-01-05';
  previous = null;
  asked.length = 0;
});
afterEach(() => vi.useRealTimers());
vi.mock('server-only', () => ({}));
vi.mock('../../../lib/api-server', async (original) => ({
  ...(await original<typeof import('../../../lib/api-server')>()),
  serverApi: async () => ({ usage }),
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async (name: Parameters<typeof wordsIn>[0]) => wordsIn(name),
  getLocale: async () => 'ja',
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
