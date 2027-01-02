import { prerender } from 'react-dom/static';
import { expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../../i18n/testing';
import messages from '../../messages/ja.json';

const list = vi.hoisted(() =>
  vi.fn(
    async (): Promise<{ users: object[]; nextCursor: null }> => ({
      users: [],
      nextCursor: null,
    }),
  ),
);
vi.mock('server-only', () => ({}));
vi.mock('../../lib/api-server', () => ({
  forAdminPage: (_path: string, result: Promise<unknown>) => result,
  serverApi: async () => ({
    me: { get: async () => ({ id: 'u-1', role: 'admin' }) },
    admin: { users: { list }, version: async () => ({ version: '1.2.0' }) },
  }),
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: Parameters<typeof wordsIn>[0]) => wordsIn(namespace),
  getLocale: async () => 'ja',
  getTimeZone: async () => 'Asia/Tokyo',
  getMessages: async () => messages,
}));
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh() {} }),
}));

import AdminPage from './page';

const open = async (params: Record<string, string>) => {
  const { prelude } = await prerender(
    <WithMessages>
      <AdminPage searchParams={Promise.resolve(params)} />
    </WithMessages>,
  );
  return new Response(prelude).text();
};

it('当てはまる人がいなければ、そう知らせる', async () => {
  const html = await open({ filter: 'disabled' });
  expect(list).toHaveBeenLastCalledWith({ filter: 'disabled', limit: 100 });
  expect(html).toContain('条件に合うユーザーはいません。');
  expect(html).not.toContain('先頭に戻る');
});

it('続きのページの最後の人が絞り込みから外れたら、だれもいないとは言わず、先頭のページへ戻れる', async () => {
  const html = await open({ filter: 'disabled', cursor: 'c-1' });
  expect(html).not.toMatch(/[^に]条件に合うユーザーはいません。/);
  expect(html).toContain('これより後に条件に合うユーザーはいません。');
  expect(html).toMatch(/<a [^>]*href="\/admin\?filter=disabled"[^>]*>先頭/);
});

it('長すぎる言葉は API に送らずに知らせる', async () => {
  const html = await open({ q: 'あ'.repeat(201) });
  expect(list).toHaveBeenLastCalledWith({ limit: 1 });
  expect(html).toContain('200');
});

it('検索は絞り込みを、絞り込みは検索の言葉を保ち、どちらも先頭のページから出す', async () => {
  const html = await open({ filter: 'disabled', q: 'bob', cursor: 'c-1' });
  const form = html.match(/<form[^>]*role="search".*?<\/form>/s)?.[0];
  expect(form).toMatch(/<input[^>]*name="filter"[^>]*value="disabled"/);
  expect(form).not.toContain('name="cursor"');
  const filters = html.match(/<nav[^>]*aria-label="ユーザーの絞り込み".*?<\/nav>/s)?.[0] ?? '';
  expect([...filters.matchAll(/href="([^"]*)"/g)].map(([, href]) => href)).toEqual([
    '/admin?q=bob',
    '/admin?q=bob&amp;filter=pending',
    '/admin?q=bob&amp;filter=disabled',
    '/admin?q=bob&amp;filter=admin',
  ]);
});

it('行のボタンは、自分・承認待ち・無効・そのほかの人で、できることだけを出す', async () => {
  const user = (id: string, state: object = {}) => ({
    id,
    handle: id,
    displayName: id,
    email: `${id}@example.com`,
    role: 'member',
    disabled: false,
    pending: false,
    lastLoginAt: null,
    ...state,
  });
  list.mockResolvedValueOnce({
    users: [
      user('u-1', { role: 'admin' }),
      user('waiting', { pending: true }),
      user('left', { disabled: true }),
      user('bob'),
    ],
    nextCursor: null,
  });
  const rows = (await open({})).match(/<tbody.*<\/tbody>/s)?.[0].split('</tr>') ?? [];
  const buttons = rows
    .slice(0, -1)
    .map((row) =>
      [...row.matchAll(/<button[^>]*>(.*?)<\/button>/gs)].map(([, label]) =>
        label?.replace(/<[^>]*>/g, ''),
      ),
    );
  expect(buttons).toEqual([
    ['ログインとトークンを失効'],
    ['承認', '管理者に変更', '却下'],
    ['管理者に変更', '有効に戻す', 'ログインとトークンを失効', 'ノートを引き継ぐ'],
    ['管理者に変更', '無効にする', 'ログインとトークンを失効'],
  ]);
});

it('動いているバージョンと、新しいバージョンを確かめる先を、ユーザーの欄の外に出す', async () => {
  const html = await open({});
  expect(html.slice(html.lastIndexOf('</section>'))).toContain('いまのバージョンは 1.2.0 です。');
  expect(html).toContain('href="https://github.com/ylabo0717/knowledge/releases"');
});

it('設定やユーザーの管理のしかたを読めるよう、「使い方」の管理の分類へのリンクを出す', async () => {
  expect(await open({})).toContain('href="/help#help-admin"');
});

it('全員の公開ノートの書き出しを管理画面に置く', async () => {
  expect(await open({})).toMatch(
    /<a [^>]*href="\/api\/v1\/notes.zip"[^>]*>公開ノートをダウンロード<\/a>/,
  );
});
