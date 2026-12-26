import { ORPCError } from '@orpc/client';
import { prerender } from 'react-dom/static';
import { expect, it, vi } from 'vitest';
import { WithMessages } from '../../../../i18n/testing';

const refuse = async () => {
  throw new ORPCError('UNAUTHORIZED', { defined: true });
};
vi.mock('server-only', () => ({}));
vi.mock('next/server', () => ({ connection: async () => {} }));
vi.mock('../../../../lib/api-server', async (original) => ({
  ...(await original<typeof import('../../../../lib/api-server')>()),
  serverApi: async () => ({ me: { notes: { list: refuse } } }),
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

it('ログインしていなければ、ログインしたあとに今日のメモへ戻る', async () => {
  await prerender(
    <WithMessages>
      <TodayNotePage />
    </WithMessages>,
    { onError() {} },
  ).catch(() => {});
  expect(redirected.to).toEqual([`/login?next=${encodeURIComponent('/me/notes/today')}`]);
});
