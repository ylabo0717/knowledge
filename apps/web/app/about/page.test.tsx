import { prerender } from 'react-dom/static';
import { expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../../i18n/testing';

const siteGuide = vi.hoisted(() => vi.fn());
const me = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('../../lib/api-server', async (original) => ({
  ...(await original<typeof import('../../lib/api-server')>()),
  serverApi: async () => ({ siteGuide, me }),
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: Parameters<typeof wordsIn>[0]) => wordsIn(namespace),
  getLocale: async () => 'en',
  getMessages: async () => ({}),
}));
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  useRouter: () => ({}),
}));

import SiteGuidePage from './page';

async function show(role: 'member' | 'admin', updatedAt: string | null) {
  siteGuide.mockResolvedValue({ html: '<h2>Purpose</h2>', updatedAt });
  me.get.mockResolvedValue({ role });
  const { prelude } = await prerender(
    <WithMessages>
      <SiteGuidePage />
    </WithMessages>,
  );
  return new Response(prelude).text();
}

it('画面の言語の案内を読み、見出しの下に出す。管理者が変えていれば、その日時も出す', async () => {
  const template = await show('member', null);
  expect(template).toMatch(/<h1>このサイトについて<\/h1>.*Purpose/s);
  expect(template).not.toContain('管理者が更新');
  expect(siteGuide).toHaveBeenCalledWith({ locale: 'en' });
  expect(await show('member', '2026-12-27T10:00:00+09:00')).toContain('管理者が更新');
});

it('編集のリンクは、管理者にだけ出す', async () => {
  const link = 'href="/admin/settings/about"';
  expect(await show('member', null)).not.toContain(link);
  expect(await show('admin', null)).toContain(link);
});
