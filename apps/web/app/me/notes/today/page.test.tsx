import { ORPCError } from '@orpc/client';
import { prerender } from 'react-dom/static';
import { beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../../i18n/testing';

const me = vi.hoisted(() => ({ get: vi.fn(), list: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('next/server', () => ({ connection: async () => {} }));
vi.mock('../../../../lib/api-server', async (original) => ({
  ...(await original<typeof import('../../../../lib/api-server')>()),
  serverApi: async () => ({ me: { get: me.get, notes: { list: me.list } } }),
}));
const redirected = vi.hoisted(() => ({ to: [] as string[] }));
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  redirect: (path: string) => {
    redirected.to.push(path);
    throw new Error('redirect');
  },
}));

import TodayNotePage from './page';

beforeEach(() => {
  redirected.to = [];
});
const open = () =>
  prerender(
    <WithMessages>
      <TodayNotePage />
    </WithMessages>,
    { onError() {} },
  ).catch(() => {});

it('ログインしていなければ、ログインしたあとに今日のメモへ戻る', async () => {
  me.get.mockRejectedValueOnce(new ORPCError('UNAUTHORIZED', { defined: true }));
  await open();
  expect(redirected.to).toEqual([`/login?next=${encodeURIComponent('/me/notes/today')}`]);
});

it('全体設定の時間帯を読めなければ、ほかの時間帯の日のメモへ移らない', async () => {
  me.get.mockRejectedValueOnce(new ORPCError('SERVICE_UNAVAILABLE', { status: 503 }));
  me.list.mockResolvedValue({ notes: [], nextCursor: null, highlights: [] });
  await open();
  expect(redirected.to).toEqual([]);
});
