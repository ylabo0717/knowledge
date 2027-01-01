// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../i18n/testing';
import type { FollowNews, Notification, WaitingRequest } from '../lib/api';

const api = vi.hoisted(() => ({
  unread: 0,
  followed: null as FollowNews | null,
  items: [] as Notification[],
  sent: [] as unknown[],
  lost: false,
  requests: [] as WaitingRequest[],
}));
vi.mock('../lib/api', () => ({
  browserApi: {
    operationRequests: { waiting: async () => ({ requests: api.requests }) },
    notifications: {
      count: async () => ({
        unseen: api.unread,
        unread: api.unread,
        followed: api.followed !== null,
      }),
      list: async () => ({
        items: api.items,
        followed: api.followed,
        nextCursor: null,
      }),
      seen: async (input: unknown) => {
        api.sent.push({ seen: input });
        return { unseen: 0, unread: api.unread, followed: false };
      },
      read: async (input: unknown) => {
        if (api.lost) throw new TypeError('Failed to fetch');
        api.sent.push({ read: input });
        api.unread = 0;
        api.items = api.items.map((item) => ({ ...item, read: true }));
        return { unseen: 0, unread: 0, followed: false };
      },
    },
  },
}));

import { FollowNewsReader, NotificationBell, RECOUNT_MS } from './notification-bell';

const like: Notification = {
  id: 'nt-1',
  kind: 'like',
  at: '2026-12-22T01:00:00Z',
  read: false,
  note: { id: 'n-1', title: '手順' },
  count: 2,
  commentId: null,
  onComment: false,
  excerpt: '',
};

