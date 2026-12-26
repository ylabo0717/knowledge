// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import type { AdminUser } from '../../lib/api';

const calls = vi.hoisted(() => ({
  list: [] as string[],
  fail: null as Error | null,
  refresh: () => {},
}));
vi.mock('../../lib/api', () => {
  const call = (name: string) => async () => {
    calls.list.push(name);
    if (calls.fail) throw calls.fail;
  };
  const users = {
    reject: call('reject'),
    disable: call('disable'),
    enable: call('enable'),
    revokeAccess: call('revokeAccess'),
    update: call('update'),
  };
  return { browserApi: { admin: { users } } };
});
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: () => {
      calls.list.push('refresh');
      calls.refresh();
    },
  }),
}));

import { DisableButton } from './disable-button';
import { RefusalNotice } from './refusal-notice';
import { RevokeAccessButton } from './revoke-access-button';
import { RoleButton } from './role-button';

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  calls.list = [];
  calls.fail = null;
  calls.refresh = () => {};
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const press = (name: string) =>
  act(async () =>
    [...document.querySelectorAll('button')].findLast((b) => b.textContent === name)?.click(),
  );
const show = (state: Partial<AdminUser>) =>
  act(async () =>
    root.render(
      <WithMessages>
        <DisableButton
          headingId="list"
          user={{ id: 'u-1', handle: 'carol', displayName: 'キャロル', ...state } as AdminUser}
        />
      </WithMessages>,
    ),
  );

it.each([
  ['有効な人', {}, '無効にする', 'disable'],
  ['承認待ちの人', { pending: true }, '却下', 'reject'],
  ['無効の人', { disabled: true }, '有効に戻す', 'enable'],
])('%sは、確かめてから変えて、一覧を読み直す', async (_, state, name, action) => {
  await show(state);
  await press(name);
  expect(calls.list).toEqual([]);
  await press(name);
  expect(calls.list).toEqual([action, 'refresh']);
});

it.each([
  ['却下して', '却下', { pending: true }, null],
  [
    'もう承認されていて却下を断られ、',
    '却下',
    { pending: true },
    new ORPCError('USER_ALREADY_APPROVED', { defined: true, status: 409 }),
  ],
  ['無効の人だけの一覧で有効に戻して、', '有効に戻す', { disabled: true }, null],
])('%s行が一覧から消えたら、フォーカスを一覧の見出しに移す', async (_, name, state, error) => {
  calls.fail = error;
  await show(state);
  calls.refresh = () =>
    root.render(
      <h2 id="list" tabIndex={-1}>
        一覧
      </h2>,
    );
  await press(name);
  await press(name);
  expect(document.activeElement?.id).toBe('list');
});

it.each([
  ['応答が届かなければ', new TypeError('届かない'), '変更できたかどうかを確認できませんでした'],
  [
    'サーバーで問題が起きれば',
    new ORPCError('INTERNAL_SERVER_ERROR', { status: 500 }),
    '変更できたかどうかを確認できませんでした',
  ],
  ['わけを言わずに断られれば', new ORPCError('BAD_REQUEST'), '無効にできませんでした'],
])('%s、読み直さずに知らせる', async (_, error, message) => {
  calls.fail = error;
  await show({});
  await press('無効にする');
  await press('無効にする');
  expect(calls.list).toEqual(['disable']);
  expect(document.body.textContent).toContain(message);
});

it.each([
  [
    '却下',
    DisableButton,
    { pending: true },
    'reject',
    'USER_ALREADY_APPROVED',
    'このユーザーはすでに承認されています',
  ],
  [
    '無効にする',
    DisableButton,
    {},
    'disable',
    'USER_NOT_FOUND',
    'このユーザー名の人は見つかりません',
  ],
  [
    '管理者に変更',
    RoleButton,
    {},
    'update',
    'USER_NOT_FOUND',
    'このユーザー名の人は見つかりません',
  ],
])(
  '「%s」を断られて、行が一覧から消えても、だれのことかとわけを一覧の上に出す',
  async (name, Row, state, action, code, reason) => {
    calls.fail = new ORPCError(code, { defined: true });
    const list = (row: ReactNode) => (
      <WithMessages>
        <RefusalNotice>{row}</RefusalNotice>
      </WithMessages>
    );
    const user = { id: 'u-1', handle: 'carol', displayName: 'キャロル', role: 'member', ...state };
    await act(async () => root.render(list(<Row headingId="list" user={user as AdminUser} />)));
    calls.refresh = () => root.render(list(null));
    await press(name);
    await press(name);
    expect(calls.list).toEqual([action, 'refresh']);
    const alert = document.querySelector('[role=alert]')?.textContent;
    expect(alert).toContain(`キャロル（@carol）: ${reason}`);
  },
);

it('ログインとトークンを失効させたら、行に知らせる。失敗したら、知らせを失敗に替える', async () => {
  await act(async () =>
    root.render(
      <WithMessages>
        <RevokeAccessButton
          headingId="list"
          user={{ id: 'u-1', handle: 'carol', displayName: 'キャロル' } as AdminUser}
        />
      </WithMessages>,
    ),
  );
  const status = () => document.querySelector('[role=status]')?.textContent;
  await press('ログインとトークンを失効');
  expect(calls.list).toEqual([]);
  expect(status()).toBeUndefined();
  await press('ログインとトークンを失効');
  expect(calls.list).toEqual(['revokeAccess', 'refresh']);
  expect(status()).toBe('ログインとトークンを失効させました');

  calls.fail = new TypeError('届かない');
  await press('ログインとトークンを失効');
  await press('ログインとトークンを失効');
  expect(status()).toBeUndefined();
  expect(document.body.textContent).toContain('変更できたかどうかを確認できませんでした');
});
