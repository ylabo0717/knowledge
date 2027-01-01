// @vitest-environment jsdom
import { ORPCError } from '@orpc/client';
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import type { OperationRequest } from '../../../lib/api';
import { onMeChanged } from '../../../lib/me-changed';
import { showsTrashedNote } from '../../../lib/trashed-notes';

const operationRequests = vi.hoisted(() => ({
  approve: vi.fn(),
  cancel: vi.fn(),
  waiting: vi.fn(async () => ({ requests: [] })),
}));
const logout = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', () => ({ browserApi: { operationRequests, auth: { logout } } }));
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
  secretInput: ComponentProps<typeof RequestActions>['secretInput'] = null,
) =>
  act(async () =>
    root.render(
      <WithMessages>
        <RequestActions
          request={request}
          seen={seen}
          problem={problem}
          dangerous={false}
          secretInput={secretInput}
        >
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
  for (const mock of [refresh, leave, logout, ...Object.values(operationRequests)])
    mock.mockReset();
  operationRequests.waiting.mockResolvedValue({ requests: [] });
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
    expect(status()).toContain('失効させて発行し直してください');
    // 実行できたか分からなければ、発行された前提では書かない
    expect(status()?.includes('発行されていた場合は')).toBe(state === 'unknown');
    await render({ ...pending, state, operation: 'me.tokens.list' }, null);
    expect(status()).not.toContain('発行し直して');
  },
);

it.each(['admin.webhooks.create', 'admin.webhooks.rotateSecret'] as const)(
  '%s が実行できたか分からなければ、送り先がある前提では書かない',
  async (operation) => {
    const error = { code: 'INTERNAL_SERVER_ERROR', message: '' };
    for (const result of [{ state: 'unknown' as const }, { state: 'failed' as const, error }]) {
      await render({ ...pending, operation, ...result }, null);
      expect(status()).toContain('「Webhook」にこの送り先があれば、「署名の値を交換」を押して');
      expect(status()).not.toContain('もう表示できません');
    }
  },
);

it('依頼に入れられないパスワードを画面で入力して送り、断られても入力を残す', async () => {
  const request = { ...pending, operation: 'admin.mailSettings.test' as const };
  const secretInput = { name: 'password' as const, required: true };
  await render(request, 's-1', null, '宛先', secretInput);
  const field = () => container.querySelector<HTMLInputElement>('input[type=password]');
  expect(container.querySelector('label')?.textContent).toBe('パスワード');
  expect(container.textContent).not.toContain('保存済みのもの');
  operationRequests.approve.mockRejectedValueOnce(
    new ORPCError('MAIL_PASSWORD_REQUIRED', { defined: true }),
  );
  await press('送信する');
  expect(operationRequests.approve).toHaveBeenLastCalledWith({ id: 'r-1', seen: 's-1' });
  expect(alert()).toContain('パスワードを入力してください');
  await act(async () => {
    const input = field() as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      input,
      'himitsu',
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  operationRequests.approve.mockRejectedValueOnce(new Error('届かない'));
  await press('送信する');
  expect(field()?.value).toBe('himitsu');
  const failure = { reason: 'auth', response: null };
  operationRequests.approve.mockResolvedValue({
    request: { ...request, state: 'succeeded', result: { to: 'a@example.com', failure } },
    secret: null,
  });
  await press('送信する');
  expect(operationRequests.approve).toHaveBeenLastCalledWith({
    id: 'r-1',
    seen: 's-1',
    secretInput: 'himitsu',
  });
  expect(status()).toContain('問題が見つかりました');
  expect(field()).toBeNull();
});

it('保存済みのパスワードを使えるなら、省けることを伝える', async () => {
  const request = { ...pending, operation: 'admin.mailSettings.update' as const };
  await render(request, 's-1', null, '', { name: 'password', required: false });
  expect(container.textContent).toContain('空欄なら、保存済みのものを使います。');
});

it('キャンセルすると、実行されないことを伝える', async () => {
  operationRequests.cancel.mockResolvedValue({ ...pending, state: 'cancelled' });
  await press('キャンセル');
  expect(status()).toContain('この依頼は実行されません');
  expect(operationRequests.waiting).toHaveBeenCalledOnce();
});

it('いま実行できない依頼は、わけを出し、キャンセルだけできる', async () => {
  await render(pending, null, { code: 'NOT_FOUND', message: '見つからない' });
  expect(alert()).toContain('ノートが見つからないか');
  expect(button('発行する')).toBeUndefined();
  expect(button('キャンセル')).toBeDefined();
});

it.each([
  ['admin.webhooks.create', '追加する', {}, '受け取るシステムに設定してください。'],
  [
    'admin.webhooks.rotateSecret',
    '交換する',
    { previousUntil: '2027-01-01T00:00:00Z' },
    '2027/01/01 9:00 JST までに',
  ],
  ['admin.webhooks.rotateSecret', '交換する', { previousUntil: null }, '前の値は使えないため'],
] as const)(
  '%s で発行した値と、設定のしかたを出し、読み直したあとは受け取り直し方を伝える',
  async (operation, name, result, text) => {
    const request: OperationRequest = { ...pending, operation, input: {} };
    const done = { ...request, state: 'succeeded' as const, result };
    await render(request);
    operationRequests.approve.mockResolvedValue({ request: done, secret: 'whsec_new' });
    await press(name);
    expect(status()).toContain(text);
    expect(status()).toContain('whsec_new');
    expect(status()).not.toContain('トークン');
    await act(async () => root.unmount());
    root = createRoot(container);
    await render(done, null);
    expect(status()).toContain('「署名の値を交換」を押して');
  },
);

it.each([
  ['admin.deliveries.retry', '「配信の状態」で'],
  ['admin.semanticIndex.retry', '「配信の状態」で'],
  ['admin.webhooks.retry', '「Webhook」で'],
] as const)(
  '%s は、受け付けただけで、成功したかは管理画面で確かめるよう伝える',
  async (operation, text) => {
    const request: OperationRequest = { ...pending, operation, input: {} };
    await render({ ...request, state: 'succeeded' }, null);
    expect(status()).toContain('受け付けました');
    expect(status()).toContain(text);
    await render({ ...request, state: 'cancelled' }, null);
    expect(status()).not.toContain('受け付けました');
  },
);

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
  logout.mockResolvedValue(undefined);
  operationRequests.approve.mockResolvedValue({
    request: { ...request, state: 'succeeded' },
    secret: null,
  });
  await press('ログアウト');
  // ほかのブラウザーで実行済みのこともあるので、このブラウザーのログインも必ず消す
  expect(logout).toHaveBeenCalledOnce();
  expect(leave).toHaveBeenCalledOnce();
});

