// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../i18n/testing';
import type { Announcement } from '../lib/api';

const read = vi.hoisted(() => vi.fn());
const me = vi.hoisted(() => ({ id: 'u-1' }));
const at = vi.hoisted(() => ({ path: '/' }));
vi.mock('next/navigation', () => ({ usePathname: () => at.path }));
vi.mock('../lib/api', () => ({
  browserApi: { announcement: read, me: { get: async () => ({ ...me }) } },
}));

import { forgetClosedAnnouncement } from '../lib/announcement';
import { REREAD_MS, SiteAnnouncement } from './site-announcement';

let root: Root;
const start = Date.parse('2026-12-25T00:00:00Z');
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ now: start });
  window.localStorage.clear();
  me.id = 'u-1';
});
afterEach(async () => {
  await close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const answer = (announcement: Announcement | null) => read.mockResolvedValue({ announcement });
const open = () => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  return act(async () =>
    root.render(
      <WithMessages>
        <SiteAnnouncement />
      </WithMessages>,
    ),
  );
};
const close = async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
};
const CLOSED = 'closed-announcement';
/** ほかのタブで、userId の人が閉じた */
const closedElsewhere = (userId: string, id: string) =>
  window.localStorage.setItem(CLOSED, JSON.stringify({ userId, id }));
const wait = () => act(async () => vi.advanceTimersByTimeAsync(REREAD_MS));
const text = () => document.querySelector('[role=status]')?.textContent;
const pressClose = () =>
  act(async () => document.querySelector<HTMLElement>('[aria-label="お知らせを閉じる"]')?.click());

it('開いたままでも、次の読み直しを待たず終了日時に消す', async () => {
  const expiresAt = new Date(start + 60000).toISOString();
  answer({ id: 'deadline', message: '予定', expiresAt });
  await open();
  read.mockRejectedValue(new Error('offline'));
  await act(async () => vi.advanceTimersByTimeAsync(59999));
  expect(text()).toBe('予定');
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(text()).toBeUndefined();
});

it('同じお知らせの期限が延びたら、古い期限では消さず、延長後の期限で消す', async () => {
  const notice = { id: 'extend', message: '点検' };

  answer({ ...notice, expiresAt: new Date(start + REREAD_MS + 1000).toISOString() });
  await open();
  answer({ ...notice, expiresAt: new Date(start + REREAD_MS + 2000).toISOString() });
  await wait();
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(text()).toBe('点検');
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(text()).toBeUndefined();
});

it('開いたときに読み、開いたままでも読み直して、出ていたお知らせを新しい文にし、やめたら消す', async () => {
  answer({ id: 'a-1', message: '今夜停止します' });
  await open();
  expect(text()).toBe('今夜停止します');
  answer({ id: 'a-2', message: '延期しました' });
  await wait();
  expect(text()).toBe('延期しました');
  answer(null);
  await wait();
  expect(text()).toBeUndefined();
});

it('閉じたお知らせは、開き直しても出さない。文が変わったら出す', async () => {
  answer({ id: 'b-1', message: '今夜停止します' });
  await open();
  expect(document.body.textContent).toContain('このブラウザーでのみ非表示');
  await pressClose();
  expect(text()).toBeUndefined();
  await close();
  await open();
  expect(text()).toBeUndefined();
  answer({ id: 'b-2', message: '延期しました' });
  await wait();
  expect(text()).toBe('延期しました');
});

it('ほかのタブで閉じたら消し、古いお知らせをあとから閉じても、新しいお知らせを閉じた記録を残す。ログアウトで消せば、次の人にまた出す', async () => {
  answer({ id: 'c-1', message: '今夜停止します' });
  await open();
  closedElsewhere('u-1', 'c-1');
  await act(async () => window.dispatchEvent(new Event('storage')));
  expect(text()).toBeUndefined();
  forgetClosedAnnouncement();
  await close();
  await open();
  expect(text()).toBe('今夜停止します');
  closedElsewhere('u-1', 'c-2');
  await pressClose();
  expect(JSON.parse(window.localStorage.getItem(CLOSED) ?? '')).toEqual({
    userId: 'u-1',
    id: 'c-2',
  });
});

it('前の人がログアウトせずに離れても、次にログインした人には出し、その人が閉じれば出さない', async () => {
  answer({ id: 'f-1', message: '今夜停止します' });
  await open();
  await pressClose();
  await close();
  me.id = 'u-2';
  await open();
  expect(text()).toBe('今夜停止します');
  await pressClose();
  expect(text()).toBeUndefined();
  await close();
  await open();
  expect(text()).toBeUndefined();
});

it('ログインしていなくても開ける画面には出さない', async () => {
  answer({ id: 'c-3', message: '今夜停止します' });
  at.path = '/login';
  await open();
  expect(text()).toBeUndefined();
  at.path = '/';
});

it('閉じたことをブラウザーに残せなくても閉じられる', async () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('使えない');
  });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('使えない');
  });
  answer({ id: 'c-4', message: '今夜停止します' });
  await open();
  await pressClose();
  expect(text()).toBeUndefined();
});

it('読めなかったときは、出ているお知らせを残す', async () => {
  answer({ id: 'd-1', message: '今夜停止します' });
  await open();
  read.mockRejectedValue(new Error('届かない'));
  await wait();
  expect(text()).toBe('今夜停止します');
});

it('URL だけをリンクにし、続く句読点はリンクに入れない', async () => {
  answer({
    id: 'e-1',
    message:
      '詳しくは https://example.com/a?b=1、または https://example.com/A_(B)を。(https://example.com/c.) <https://example.com/d> https://日本語.jp、https://example.com/e javascript:alert(1)',
  });
  await open();
  expect([...document.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
    'https://example.com/a?b=1',
    'https://example.com/A_(B)',
    'https://example.com/c',
    'https://example.com/d',
    'https://example.com/e',
  ]);
});
