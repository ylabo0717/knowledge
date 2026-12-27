import { prerender } from 'react-dom/static';
import { expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../../i18n/testing';

const siteGuide = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('../../lib/api-server', async (original) => ({
  ...(await original<typeof import('../../lib/api-server')>()),
  serverApi: async () => ({ siteGuide }),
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

it('画面の言語の案内を読み、見出しの下に出す', async () => {
  siteGuide.mockResolvedValue({ html: '<h2>Purpose</h2>' });
  const { prelude } = await prerender(
    <WithMessages>
      <SiteGuidePage />
    </WithMessages>,
  );
  expect(await new Response(prelude).text()).toMatch(/<h1>このサイトについて<\/h1>.*Purpose/s);
  expect(siteGuide).toHaveBeenCalledWith({ locale: 'en' });
});
