// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../i18n/testing';

const api = vi.hoisted(() => ({ create: vi.fn(), delete: vi.fn(), unreadCount: vi.fn() }));
vi.mock('../lib/api', () => ({
  browserApi: {
    me: { readBatches: { create: api.create, delete: api.delete }, unreadCount: api.unreadCount },
  },
}));
/** 一覧の読み直し */
const router = vi.hoisted(() => ({ refresh: () => {} }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

import { RECOUNT_MS } from './notification-bell';
import { ReadAllUnread } from './read-all-unread';
import { UnreadCount } from './unread-count';

const AT = '2026-12-01T00:00:00.000Z';
let root: Root;
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === name);
const press = (name: string) =>
  act(async () => {
    button(name)?.focus();
    button(name)?.click();
  });
const status = () => document.querySelector('[role=status]')?.textContent;
const show = (listed: boolean) =>
  root.render(
    <WithMessages>
      <UnreadCount initial={0} aiGenerated="hide" />
      <section id="notes-list" tabIndex={-1}>
        <ReadAllUnread listed={listed} openedAt={AT} aiGenerated="hide" />
      </section>
    </WithMessages>,
  );

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  api.create.mockReset().mockResolvedValue({ count: 2 });
  api.delete.mockReset().mockResolvedValue(undefined);
  api.unreadCount.mockReset().mockResolvedValue({ count: 2 });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => show(true));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('一覧に出ている絞り込みで、開いたときまでを既読にし、一覧が空になっても、数と「元に戻す」を残す', async () => {
  router.refresh = () => show(false);
  api.unreadCount.mockResolvedValue({ count: 0 });
  await press('すべて既読にする');
  expect(api.create).toHaveBeenCalledWith({
    batchId: expect.any(String),
    openedAt: AT,
    aiGenerated: 'hide',
  });
  expect(status()).toBe('2 件を既読にしました。');
  expect(button('すべて既読にする')).toBeUndefined();
  expect(document.activeElement?.id).toBe('notes-list');
  expect(document.body.textContent).not.toContain('（');

  router.refresh = () => show(true);
  api.unreadCount.mockResolvedValue({ count: 2 });
  await press('元に戻す');
  expect(api.delete).toHaveBeenCalledWith({ batchId: api.create.mock.calls[0]?.[0].batchId });
  expect(status()).toBe('未読に戻しました。');
  expect(button('元に戻す')).toBeUndefined();
  expect(document.activeElement?.id).toBe('notes-list');
  expect(document.body.textContent).toContain('（2 件）');
});

it('ほかの画面で先に読み終えていたら、元に戻すものがないので「元に戻す」を出さない', async () => {
  api.create.mockResolvedValue({ count: 0 });
  await press('すべて既読にする');
  expect(status()).toBe('すでにすべて既読でした。');
  expect(button('元に戻す')).toBeUndefined();
});

it('できなければ、どちらの操作かが分かるわけを出し、一覧は読み直さない', async () => {
  const refresh = vi.fn();
  router.refresh = refresh;
  api.create.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await press('すべて既読にする');
  const alert = () => document.querySelector('[role=alert]')?.textContent;
  expect(alert()).toContain('既読にできませんでした');
  expect(refresh).not.toHaveBeenCalled();
  await press('すべて既読にする');
  expect(alert()).toBeUndefined();
  expect(refresh).toHaveBeenCalledOnce();
  api.delete.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await press('元に戻す');
  expect(alert()).toContain('未読に戻せませんでした');
  expect(button('元に戻す')).toBeDefined();
  expect(refresh).toHaveBeenCalledOnce();
});

it('応答が届かないまま一覧が空になっても、押し直して初めの分まで元に戻せる', async () => {
  api.create.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await press('すべて既読にする');
  await act(async () => show(false));
  await press('すべて既読にする');
  const [first, second] = api.create.mock.calls.map(([sent]) => sent.batchId);
  expect(second).toBe(first);
  expect(button('すべて既読にする')).toBeUndefined();
  expect(button('元に戻す')).toBeDefined();
});

it('未読の数は 1 分ごとに数え直し、100 件からは 99+ と出す。数えられなければ前の数を残す', async () => {
  const tick = () => act(async () => vi.advanceTimersByTime(RECOUNT_MS));
  expect(api.unreadCount).toHaveBeenLastCalledWith({ aiGenerated: 'hide' });
  api.unreadCount.mockResolvedValue({ count: 99 });
  await tick();
  expect(document.body.textContent).toContain('（99 件）');
  api.unreadCount.mockResolvedValue({ count: 100 });
  await tick();
  expect(document.body.textContent).toContain('（99+ 件）');
  api.unreadCount.mockRejectedValue(new TypeError('Failed to fetch'));
  await tick();
  expect(document.body.textContent).toContain('（99+ 件）');
});
