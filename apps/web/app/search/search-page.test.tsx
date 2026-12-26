import { prerender } from 'react-dom/static';
import { expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../../i18n/testing';
import ja from '../../messages/ja.json';

/** 長すぎる言葉を断る API */
const refuse = vi.fn(async () => {
  throw new Error('400');
});
vi.mock('server-only', () => ({}));
vi.mock('../../lib/api-server', async (original) => ({
  ...(await original<typeof import('../../lib/api-server')>()),
  serverApi: async () => ({ search: refuse, me: { drafts: refuse } }),
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: Parameters<typeof wordsIn>[0]) => wordsIn(namespace),
  getLocale: async () => 'ja',
  getMessages: async () => ja,
}));
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh() {} }),
}));

import SearchPage from './page';

it('長すぎる言葉の URL を開くと、API を呼ばずに短くするよう案内し、直らない「再読み込み」は出さない', async () => {
  const searchParams = Promise.resolve({ q: 'が'.repeat(201), match: 'hybrid' });
  const { prelude } = await prerender(
    <WithMessages>
      <SearchPage searchParams={searchParams} />
    </WithMessages>,
  );
  const html = await new Response(prelude).text();
  expect(html).toContain('検索できるのは 200 文字までです。検索する言葉を短くしてください。');
  expect(html).not.toContain('再読み込み');
  expect(refuse).not.toHaveBeenCalled();
});