let root: Root;
const bell = () => document.querySelector<HTMLElement>('button[aria-haspopup]');
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === name);

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({
    toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'],
  });
  Object.assign(api, {
    unread: 1,
    items: [like],
    followed: null,
    sent: [],
    lost: false,
    requests: [],
  });
  const container = document.createElement('div');
  document.body.replaceChildren(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <WithMessages>
        <NotificationBell />
      </WithMessages>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('未読の数をボタンの名前に添え、見えている間 1 分ごとに数え直す', async () => {
  expect(bell()?.getAttribute('aria-label')).toBe('通知（未読 1 件）');
  api.unread = 2;
  await act(async () => vi.advanceTimersByTime(RECOUNT_MS));
  expect(bell()?.getAttribute('aria-label')).toBe('通知（未読 2 件）');
});

it('すべて既読にできなければ、未読のまま、わけを出す', async () => {
  await act(async () => bell()?.click());
  api.lost = true;
  await act(async () => button('すべて既読にする')?.click());
  expect(document.querySelector('[role=alert]')?.textContent).toContain('既読にできませんでした');
  api.lost = false;
  await act(async () => button('すべて既読にする')?.click());
  expect(document.querySelector('[role=alert]')).toBeNull();
  expect(button('すべて既読にする')).toBeUndefined();
});

it('ベルを開いても「すべて既読にする」まで未読の数を残す', async () => {
  expect(api.sent).toEqual([]);
  await act(async () => bell()?.click());
  expect(api.sent).toEqual([{ seen: { through: 'nt-1' } }]);
  expect(bell()?.getAttribute('aria-label')).toBe('通知（未読 1 件）');
  const row = () => document.querySelector('a[href="/notes/n-1"]')?.textContent;
  expect(row()).toBe('未読: 「手順」にいいねが 2 件付きました');
  await act(async () => button('すべて既読にする')?.click());
  expect(api.sent).toEqual([{ seen: { through: 'nt-1' } }, { read: { through: 'nt-1' } }]);
  expect(bell()?.getAttribute('aria-label')).toBe('通知');
  expect(row()).toBe('「手順」にいいねが 2 件付きました');
  expect(button('すべて既読にする')).toBeUndefined();
});

it('メンションの行には、呼んだ所の文を添える', async () => {
  api.items = [
    {
      ...like,
      kind: 'mention',
      actor: { id: 'u-2', handle: 'bob', displayName: '田中', disabled: false },
      actorType: 'human',
      excerpt: '@alice 見てください',
      quoteExcerpt: null,
      onComment: false,
    },
  ];
  await act(async () => bell()?.click());
  const row = document.querySelector('a[href="/notes/n-1"]');
  expect(row?.textContent).toContain(
    '未読: 田中さんが「手順」であなたにメンションしました @alice 見てください',
  );
  expect(row?.nextElementSibling?.textContent).toBe('@alice 見てください');
});

it('本文の文を選んで書いたコメントの行には、選んだ文を引用にして、コメントの前に添える', async () => {
  api.items = [
    {
      ...like,
      kind: 'comment',
      commentId: 'c-1',
      actor: { id: 'u-2', handle: 'bob', displayName: '田中', disabled: false },
      actorType: 'human',
      excerpt: '木曜では？',
      quoteExcerpt: '<b>金曜</b>に出す',
    },
  ];
  await act(async () => bell()?.click());
  const quote = document.querySelector('a[href="/notes/n-1?comment=c-1"]')?.nextElementSibling;
  expect(quote?.tagName).toBe('BLOCKQUOTE');
  expect(quote?.textContent).toBe('<b>金曜</b>に出す');
  expect(quote?.nextElementSibling?.textContent).toBe('木曜では？');
});

it('フォロー中の新着だけなら数を出さずに印を付け、開くと 1 行にまとめて並べ、そこまでを見たことにする', async () => {
  api.unread = 0;
  api.items = [];
  api.followed = {
    count: 4,
    at: '2026-12-22T02:00:00Z',
    through: 7,
    tags: [{ name: 'react', count: 4 }],
    authors: [],
  };
  await act(async () => vi.advanceTimersByTime(RECOUNT_MS));
  expect(bell()?.getAttribute('aria-label')).toBe('通知（フォロー中の新着あり）');
  await act(async () => bell()?.click());
  expect(api.sent).toEqual([{ seen: { followedThrough: 7 } }]);
  expect(bell()?.getAttribute('aria-label')).toBe('通知');
  expect(document.querySelector('a[href="/?list=following"]')?.textContent).toBe(
    '未読: フォロー中の新着が 4 件',
  );
});

it('トップの「フォロー中」が見えたら、フォロー中の新着をそこまで既読にする', async () => {
  await act(async () =>
    root.render(
      <WithMessages>
        <FollowNewsReader through={7} />
      </WithMessages>,
    ),
  );
  await act(async () => vi.advanceTimersByTime(0));
  expect(api.sent).toEqual([{ read: { followedThrough: 7 } }]);
});

it.each(['comment', 'reply', 'mention', 'like'] as const)(
  '同じ人が同じノートに書いた内容を通知のリンクで区別できる（%s）',
  async (kind) => {
    const excerpts = ['南館', '東館'];
    api.items = excerpts.map((excerpt, index) => ({
      id: excerpt,
      commentId: `c-${index}`,
      at: like.at,
      read: false,
      note: like.note,
      kind,
      count: 2,
      onComment: true,
      actor: { id: 'u', handle: 'sato', displayName: '佐藤', disabled: false },
      actorType: 'human',
      quoteExcerpt: null,
      excerpt,
    }));
    await act(async () => bell()?.click());
    for (const [index, excerpt] of excerpts.entries()) {
      const link = document.querySelector(`a[href="/notes/n-1?comment=c-${index}"]`);
      const time = link?.parentElement?.querySelector('time');
      expect(time?.closest('[aria-hidden="true"]')).toBeTruthy();
      expect(link?.textContent).toContain(time?.title);
      expect(link?.textContent).toContain(excerpt);
      expect(link?.nextElementSibling?.getAttribute('aria-hidden')).toBe('true');
    }
  },
);

it('同じノートの通知が複数あっても、押した行だけ既読にする', async () => {
  api.items = [like, { ...like, id: 'nt-2' }];
  await act(async () => bell()?.click());
  const links = document.querySelectorAll<HTMLAnchorElement>('a[href="/notes/n-1"]');
  const second = links[1];
  second?.addEventListener('click', (event) => event.preventDefault());
  await act(async () => second?.click());
  expect(api.sent).toEqual([{ seen: { through: 'nt-1' } }, { read: { notificationId: 'nt-2' } }]);
});

it('待っている AI からの依頼を、すべて既読にしても残し、開いたときと 1 分ごとに読み直す', async () => {
  const waiting = { tokenName: 'エージェント', expiresAt: '2026-12-22T01:30:00Z' };
  api.requests = [
    { id: 'r-1', operation: 'notes.publish', note: { number: 12, title: '手順' }, ...waiting },
    { id: 'r-2', operation: 'me.exportZip', note: null, ...waiting },
    { id: 'r-3', operation: 'notes.publish', note: { number: 13, title: '' }, ...waiting },
  ];
  await act(async () => vi.advanceTimersByTime(RECOUNT_MS));
  expect(bell()?.getAttribute('aria-label')).toBe('通知（未読 1 件、AI からの依頼 3 件）');
  await act(async () => bell()?.click());
  const request = (id = 'r-1') => document.querySelector(`a[href="/requests/${id}"]`)?.textContent;
  expect(request()).toMatch(/^ノートを公開#12 手順「エージェント」からの依頼/);
  // 同じトークンからの依頼でも、何をするかと、どのノートかで見分けられる
  expect(request('r-3')).toMatch(/^ノートを公開#13 無題「エージェント」からの依頼/);
  expect(request('r-2')).toMatch(/^自分のノートの ZIP を渡す「エージェント」からの依頼/);
  await act(async () => button('すべて既読にする')?.click());
  expect(bell()?.getAttribute('aria-label')).toBe('通知（AI からの依頼 3 件）');
  expect(request()).toBeDefined();
  api.requests = [];
  await act(async () => vi.advanceTimersByTime(RECOUNT_MS));
  expect(bell()?.getAttribute('aria-label')).toBe('通知');
  expect(request()).toBeUndefined();
});

it('開いたときに、待っている依頼を読み直す', async () => {
  api.requests = [
    {
      id: 'r-1',
      operation: 'notes.publish',
      note: null,
      tokenName: 'エージェント',
      expiresAt: '2026-12-22T01:30:00Z',
    },
  ];
  await act(async () => bell()?.click());
  expect(bell()?.getAttribute('aria-label')).toBe('通知（未読 1 件、AI からの依頼 1 件）');
});
