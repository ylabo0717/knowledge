// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../i18n/testing';
import { setLeftEditors } from '../lib/left-editors';

const pathname = vi.hoisted(() => ({ current: '/' }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({}),
  usePathname: () => pathname.current,
}));

import { LeftEditors } from './left-editors';

let root: Root;
beforeEach(async () => {
  pathname.current = '/';
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body);
  await act(async () =>
    root.render(
      <WithMessages>
        <LeftEditors />
      </WithMessages>,
    ),
  );
});
afterEach(async () => {
  setLeftEditors([]);
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
const leave = (left: Parameters<typeof setLeftEditors>[0]) => act(async () => setLeftEditors(left));
const links = () => [...document.querySelectorAll('a')].map((a) => a.getAttribute('href'));

it('離れた書く画面に保存できていない入力が残っている間だけ、題と、その書く画面へのリンクを出す', async () => {
  expect(document.querySelector('[role=alert]')).toBeNull();
  await leave([{ id: 'n-1', title: '手順書' }]);
  expect(document.querySelector('[role=alert]')?.textContent).toBe(
    '「手順書」に保存できていない変更や添付があります。編集画面を開く',
  );
  expect(links()).toEqual(['/notes/n-1/edit']);
  await leave([]);
  expect(document.querySelector('[role=alert]')).toBeNull();
});

it('まだ作れていないノートは、新しいノートの画面で続きを書ける。題がなければ「無題」と出す', async () => {
  await leave([
    { id: 'n-1', title: '手順書' },
    { id: null, title: '' },
  ]);
  expect(document.body.textContent).toContain('「無題」に保存できていない変更や添付があります。');
  expect(links()).toEqual(['/notes/n-1/edit', '/notes/new']);
});

it.each(['/login', '/login/link', '/usage-records'])(
  'ログインしていなくても開ける画面（%s）では、別の人に題が見えないよう、出さない',
  async (path) => {
    pathname.current = path;
    await leave([{ id: null, title: '異動の相談' }]);
    expect(document.body.textContent).toBe('');
  },
);
