import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../i18n/testing';
import ja from '../messages/ja.json';

const ids = vi.hoisted(() => ({ newest: 'n-9', older: 'n-1' }));
const notification = (id: string) => ({
  id,
  kind: 'like',
  read: false,
  createdAt: '2026-11-26T01:00:00Z',
  note: { id: 'note-1', title: '手順' },
  actors: [],
  count: 1,
});
const token = {
  id: 't-1',
  name: '連携',
  scopes: ['notes:read', 'notes:write'],
  createdAt: '2026-11-26T01:00:00Z',
  lastUsedAt: null,
  expiresAt: null,
};
const revokedToken = { ...token, id: 'revoked-1', revokedAt: '2026-11-27T01:00:00Z' };
const bookmarked = {
  id: 'note-1',
  number: 1,
  title: '手順',
  emoji: null,
  tags: [],
  published: true,
  visibility: 'public',
  status: null,
  likeCount: 0,
  commentCount: 0,
  updatedAt: '2026-11-26T01:00:00Z',
  author: { id: 'u-2', handle: 'hanako', displayName: '花子', disabled: false },
};
const api = {
  notes: {
    list: async ({ scope }: { scope?: string }) => ({
      notes: scope === 'bookmarks' ? [bookmarked] : [],
      nextCursor: 'next',
    }),
  },
  me: {
    get: async () => ({
      id: 'u-1',
      role: 'member',
      displayName: '太郎',
      introduction: { affiliation: null, tagline: null, interests: [] },
      locale: null,
      editorMode: 'live',
      notificationMails: {},
    }),
    follows: {
      list: async () => ({
        tags: [],
        mutedTags: [],
        authors: [],
        mutedAuthors: [],
        mutedNotes: [],
      }),
    },
    bookmarks: async ({ sort }: { sort?: string }) => ({
      items: [{ note: bookmarked, excerpt: '甲 123円' }],
      nextCursor: sort === 'updated' ? 'next' : null,
    }),
    notes: {
      list: async () => ({ notes: [], nextCursor: null }),
      counts: async () => ({ all: 3, unpublished: 0, public: 3, private: 0, tags: [] }),
    },
    tokens: { list: async () => ({ tokens: [token], revoked: [] as (typeof revokedToken)[] }) },
  },
  notifications: {
    list: async ({ cursor, limit }: { cursor?: string; limit?: number }) => ({
      items: (cursor === undefined ? [ids.newest, ids.older] : [ids.older])
        .slice(0, limit)
        .map(notification),
      followed: null,
      nextCursor: null,
    }),
  },
};
vi.mock('server-only', () => ({}));
vi.mock('../lib/api-server', async (original) => ({
  ...(await original<typeof import('../lib/api-server')>()),
  serverApi: async () => api,
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: Parameters<typeof wordsIn>[0]) => wordsIn(namespace),
  getLocale: async () => 'ja',
  getTimeZone: async () => 'Asia/Tokyo',
  getMessages: async () => ja,
}));
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh() {} }),
  usePathname: () => '/',
}));
/** 「すべて既読にする」が既読にするところ */
vi.mock('./notifications/read-all-button', () => ({
  ReadAllButton: ({ shown }: { shown: { through?: string } }) => <b>既読:{shown.through}</b>,
}));
vi.mock('./notification-bell', () => ({
  NotificationsSeen: ({ shown }: { shown: { through?: string } }) => <b>見た:{shown.through}</b>,
}));
vi.mock('./notification-row', () => ({ NotificationRow: () => <li>行</li> }));

import BookmarksPage from './bookmarks/page';
import OwnNotesPage from './me/notes/page';
import NotificationsPage from './notifications/page';
import SettingsPage from './settings/page';
import TokensPage from './settings/tokens/page';

