// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const sent = vi.hoisted(() => [] as unknown[]);
vi.mock('../../../lib/api', () => ({
  browserApi: {
    notifications: {
      read: async (input: unknown) => {
        sent.push(input);
        return { unseen: 2, followed: false };
      },
    },
  },
}));

import { unseenNotifications } from '../../../lib/unseen-notifications';
import { NotificationReader } from './notification-reader';

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  root = createRoot(document.body);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('読む画面が見えたら、そのノートの通知を 1 回だけ既読にし、残りの数をベルに出す', async () => {
  await act(async () => root.render(<NotificationReader id="n-1" />));
  await act(async () => vi.runAllTimers());
  await act(async () => root.render(<NotificationReader id="n-1" />));
  await act(async () => vi.runAllTimers());
  expect(sent).toEqual([{ noteId: 'n-1' }]);
  expect(unseenNotifications.get()).toEqual({ unseen: 2, followed: false });
});
