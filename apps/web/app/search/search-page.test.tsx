import { prerender } from 'react-dom/static';
import { beforeEach, expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../../i18n/testing';
import ja from '../../messages/ja.json';

const nothing = {
  results: [],
  notes: [],
  drafts: [],
  books: [],
  pages: [],
  tags: [],
  authors: [],
  highlights: [],
  paraphrases: [],
  nextCursor: null,
};
type Query = { q?: string; aiGenerated?: 'hide' };
/** 一致するノートが何もない API */
const search = vi.fn(async (_query: Query) => nothing);
const listNotes = vi.fn(async (_query: Query) => nothing);
const drafts = vi.fn(async () => nothing);
const list = async () => nothing;
const api = {
  search,
  notes: { list: listNotes },
  me: { drafts },
  books: { list },
  manual: { list },
  tags: { list },
  authors: { list },
  users: { get: async () => ({ handle: 'bob', displayName: 'Bob', disabled: false }) },
};
vi.mock('server-only', () => ({}));
vi.mock('../../lib/api-server', async (original) => ({
  ...(await original<typeof import('../../lib/api-server')>()),
  serverApi: async () => api,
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

beforeEach(() => {
  for (const read of [search, listNotes, drafts]) read.mockClear();
});

async function htmlOf(query: Record<string, string>) {
  const { prelude } = await prerender(
    <WithMessages>
      <SearchPage searchParams={Promise.resolve(query)} />
    </WithMessages>,
  );
  return (await new Response(prelude).text()).replaceAll('<!-- -->', '');
}

/** 「AI 生成を除く」の切り替えのリンク */
const toggle = (html: string) =>
  [...html.matchAll(/<a[^>]*>(?:(?!<\/a>).)*AI 生成を除く<\/a>/gs)].map(([link]) => link);

it.each([
  ['言葉の検索', { q: '設計', match: 'all' }, search],
  ['言葉なしで書いた人で絞った一覧', { q: '', author: 'bob' }, listNotes],
] as const)(
  '%s は、押すと先頭から AI 生成を除き、もう一度押すと戻る。検索し直しても除いたまま',
  async (_name, query, read) => {
    const [off] = toggle(await htmlOf({ ...query, cursor: 'c2' }));
    expect(off).toContain('aiGenerated=hide');
    expect(off).not.toContain('cursor=');
    expect(off).not.toContain('aria-current');
    expect(read.mock.lastCall?.[0].aiGenerated).toBeUndefined();
    const html = await htmlOf({ ...query, aiGenerated: 'hide' });
    const [on] = toggle(html);
    expect(on).not.toContain('aiGenerated=hide');
    expect(on).toContain('aria-current="true"');
    expect(read.mock.lastCall?.[0].aiGenerated).toBe('hide');
    expect(html).toContain('<input type="hidden" name="aiGenerated" value="hide"/>');
    // 除いたから 0 件なのだと分かり、その場で戻せる
    expect(html).toContain('「AI 生成を除く」の絞り込みを外す');
  },
);

it('除いているときは、AI 生成かどうかで絞れない自分の下書きを混ぜない', async () => {
  await htmlOf({ q: '設計' });
  expect(drafts).toHaveBeenCalled();
  drafts.mockClear();
  await htmlOf({ q: '設計', aiGenerated: 'hide' });
  expect(drafts).not.toHaveBeenCalled();
});

it('長すぎる言葉の URL を開くと、API を呼ばずに短くするよう案内し、直らない「再読み込み」は出さない', async () => {
  const html = await htmlOf({ q: 'が'.repeat(201), match: 'hybrid' });
  expect(html).toContain('検索できるのは 200 文字までです。検索する言葉を短くしてください。');
  expect(html).not.toContain('再読み込み');
  expect(search).not.toHaveBeenCalled();
  expect(drafts).not.toHaveBeenCalled();
});
