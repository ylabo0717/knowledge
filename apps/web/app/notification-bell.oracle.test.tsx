// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../i18n/testing';

const api = vi.hoisted(() => ({ unread: 0, followed: false, requests: 0 }));
vi.mock('../lib/api', () => ({
  browserApi: {
    notifications: {
      count: async () => ({ unseen: 0, unread: api.unread, followed: api.followed }),
      list: async () => ({ items: [], followed: null, nextCursor: null }),
    },
    operationRequests: {
      waiting: async () => ({
        requests: Array.from({ length: api.requests }, (_, i) => ({
          id: `r-${i}`,
          operation: 'notes.publish',
          note: { number: i + 1, title: '手順' },
          tokenName: 'エージェント',
          expiresAt: '2026-12-22T01:30:00Z',
        })),
      }),
    },
  },
}));

import { NotificationBell } from './notification-bell';

const histories = [0, 1, 99, 100].flatMap((unread) =>
  [false, true].flatMap((followed) =>
    [0, 1, 2].map((requests) => ({ unread, followed, requests })),
  ),
);

oracleProperty({
  id: 'bell-requests',
  owns: [
    'app/notification-bell.tsx#NotificationBell',
    'app/notification-bell.tsx#WaitingRequests',
    'lib/waiting-requests.ts#createWaitingRequests',
  ],
  law: {
    statement:
      '本人の実行を待っている AI からの依頼があれば、未読の通知やフォロー中の新着の有無によらず、ベルの名前に依頼の数が出て、重ねる数にも足され、ベルから依頼の画面を 1 件ずつ開ける。なければ、未読の数か、フォロー中の新着だけを示す',
    authority: 'issue #561 の完了条件（W03）',
    limits:
      '未読 0・1・99・100 件、フォロー中の新着のありなし、依頼 0〜2 件。どれを待っている依頼と数えるかは、API の共通テストとオラクルで確かめる',
  },
  histories,
  label: ({ unread, followed, requests }) => `未読${unread}・新着${followed}・依頼${requests}`,
  model: ({ unread, followed, requests }) => {
    const capped = (count: number) => (count > 99 ? '99+' : String(count));
    const parts = [
      ...(unread > 0 ? [`未読 ${capped(unread)} 件`] : []),
      ...(requests > 0 ? [`AI からの依頼 ${requests} 件`] : []),
    ];
    const inside =
      parts.length > 0 ? `（${parts.join('、')}）` : followed ? '（フォロー中の新着あり）' : '';
    return {
      名前: `通知${inside}`,
      重ねる数: unread + requests > 0 ? capped(unread + requests) : '',
      開ける依頼: Array.from({ length: requests }, (_, i) => `/requests/r-${i}`),
    };
  },
  driver: async (given, observe) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    Object.assign(api, given);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <WithMessages>
            <NotificationBell />
          </WithMessages>,
        ),
      );
      const bell = host.querySelector<HTMLElement>('button[aria-haspopup]');
      const name = bell?.getAttribute('aria-label');
      const badge = host.querySelector('[aria-hidden=true]:not(svg)')?.textContent ?? '';
      await act(async () => bell?.click());
      observe('ベル', {
        名前: name,
        重ねる数: badge,
        開ける依頼: [...document.querySelectorAll('a[href^="/requests/"]')].map((a) =>
          a.getAttribute('href'),
        ),
      });
    } catch (error) {
      observe('ベル', { 例外: String(error) });
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  },
  check: (_, trace, expected) =>
    differs('ベル', '待っている依頼に気づいて開ける', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '依頼を数に足さない',
      history: { enumerated: '未読1・新着false・依頼1' },
      law: '待っている依頼に気づいて開ける',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), 重ねる数: '1' } })),
    },
  ],
});
