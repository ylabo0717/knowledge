// @vitest-environment jsdom
import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import type { OperationRequest } from '../../../lib/api';

const operationRequests = vi.hoisted(() => ({ approve: vi.fn(), cancel: vi.fn() }));
vi.mock('../../../lib/api', () => ({ browserApi: { operationRequests } }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
const leave = vi.hoisted(() => vi.fn());
vi.mock('../../use-logout', () => ({ leaveAfterLogout: leave }));
const settle = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/pending-saves', () => ({ settlePendingSaves: settle }));

import { RequestActions } from './request-actions';

const pending: OperationRequest = {
  id: 'r-1',
  operation: 'me.tokens.create',
  tokenName: 'エージェント',
  state: 'pending',
  url: 'https://knowledge.example.com/requests/r-1',
  createdAt: '2026-12-31T00:00:00Z',
  expiresAt: '2026-12-31T00:30:00Z',
  input: { name: '新しい' },
  result: null,
  error: null,
};

let root: Root;
let container: HTMLElement;
const render = (
  request = pending,
  seen: string | null = 's-1',
  problem = request.error,
  target = '対象: 見せたもの',
) =>
  act(async () =>
    root.render(
      <WithMessages>
        <RequestActions request={request} seen={seen} problem={problem}>
          <p>{target}</p>
        </RequestActions>
      </WithMessages>,
    ),
  );
const button = (name: string) =>
  [...container.querySelectorAll('button')].find(({ textContent }) => textContent === name);
const press = (name: string) => act(async () => button(name)?.click());
const status = () => container.querySelector('[role=status]')?.textContent;
const alert = () => container.querySelector('[role=alert]')?.textContent;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  for (const mock of [refresh, leave, ...Object.values(operationRequests)]) mock.mockReset();
  settle.mockReset().mockResolvedValue(true);
  container = document.createElement('main');
  document.body.append(container);
  root = createRoot(container);
  await render();
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('見せた対象の印を送って実行し、読み直しても、発行した値と結果を残す', async () => {
  const done = { ...pending, state: 'succeeded' as const };
  operationRequests.approve.mockResolvedValue({ request: done, secret: 'kn_secret' });
  await press('発行する');
  expect(operationRequests.approve).toHaveBeenCalledWith({ id: 'r-1', seen: 's-1' });
  await render(done, null, null, '読み直したあと');
  expect(container.textContent).toContain('対象: 見せたもの');
  expect(container.textContent).not.toContain('読み直したあと');
  expect(status()).toContain('実行しました');
  expect(status()).not.toContain('もう表示できません');
  expect(status()).toContain('kn_secret');
  expect(document.activeElement).toBe(container.querySelector('[role=status]'));
  expect(button('発行する')).toBeUndefined();
});

it('応答を待つ間に続けて押しても、1 回だけ送る', async () => {
  operationRequests.approve.mockReturnValue(new Promise(() => {}));
  await press('発行する');
  await press('発行する');
  await press('キャンセル');
  expect(operationRequests.approve).toHaveBeenCalledOnce();
  expect(operationRequests.cancel).not.toHaveBeenCalled();
});

it('対象が変わっていたら、わけを出して読み直し、新しい印で実行し直せる', async () => {
  operationRequests.approve.mockRejectedValueOnce(
    new ORPCError('REQUEST_TARGET_CHANGED', { defined: true }),
  );
  await press('発行する');
  expect(alert()).toContain('対象が変わったため');
  expect(refresh).toHaveBeenCalledOnce();
  await render(pending, 's-2');
  operationRequests.approve.mockResolvedValue({
    request: { ...pending, state: 'succeeded' },
    secret: null,
  });
  await press('発行する');
  expect(operationRequests.approve).toHaveBeenLastCalledWith({ id: 'r-1', seen: 's-2' });
});

it('本人確認が要るときは、ログインの画面へのリンクを出し、依頼は残す', async () => {
  operationRequests.approve.mockRejectedValue(
    new ORPCError('RECENT_LOGIN_REQUIRED', { defined: true }),
  );
  await press('発行する');
  expect(container.querySelector('a')?.getAttribute('href')).toBe('/login?confirm=1');
  expect(button('発行する')).toBeDefined();
});

it('応答が届かなければ、実行できたか分からないことを伝える', async () => {
  operationRequests.approve.mockRejectedValue(new Error('届かない'));
  await press('発行する');
  expect(alert()).toContain('実行できたかどうかを確認できませんでした');
});

it.each(['succeeded', 'unknown'] as const)(
  '発行した値を受け取れなかったとき（%s）は、失効させて発行し直すよう伝える',
  async (state) => {
    await render({ ...pending, state }, null);
    expect(status()).toContain('このトークンを失効させて発行し直してください');
    await render({ ...pending, state, operation: 'me.tokens.list' }, null);
    expect(status()).not.toContain('発行し直して');
  },
);

it('キャンセルすると、実行されないことを伝える', async () => {
  operationRequests.cancel.mockResolvedValue({ ...pending, state: 'cancelled' });
  await press('キャンセル');
  expect(status()).toContain('この依頼は実行されません');
});

it('いま実行できない依頼は、わけを出し、キャンセルだけできる', async () => {
  await render(pending, null, { code: 'NOT_FOUND', message: '見つからない' });
  expect(alert()).toContain('ノートが見つからないか');
  expect(button('発行する')).toBeUndefined();
  expect(button('キャンセル')).toBeDefined();
});

it.each([
  ['競合', 'CONFLICT', '実行できませんでした。'],
  ['サーバーの問題', 'INTERNAL_SERVER_ERROR', '実行できたかどうかを確認できませんでした。'],
])('実行した操作の失敗（%s）を伝える', async (_, code, text) => {
  await render({ ...pending, state: 'failed', error: { code, message: '' } }, null, null);
  expect(status()).toMatch(new RegExp(`^${text}`));
});

it('ログアウトは、待っている保存を済ませてから実行し、この端末の記録も片付ける', async () => {
  const request: OperationRequest = { ...pending, operation: 'auth.logout', input: {} };
  await render(request);
  settle.mockResolvedValue(false);
  await press('ログアウト');
  expect(alert()).toContain('ログアウトしませんでした');
  expect(operationRequests.approve).not.toHaveBeenCalled();
  settle.mockResolvedValue(true);
  operationRequests.approve.mockResolvedValue({
    request: { ...request, state: 'succeeded' },
    secret: null,
  });
  await press('ログアウト');
  expect(leave).toHaveBeenCalledOnce();
});
