import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../i18n/testing';

/** 続きの位置（cursor）が壊れているときの API */
const refuse = async () => {
  throw new Error('400');
};
const counts = { all: 3, unpublished: 1, public: 1, private: 1, tags: [] };
vi.mock('server-only', () => ({}));
vi.mock('../lib/api-server', async (original) => ({
  ...(await original<typeof import('../lib/api-server')>()),
  serverApi: async () => ({
    me: {
      tasks: refuse,
      notes: { list: refuse, counts: async () => counts },
    },
  }),
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: Parameters<typeof wordsIn>[0]) => wordsIn(namespace),
  getLocale: async () => 'ja',
  getTimeZone: async () => 'Asia/Tokyo',
}));
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh() {} }),
}));

import { ownNotesView } from './me/notes/own-notes';
import OpenTasksPage from './me/notes/tasks/page';

/** 描いた HTML の案内（alert）の中の、リンクの名前と行き先 */
async function linksInAlert(page: ReactNode) {
  const { prelude } = await prerender(<WithMessages>{page}</WithMessages>);
  const html = await new Response(prelude).text();
  const alert = /<[^>]*role="alert".*/s.exec(html)?.[0].split('<button')[0];
  if (alert === undefined) throw new Error('案内がない');
  return [...alert.matchAll(/<a [^>]*href="([^"]*)"[^>]*>([^<]*)/g)].map(([, href, name]) => ({
    href: href?.replaceAll('&amp;', '&'),
    name,
  }));
}

const searchParams = (params: Record<string, string>) => Promise.resolve(params);

it('未完了タスクの続きを読めなければ、先頭から読み込める', async () => {
  const page = <OpenTasksPage searchParams={searchParams({ cursor: 'garbage' })} />;
  expect(await linksInAlert(page)).toEqual([{ href: '/me/notes/tasks', name: '先頭から読み込む' }]);
});

it('自分のノートの続きを読めなければ、絞り込みと検索の言葉と開いているノートを残して先頭から読み込める', async () => {
  const { list } = await ownNotesView({ state: 'public', q: 'VPN', cursor: 'garbage' }, 'n-1');
  expect(await linksInAlert(list)).toEqual([
    { href: '/me/notes/n-1?state=public&q=VPN', name: '先頭から読み込む' },
  ]);
});

it('先頭のページを読めなかったときは、案内だけを出し、同じページへのリンクは出さない', async () => {
  expect(await linksInAlert((await ownNotesView({ state: 'all' })).list)).toEqual([]);
});
