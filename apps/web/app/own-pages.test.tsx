import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../i18n/testing';
import ja from '../messages/ja.json';

const alice = { id: 'u-1', handle: 'alice', displayName: 'アリス', email: null, disabled: false };
const bob = { ...alice, id: 'u-2', handle: 'bob', displayName: 'ボブ' };
/** 人のページに並ぶノート。題がなく、まだ公開していない */
const untitled = (id: string) => ({
  id,
  number: 1,
  title: '',
  emoji: null,
  tags: [],
  author: alice,
  updatedAt: '2026-11-26T01:00:00Z',
  published: false,
  visibility: 'public',
  status: 'current',
  aiGenerated: false,
  likeCount: 0,
  commentCount: 0,
});
const profile = { role: 'member', introduction: null, pickedNotes: [] };
const api = {
  me: {
    get: async () => ({ ...alice, ...profile }),
    insights: async () => ({
      contributions: [],
      contributionPeriod: { from: '2025-11-27', to: '2026-11-26' },
      months: [],
      notes: [],
    }),
    follows: {
      list: async () => ({
        tags: [],
        authors: [],
        mutedTags: [],
        mutedAuthors: [],
        mutedNotes: [],
      }),
    },
    drafts: async () => ({
      drafts: [
        { id: 'n-1', title: '', provisionalTitle: '打ち合わせのメモ' },
        { id: 'n-2', title: '', provisionalTitle: null },
      ],
    }),
    tasks: async () => ({
      notes: [
        {
          id: 'n-1',
          title: '準備',
          provisionalTitle: null,
          updatedAt: '2026-11-26T01:00:00Z',
          tasks: ['会場を取る', '会場を取る'],
          version: 3,
          taskLines: [2, 17],
        },
      ],
      nextCursor: null,
    }),
  },
  users: {
    get: async ({ handle }: { handle: string }) => ({
      ...(handle === 'alice' ? alice : bob),
      ...profile,
    }),
    commonGround: async () => ({ items: [] }),
  },
  notes: { list: async () => ({ notes: [untitled('n-1'), untitled('n-2')], nextCursor: null }) },
  tags: { list: async () => ({ tags: [] }) },
};
vi.mock('server-only', () => ({}));
vi.mock('../lib/api-server', async (original) => ({
  ...(await original<typeof import('../lib/api-server')>()),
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
  usePathname: () => '/',
}));

import OpenTasksPage from './me/notes/tasks/page';
import MyPage from './me/page';
import UserPage from './users/[handle]/page';

async function htmlOf(page: ReactNode) {
  const { prelude } = await prerender(<WithMessages>{page}</WithMessages>);
  return await new Response(prelude).text();
}

/** 題の代わりとして薄く出している、下書きを開くリンクの数 */
const mutedTitles = (html: string) =>
  [...html.matchAll(/<a [^>]*href="\/notes\/n-\d\/edit"[^>]*>/g)].filter(([tag]) =>
    /\btext-muted\b/.test(tag),
  ).length;

/** 下書きを開くリンクの文字。書く画面に移ることを伝える読み上げの文は除く */
const draftTitles = (html: string) =>
  [...html.matchAll(/<a [^>]*href="\/notes\/n-\d\/edit"[^>]*>([^<]*)/g)].map(([, text]) => text);

it('マイページの「自分のノート」は、自分のノートの一覧を開く', async () => {
  const html = await htmlOf(<MyPage />);
  const [, href] = /<a [^>]*href="([^"]*)"[^>]*>(?:(?!<\/a>).)*自分のノート/.exec(html) ?? [];
  expect(href).toBe('/me/notes');
});

const userPage = (handle: string) => (
  <UserPage params={Promise.resolve({ handle })} searchParams={Promise.resolve({})} />
);

it('自分の人のページでは、題のない下書きを仮見出しで見分けられる。仮見出しがなければ「無題」と出す', async () => {
  expect(draftTitles(await htmlOf(userPage('alice')))).toEqual(['打ち合わせのメモ', '無題']);
});

it('ほかの人のページには、自分の下書きの仮見出しを使わない', async () => {
  expect(draftTitles(await htmlOf(userPage('bob')))).toEqual(['無題', '無題']);
});

it('題のないノートを薄く出すのは、仮見出しのときだけにする', async () => {
  expect(mutedTitles(await htmlOf(userPage('alice')))).toBe(1);
  expect(mutedTitles(await htmlOf(userPage('bob')))).toBe(0);
});

it('未完了タスクの一覧は、ノートを ul の直下の li に並べる', async () => {
  const html = await htmlOf(<OpenTasksPage searchParams={Promise.resolve({})} />);
  expect(html).toMatch(/href="\/me\/notes\/n-1#task-3-2"[^>]*>会場を取る.*?2 行目<\/span><\/a>/);
  expect(html).toMatch(/href="\/me\/notes\/n-1#task-3-17"[^>]*>会場を取る.*?17 行目<\/span><\/a>/);
  expect(html).not.toMatch(/<ul[^>]*>\s*<ul/);
});
