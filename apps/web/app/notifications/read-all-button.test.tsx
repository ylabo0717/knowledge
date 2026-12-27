// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';

const read = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', () => ({ browserApi: { notifications: { read } } }));
/** 一覧の読み直し。未読がなくなり、ボタンが消える */
const refresh = vi.hoisted(() => ({ current: () => {} }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => refresh.current() }),
}));

const arrival = vi.hoisted(() => ({ current: vi.fn((): string | null => 'push') }));
vi.mock('../new-note-link', () => ({ arrival }));

import { unseenNotifications } from '../../lib/unseen-notifications';
import { ReadAllButton } from './read-all-button';
import { RefreshNotifications } from './refresh-notifications';

let root: Root;
beforeEach(() => {
  read.mockReset().mockResolvedValue({ unseen: 0, unread: 0, followed: false });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('すべて既読にしてボタンが消えたら、フォーカスをページの見出しに移す', async () => {
  const page = (unread: boolean) => (
    <WithMessages>
      <RefreshNotifications />
      <h1 id="notifications-title" tabIndex={-1}>
        通知
      </h1>
      {unread && (
        <ReadAllButton unreadOnPage shown={{ through: 'nt-1' }} headingId="notifications-title" />
      )}
    </WithMessages>
  );
  await act(async () => root.render(page(true)));
  refresh.current = () => root.render(page(false));
  await act(async () => document.querySelector('button')?.click());
  expect(document.querySelector('button')).toBeNull();
  expect(document.activeElement?.id).toBe('notifications-title');
});

it('既読にできなければ、読み直さずにわけを出し、もう一度押してできたら消す', async () => {
  const refreshed = vi.fn();
  refresh.current = refreshed;
  read.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await act(async () =>
    root.render(
      <WithMessages>
        <RefreshNotifications />
        <ReadAllButton unreadOnPage shown={{ through: 'nt-1' }} headingId="notifications-title" />
      </WithMessages>,
    ),
  );
  const press = () => act(async () => document.querySelector('button')?.click());
  await press();
  expect(document.querySelector('[role=alert]')?.textContent).toContain('既読にできませんでした');
  expect(refreshed).not.toHaveBeenCalled();
  await press();
  expect(document.querySelector('[role=alert]')).toBeNull();
  expect(refreshed).toHaveBeenCalledOnce();
});

it.each(['traverse', null])(
  '戻るか移動の種類が不明なら、行と一括ボタンを一度だけ取り直す（%s）',
  async (kind) => {
    arrival.current.mockReturnValue(kind);
    const refreshed = vi.fn();
    refresh.current = refreshed;
    await act(async () => root.render(<RefreshNotifications />));
    await act(async () => root.render(<RefreshNotifications />));
    arrival.current.mockReturnValue('push');
    expect(refreshed).toHaveBeenCalledOnce();
  },
);

it('今のページがすべて既読でも、ほかのページに未読が残っていれば一括ボタンを出す', async () => {
  await unseenNotifications.track(Promise.resolve({ unseen: 0, unread: 3, followed: false }));
  await act(async () =>
    root.render(
      <WithMessages>
        <ReadAllButton
          unreadOnPage={false}
          shown={{ through: 'nt-1' }}
          headingId="notifications-title"
        />
      </WithMessages>,
    ),
  );
  expect(document.querySelector('button')?.textContent).toBe('すべて既読にする');
  await act(async () => {
    await unseenNotifications.track(Promise.resolve({ unseen: 0, unread: 0, followed: false }));
  });
  expect(document.querySelector('button')).toBeNull();
});