async function htmlOf(page: ReactNode) {
  const { prelude } = await prerender(<WithMessages>{page}</WithMessages>);
  return (await new Response(prelude).text()).replaceAll('<!-- -->', '');
}
/** 名前が name のリンクの行き先 */
const hrefOf = (html: string, name: string) =>
  [...html.matchAll(/<a [^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/g)].find(([, , inner]) =>
    inner?.replaceAll(/<[^>]*>/g, '').includes(name),
  )?.[1];

it('自分のノートの続きのページから、絞り込みを保って先頭に戻れる。先頭のページには出さない', async () => {
  const page = (params: Record<string, string>) =>
    htmlOf(<OwnNotesPage searchParams={Promise.resolve(params)} />);
  expect(hrefOf(await page({ state: 'public', cursor: 'c' }), '先頭に戻る')).toBe(
    '/me/notes?state=public',
  );
  expect(hrefOf(await page({ state: 'public' }), '先頭に戻る')).toBeUndefined();
});

it('通知の続きのページでも、いちばん新しい通知までをすべて既読にできる。見たことにはしない', async () => {
  const page = (params: Record<string, string>) =>
    htmlOf(<NotificationsPage searchParams={Promise.resolve(params)} />);
  const first = await page({});
  expect(first).toContain(`既読:${ids.newest}`);
  expect(first).toContain(`見た:${ids.newest}`);
  const second = await page({ cursor: 'c' });
  expect(second).toContain(`既読:${ids.newest}`);
  expect(second).not.toContain('見た:');
  expect(hrefOf(second, '先頭に戻る')).toBe('/notifications');
});

/** 見出しの文字を上から並べる */
const headingsOf = (html: string, level: 1 | 2 | 3) =>
  [...html.matchAll(new RegExp(`<h${level}[^>]*>(.*?)</h${level}>`, 'g'))].map(
    ([, title]) => title,
  );

it('AI とつなぐ画面は、MCP のつなぎ方を先に、API をあとに案内する。設定に戻れる', async () => {
  const page = await htmlOf(<TokensPage />);
  expect(hrefOf(page, '設定に戻る')).toBe('/settings');
  expect(hrefOf(page, '発行済みを管理')).toBe('#token-list');
  expect(headingsOf(page, 1)).toEqual(['AI とつなぐ（MCP）']);
  expect(headingsOf(page, 2)).toEqual([
    '1. トークンを発行する',
    '2. AI エージェントに設定する',
    'スクリプトやほかのシステムから使う（API）',
    '編集画面から AI にレビューを依頼する',
    '発行したトークン',
  ]);
  expect(hrefOf(page, 'API の仕様書（OpenAPI）を開く')).toBe('/api/v1/openapi.json');
});

it('失効したトークンにも管理番号が表示される', async () => {
  vi.spyOn(api.me.tokens, 'list').mockResolvedValueOnce({ tokens: [], revoked: [revokedToken] });
  const page = await htmlOf(<TokensPage />);
  expect(page.replace(/<[^>]*>/g, '')).toContain('管理番号revoked-1');
});

it('使わなくなったトークンの失効は、発行したトークンがあるときだけ勧める', async () => {
  const advice = '使わなくなったトークンは失効させてください。';
  expect(await htmlOf(<TokensPage />)).toContain(advice);
  vi.spyOn(api.me.tokens, 'list').mockResolvedValueOnce({ tokens: [], revoked: [] });
  const none = await htmlOf(<TokensPage />);
  expect(none).toContain('発行したトークンはありません。');
  expect(none).not.toContain(advice);
});

it('設定は 4 つに分かれ、ほかの画面やメールからのリンクが指す欄がある。ブックマークのページには置かない', async () => {
  const settings = await htmlOf(<SettingsPage searchParams={Promise.resolve({})} />);
  expect(headingsOf(settings, 2)).toEqual(['プロフィール', '表示', '通知', '連携とデータ']);
  expect(headingsOf(settings, 3)).toContain('AI とつなぐ（MCP）');
  expect(hrefOf(settings, 'つなぎ方と API トークン')).toBe('/settings/tokens');
  for (const id of ['profile', 'notification-mails', 'follows', 'reading-records']) {
    expect(settings).toContain(`id="${id}"`);
  }
  // 変えるもののない説明だけのページは、設定に置くと気づかれない（「このサイトについて」と初回の画面に出す）
  expect(settings).not.toContain('/usage-records');
  const bookmarks = await htmlOf(<BookmarksPage searchParams={Promise.resolve({})} />);
  expect(bookmarks).toContain('ブックマークしたノートを検索');
  expect(bookmarks).not.toContain('id="reading-records"');
});

it('ブックマークの一覧のカードに、ブックマークを外すボタンがある', async () => {
  const html = await htmlOf(<BookmarksPage searchParams={Promise.resolve({})} />);
  expect(html).toMatch(/<button[^>]*aria-pressed="true"/);
});

it('更新順のブックマークは続きでも検索でも更新順と保存範囲を保つ', async () => {
  const html = await htmlOf(<BookmarksPage searchParams={Promise.resolve({ sort: 'updated' })} />);
  expect(html).toContain('手順');
  expect(html).toContain('甲 123円');
  expect(html).toContain('/bookmarks?sort=updated&amp;cursor=next');
  expect(html).toContain('name="sort" value="updated"');
  expect(html).toContain('name="scope" value="bookmarks"');
  expect(html).toContain('name="match" value="all"');
});

it('未読とコメント・返信で絞り込むと、続きからも両方を保てて、全件の既読操作は出ない', async () => {
  const list = vi.spyOn(api.notifications, 'list');
  const filters = { unread: 'true', comments: 'true' };
  const html = await htmlOf(
    <NotificationsPage searchParams={Promise.resolve({ ...filters, cursor: 'c' })} />,
  );
  expect(list).toHaveBeenCalledWith({ ...filters, cursor: 'c' });
  expect(hrefOf(html, '先頭に戻る')).toBe('/notifications?unread=true&amp;comments=true');
  expect(hrefOf(html, '未読のみ')).toBe('/notifications?comments=true');
  expect(hrefOf(html, 'コメント・返信のみ')).toBe('/notifications?unread=true');
  expect(html).not.toContain('既読:');
  expect(html).not.toContain('見た:');
});

it.each([{}, { sort: 'updated' }])(
  'どちらの並び順でも、読める範囲の説明を開ける（%j）',
  async (query) => {
    const html = await htmlOf(<BookmarksPage searchParams={Promise.resolve(query)} />);
    expect(html).toContain('aria-label="ブックマークの説明"');
  },
);
