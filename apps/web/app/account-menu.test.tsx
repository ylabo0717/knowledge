// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../i18n/testing';
import type { DraftItem } from '../lib/api';
import { registerPendingSave } from '../lib/pending-saves';
import { READING_KEY } from '../lib/reading-marks';
import { asksBeforeUnload } from '../lib/testing/asks-before-unload';
import { UnsavedMark } from '../lib/unsaved-mark';
import { AccountMenu } from './account-menu';
import { CornerNotices } from './corner-notices';

const me = vi.hoisted(() => ({
  locale: null as 'ja' | 'en' | null,
  role: 'member' as 'member' | 'admin',
}));
const recent = vi.hoisted(() => ({ drafts: [] as DraftItem[] }));
vi.mock('../lib/api', () => ({
  browserApi: {
    announcement: async () => ({ announcement: null }),
    auth: { logout: async () => undefined },
    me: {
      get: async () => ({ id: 'u-1', displayName: '佐藤 美紀', disabled: false, ...me }),
      drafts: async () => recent,
    },
  },
}));

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // biome-ignore lint/suspicious/noDocumentCookie: 前のテストが書いた Cookie を消す
  document.cookie = 'knowledge-locale=; Max-Age=0';
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  recent.drafts = [];
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it.each([
  [
    'ほかの端末で選んだ言語がこの画面と違えば、次に開く画面のために Cookie に写す',
    'en',
    'knowledge-locale=en',
  ],
  ['言語をまだ選んでいなければ、Cookie に写さない', null, ''],
] as const)('%s', async (_, locale, cookie) => {
  me.locale = locale;
  await act(async () =>
    root.render(
      <WithMessages>
        <AccountMenu />
      </WithMessages>,
    ),
  );
  expect(document.querySelector('button')?.getAttribute('aria-label')).toContain('佐藤 美紀');
  expect(document.cookie).toBe(cookie);
});

it('同じ題の下書きが並んでも、それぞれのノートの番号で見分けられる', async () => {
  const draft: DraftItem = {
    id: 'n-1',
    number: 12,
    title: '定例',
    aiGenerated: false,
    provisionalTitle: null,
    excerpt: null,
    publishedRevision: null,
    lastEditedByType: 'human',
    updatedAt: '2026-11-26T01:00:00Z',
  };
  recent.drafts = [draft, { ...draft, id: 'n-2', number: 34 }];
  await act(async () =>
    root.render(
      <WithMessages>
        <AccountMenu />
      </WithMessages>,
    ),
  );
  await act(async () => document.querySelector('button')?.click());
  const numbers = [...document.querySelectorAll('[role=menuitem]')]
    .filter((item) => item.textContent?.startsWith('定例'))
    .map((item) => [
      item.getAttribute('href'),
      [...item.querySelectorAll('span')].find((el) => /^#\d+$/.test(el.textContent ?? ''))
        ?.textContent,
    ]);
  expect(numbers).toEqual([
    ['/notes/n-1/edit', '#12'],
    ['/notes/n-2/edit', '#34'],
  ]);
});

it.each([
  ['admin', true],
  ['member', false],
] as const)('メニューに「管理画面」を出すのは管理者だけ（%s）', async (role, shown) => {
  me.locale = null;
  me.role = role;
  await act(async () =>
    root.render(
      <WithMessages>
        <AccountMenu />
      </WithMessages>,
    ),
  );
  await act(async () => document.querySelector('button')?.click());
  const items = [...document.querySelectorAll('[role=menuitem]')];
  const hrefs = items.map((el) => el.getAttribute('href'));
  expect(hrefs).toContain('/settings');
  // つなぎ方は、設定を開かなくても、だれでもメニューから開ける
  const connect = items.find((el) => el.textContent === 'AI とつなぐ（MCP）');
  expect(connect?.getAttribute('href')).toBe('/settings/tokens');
  const about = items.find((el) => el.textContent === 'このサイトについて');
  expect(about?.getAttribute('href')).toBe('/about');
  expect(hrefs.includes('/admin')).toBe(shown);
});

it('ログアウトできなかったわけは、スクロールやボタンを押した途中では消さず、クリックが確定したら消す', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  const unregister = registerPendingSave(
    async () => false,
    () => 'n-1',
  );
  await act(async () =>
    root.render(
      <WithMessages>
        <AccountMenu />
        <CornerNotices />
      </WithMessages>,
    ),
  );
  const alert = () => document.querySelector('[role=alert]')?.textContent;
  const menu = document.querySelector('button');
  await act(async () => menu?.click());
  const logOut = [...document.querySelectorAll<HTMLElement>('[role=menuitem]')].find((el) =>
    el.textContent?.includes('ログアウト'),
  );
  // エージェントが押すと、人のセッションが切れる
  expect(logOut?.hasAttribute('data-agent-hidden')).toBe(true);
  await act(async () => logOut?.click());
  unregister();
  expect(alert()).toContain('ログアウトしませんでした');
  // 画面を指で送るだけなら、まだ知らせを読める
  for (const type of ['pointerdown', 'pointercancel']) {
    await act(async () => document.body.dispatchEvent(new MouseEvent(type, { bubbles: true })));
  }
  expect(alert()).toContain('ログアウトしませんでした');
  await act(async () => menu?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
  expect(alert()).toContain('ログアウトしませんでした');
  await act(async () => menu?.click());
  expect(menu?.getAttribute('aria-expanded')).toBe('true');
  expect(alert()).toBeUndefined();
});

it('ログアウトすると、保存していない変更があっても止めず、この端末に残した読み位置とお知らせを閉じた記録を消して、ログインの画面へ移る', async () => {
  const replace = vi.fn();
  vi.stubGlobal('location', { replace });
  window.localStorage.setItem(READING_KEY, '{}');
  window.localStorage.setItem('closed-announcement', '{}');
  await act(async () =>
    root.render(
      <WithMessages>
        <AccountMenu />
        <UnsavedMark />
      </WithMessages>,
    ),
  );
  await act(async () => document.querySelector('button')?.click());
  const logOut = [...document.querySelectorAll<HTMLElement>('[role=menuitem]')].find((el) =>
    el.textContent?.includes('ログアウト'),
  );
  await act(async () => logOut?.click());
  expect(replace).toHaveBeenCalledWith('/login');
  expect(asksBeforeUnload()).toBe(false);
  expect(window.localStorage.getItem(READING_KEY)).toBeNull();
  expect(window.localStorage.getItem('closed-announcement')).toBeNull();
});
