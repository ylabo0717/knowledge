import { prerender } from 'react-dom/static';
import { expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../../i18n/testing';

const list = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('../../lib/api-server', async (original) => ({
  ...(await original<typeof import('../../lib/api-server')>()),
  serverApi: async () => ({ manual: { list } }),
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: Parameters<typeof wordsIn>[0]) => wordsIn(namespace),
  getLocale: async () => 'ja',
  getTimeZone: async () => 'Asia/Tokyo',
}));
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  useRouter: () => ({}),
}));

import HelpPage from './page';

async function open(pages: { slug: string; section: string; title: string }[]) {
  list.mockResolvedValue({ pages });
  const { prelude } = await prerender(
    <WithMessages>
      <HelpPage />
    </WithMessages>,
  );
  return new Response(prelude).text();
}

it('分類の見出しの下に、その分類のページだけを並べる', async () => {
  const html = await open([
    { slug: 'first', section: 'start', title: '読んでみる' },
    { slug: 'users', section: 'admin', title: '使う人を管理する' },
  ]);
  expect(html).toMatch(
    /はじめに<\/h2>.*href="\/help\/first"[^>]*>読んでみる<.*管理する<\/h2>.*href="\/help\/users"/s,
  );
  expect(html).not.toContain('書く</h2>');
});

it('ページが 1 つも入っていなければ、管理者への連絡を案内する', async () => {
  expect(await open([])).toContain('使い方のページを表示できません。管理者に連絡してください。');
});