it('ログアウトの応答だけが届かなければ、移らずに伝え、押し直すと片付ける', async () => {
  await render({ ...pending, operation: 'auth.logout', input: {} });
  operationRequests.approve.mockRejectedValueOnce(new Error('届かない'));
  await press('ログアウト');
  expect(alert()).toContain('実行できたかどうかを確認できませんでした');
  expect(refresh).not.toHaveBeenCalled();
  operationRequests.approve.mockRejectedValueOnce(new ORPCError('UNAUTHORIZED', { defined: true }));
  logout.mockResolvedValue(undefined);
  await press('ログアウト');
  expect(leave).toHaveBeenCalledOnce();
});

it('実行したあと、同じタブのほかの画面とヘッダーに残る古い表示を直す', async () => {
  const changed = vi.fn();
  onMeChanged(changed);
  const approved = async (request: OperationRequest, name: string, result: unknown = null) => {
    // 依頼ごとに画面を作り直す
    await act(async () => root.unmount());
    root = createRoot(container);
    await render(request);
    operationRequests.approve.mockResolvedValue({
      request: { ...request, state: 'succeeded', result },
      secret: null,
    });
    await press(name);
  };
  await approved({ ...pending, operation: 'me.avatar.delete', input: {} }, '画像を削除');
  expect(changed).toHaveBeenCalledOnce();
  // ベルの「待っている依頼」から消す
  expect(operationRequests.waiting).toHaveBeenCalledOnce();
  const notes = [
    { id: 'n-1', action: 'trash' },
    { id: 'n-2', action: 'restore' },
  ];
  await approved({ ...pending, operation: 'me.tokens.revert', input: {} }, 'まとめて戻す', {
    notes,
  });
  expect(['n-1', 'n-2'].map((id) => showsTrashedNote(`/notes/${id}`))).toEqual([true, false]);
  const input = { params: { id: 'n-1' } };
  await approved({ ...pending, operation: 'notes.purge', input }, '完全に削除');
  expect(showsTrashedNote('/notes/n-1')).toBe(false);
});

it.each([
  ['発行する', operationRequests.approve],
  ['キャンセル', operationRequests.cancel],
])('「%s」の応答だけが届かなくても、ベルに残る依頼を読み直す', async (name, act) => {
  act.mockRejectedValue(new TypeError('Failed to fetch'));
  await press(name);
  expect(alert()).toBeTruthy();
  expect(operationRequests.waiting).toHaveBeenCalledOnce();
});
