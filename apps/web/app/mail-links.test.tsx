import { ORPCError } from '@orpc/client';
import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { beforeEach, expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../i18n/testing';
import ja from '../messages/ja.json';

const refuse = async () => {
  throw new ORPCError('UNAUTHORIZED', { defined: true });
};
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: async () => new Map() }));
vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: Parameters<typeof wordsIn>[0]) => wordsIn(namespace),
  getLocale: async () => 'ja',
  getTimeZone: async () => 'Asia/Tokyo',
  getMessages: async () => ja,
}));
vi.mock('../lib/api-server', async (original) => ({
  ...(await original<typeof import('../lib/api-server')>()),
  serverApi: async () => ({
    me: { get: refuse, insights: refuse, follows: { list: refuse } },
    notes: { get: refuse },
  }),
}));
const redirected = vi.hoisted(() => new Set<string>());
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh() {} }),
  redirect: (path: string) => {
    redirected.add(path);
    throw new Error('redirect');
  },
}));

import MyPage from './me/page';
import NotePage from './notes/[id]/page';
import SettingsPage from './settings/page';

type Query = Record<string, string>;

const note = (query: Query) => (
  <NotePage params={Promise.resolve({ id: 'n-1' })} searchParams={Promise.resolve(query)} />
);

beforeEach(() => redirected.clear());

it.each<[string, (query: Query) => ReactNode, Query, string]>([
  ['設定', (q) => <SettingsPage searchParams={Promise.resolve(q)} />, {}, '/settings?'],
  ['マイページ', (q) => <MyPage searchParams={Promise.resolve(q)} />, {}, '/me?'],
  ['ノート', note, {}, '/notes/n-1?'],
  ['コメント', note, { comment: 'c-1' }, '/notes/n-1?comment=c-1&'],
])(
  '%s を通知のメールのリンクで開いてログインが切れていたら、メールの印を残したまま戻る',
  async (_, page, query, next) => {
    await prerender(<WithMessages>{page({ ...query, via: 'mail' })}</WithMessages>, {
      onError() {},
    }).catch(() => {});
    expect([...redirected]).toEqual([`/login?next=${encodeURIComponent(`${next}via=mail`)}`]);
  },
);
