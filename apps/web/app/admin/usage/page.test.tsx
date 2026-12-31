import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../../../i18n/testing';
import ja from '../../../messages/ja.json';
import Notes from './notes/page';
import Overall from './page';

const range = { from: '2026-11-29', to: '2026-12-26' };
const usage = {
  series: async ({ metric, unit }: { metric: string; unit: string }) => ({
    metric,
    unit,
    recordedSince: metric === 'reads' ? null : '2026-12-27',
    points: [],
    nextTo: null,
    previousTo: null,
  }),
  distribution: async () => ({
    recordedSince: '2026-12-27',
    recent: { ...range, segments: [] },
    people: 0,
    daysUsed: { ...range, bins: [] },
  }),
  retention: async () => ({ steps: { people: 0 }, weekly: { people: 0 }, cohorts: [] }),
  content: async () => ({
    ...range,
    likes: 5,
    reads: 0,
    readNotes: 0,
    published: 8,
    averageSeconds: null,
    tags: { items: [], total: 0 },
    notes: { items: [], total: 0 },
  }),
};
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
it.each(['day', 'week', 'month'])(
  '初日は前日までの利用者と内訳を実測の0として表示しない（%s）',
  async (unit) => {
    const html = await htmlOf(<Overall searchParams={Promise.resolve({ unit })} />);
    expect(html).toContain('2026/12/26までの記録はありません。記録開始は2026/12/27です。');
    expect(html).not.toContain('登録した 0人');
    expect(html).toMatch(/使った人（28 日）<\/dt><dd[^>]*><b[^>]*>−<\/b>/);
    expect(html).not.toContain(ja.UsageOverall.segments.title);
    expect(html).toContain('記録なし');
  },
);
it('利用者の記録がない時も、ノートに残る公開件数といいねを示す', async () => {
  const html = await htmlOf(<Notes searchParams={Promise.resolve({})} />);
  expect(html).toContain('公開中の 8件');
  expect(html).toContain('5件');
  expect(html).toContain(ja.UsageParts.units);
});
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh() {} }),
  usePathname: () => '/admin/usage',
}));

it.each([
  [null, false],
  ['2026-12-01', false],
  ['2026-11-02', false],
  ['2026-11-01', true],
  ['2026-10-31', true],
] as const)(
  '記録開始が%sなら、前の28日がそろうときだけ比較用の集計を読む',
  async (recordedSince, compare) => {
    const series = usage.series;
    const content = usage.content;
    const periods: (string | undefined)[] = [];
    const history = vi.spyOn(usage, 'series').mockImplementation(async (query) => ({
      ...(await series(query)),
      recordedSince,
    }));
    const counts = vi
      .spyOn(usage, 'content')
      .mockImplementation(async (query?: { to?: string }) => {
        periods.push(query?.to);
        const now = await content();
        return query?.to ? { ...now, from: '2026-11-01', to: query.to, likes: 2 } : now;
      });
    try {
      const html = await htmlOf(<Notes searchParams={Promise.resolve({})} />);
      expect(periods).toEqual(compare ? [undefined, '2026-11-28'] : [undefined]);
      expect(html).toContain('公開中の 8件');
      expect(html.includes('前の 28 日より +3件')).toBe(compare);
    } finally {
      counts.mockRestore();
      history.mockRestore();
    }
  },
);
