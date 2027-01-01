// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

const tokens = vi.hoisted(() => ({
  create: vi.fn(async ({ name }: { name: string }) => ({
    id: 'branch-1',
    name,
    secret: 'issued-secret',
  })),
  revoke: async () => ({}),
  list: vi.fn(async () => ({ tokens: [] as { id: string; lastUsedAt: string | null }[] })),
}));
vi.mock('../../../lib/api', () => ({ API_PREFIX: '/api/v1', browserApi: { me: { tokens } } }));
/** 一覧の読み直し。失効した行が消える */
const refresh = vi.hoisted(() => ({ current: () => {} }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => refresh.current() }),
}));

import { IssueToken } from './issue-token';
import { RevokeTokenButton } from './revoke-token-button';

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  refresh.current = () => {};
  vi.unstubAllGlobals();
});

it('発行前に英語で下書きの再送と公開に必要な項目を読める', async () => {
  await act(async () =>
    root.render(
      <WithMessages locale="en">
        <IssueToken admin={false} />
      </WithMessages>,
    ),
  );
  const guide = document.querySelector('section[aria-labelledby="mcp-guide"]')?.textContent;
  expect(guide).toMatch(/create_note.*draft.*same idempotencyKey/);
  expect(guide).toMatch(/publish_note.*version.*visibility.*publishedRevision.*readers.*coEditors/);
});

const button = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (el) => el.getAttribute('aria-label') === name || el.textContent === name,
  );

it('発行したら、フォーカスを発行した値の欄に移す。API の仕様書を開いても値を失わない', async () => {
  await act(async () =>
    root.render(
      <WithMessages>
        <IssueToken admin={false} />
      </WithMessages>,
    ),
  );
  const name = document.querySelector<HTMLInputElement>('input[name=name]');
  if (name === null) throw new Error('名前の欄がない');
  name.value = '連携';
  await act(async () => name.form?.requestSubmit());
  expect(document.activeElement?.getAttribute('role')).toBe('status');
  expect(document.activeElement?.textContent).toContain('issued-secret');
  const guide = document.querySelector('#mcp-guide')?.parentElement?.textContent;
  expect(guide).toContain('list_manual');
  expect(guide).toContain('list_usage_metrics');
  expect(guide).toContain('最終利用');
  // 同じタブで開くと、二度と出せない値がコピーする前に消える
  const spec = document.querySelector('a[href="/api/v1/openapi.json"]');
  expect(spec?.getAttribute('target')).toBe('_blank');
});

it('発行を待つ間にほかの所へ移ったら、フォーカスを奪わない', async () => {
  let respond = () => {};
  tokens.create.mockImplementationOnce(
    ({ name }) =>
      new Promise((resolve) => {
        respond = () => resolve({ id: 'branch-1', name, secret: 'issued-secret' });
      }),
  );
  await act(async () =>
    root.render(
      <WithMessages>
        <IssueToken admin={false} />
        <button type="button" id="elsewhere">
          ほかの操作
        </button>
      </WithMessages>,
    ),
  );
  const name = document.querySelector<HTMLInputElement>('input[name=name]');
  if (name === null) throw new Error('名前の欄がない');
  name.value = '連携';
  name.focus();
  await act(async () => name.form?.requestSubmit());
  document.getElementById('elsewhere')?.focus();
  await act(async () => respond());
  expect(document.querySelector('[role=status]')?.textContent).toContain('issued-secret');
  expect(document.activeElement?.id).toBe('elsewhere');
});

it('失効させて行が消えたら、フォーカスを一覧の見出しに移す', async () => {
  const list = (names: string[]) => (
    <WithMessages>
      <h2 id="token-list" tabIndex={-1}>
        発行したトークン
      </h2>
      {names.map((name) => (
        <RevokeTokenButton key={name} tokenId={name} name={name} headingId="token-list">
          読み取りのみ・未使用
        </RevokeTokenButton>
      ))}
    </WithMessages>
  );
  await act(async () => root.render(list(['連携'])));
  refresh.current = () => root.render(list([]));
  await act(async () => document.querySelector('button')?.click());
  await act(async () => button('失効させる')?.click());
  expect(document.querySelector('button')).toBeNull();
  expect(document.activeElement?.id).toBe('token-list');
});

it('前の値を隠すまで次を発行せず、隠したら設定例からも値が消える', async () => {
  await act(async () =>
    root.render(
      <WithMessages>
        <IssueToken admin={false} />
      </WithMessages>,
    ),
  );
  const name = document.querySelector<HTMLInputElement>('input[name=name]');
  if (!name?.form) throw new Error('名前の欄がない');
  tokens.create.mockClear();
  name.value = '連携';
  await act(async () => name.form?.requestSubmit());
  expect(document.querySelector('[role=status]')?.textContent).toContain('branch-1');
  name.value = '連携';
  await act(async () => name.form?.requestSubmit());
  expect(tokens.create).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).toContain('issued-secret');
  const reloadList = vi.fn();
  refresh.current = reloadList;
  await act(async () => button('設定を終えて値を隠す')?.click());
  expect(reloadList).toHaveBeenCalled();
  expect(document.body.textContent).not.toContain('issued-secret');
  expect(document.activeElement).toBe(name);
  tokens.create.mockResolvedValueOnce({ id: 'branch-2', name: '連携', secret: 'second-secret' });
  await act(async () => name.form?.requestSubmit());
  expect(document.querySelector('[role=status]')?.textContent).toContain('branch-2');
  expect(document.body.textContent).toContain('second-secret');
});

it('発行した画面を開いたままつなぐと、読み直さなくても「接続できました」と出て、調べるのをやめる', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const reread = vi.fn();
  refresh.current = reread;
  await act(async () =>
    root.render(
      <WithMessages>
        <IssueToken admin={false} />
      </WithMessages>,
    ),
  );
  const name = document.querySelector<HTMLInputElement>('input[name=name]');
  if (name === null) throw new Error('名前の欄がない');
  name.value = '連携';
  const used = (id: string, lastUsedAt: string | null) =>
    tokens.list.mockResolvedValue({ tokens: [{ id, lastUsedAt }] });
  used('branch-1', null);
  await act(async () => name.form?.requestSubmit());
  // 発行した値の知らせとは別に知らせる。同じ中に入れると、値まで読み上げ直される
  const [issued, connection] = document.querySelectorAll('[role=status]');
  expect(issued?.textContent).toContain('issued-secret');
  expect(issued?.contains(connection ?? null)).toBe(false);
  const text = () => connection?.textContent;
  expect(text()).toContain('接続を待っています');
  tokens.list.mockResolvedValue({
    tokens: [
      { id: 'branch-1', lastUsedAt: null },
      { id: 'other', lastUsedAt: '2026-12-22T01:00:00Z' },
    ],
  });
  await act(async () => vi.advanceTimersByTime(5_000));
  expect(text()).not.toContain('接続できました');
  tokens.list.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await act(async () => vi.advanceTimersByTime(5_000));
  expect(text()).toContain('接続を待っています');
  reread.mockClear();
  used('branch-1', '2026-12-22T01:00:00Z');
  await act(async () => vi.advanceTimersByTime(5_000));
  expect(text()).toContain('接続できました');
  expect(reread).toHaveBeenCalledOnce();
  const asked = tokens.list.mock.calls.length;
  await act(async () => vi.advanceTimersByTime(60_000));
  expect(tokens.list).toHaveBeenCalledTimes(asked);
  vi.useRealTimers();
});

it('発行したトークンを失効させたら、接続を待つ知らせを消し、調べるのをやめる', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  tokens.list.mockResolvedValue({ tokens: [{ id: 'branch-1', lastUsedAt: null }] });
  await act(async () =>
    root.render(
      <WithMessages>
        <IssueToken admin={false} />
      </WithMessages>,
    ),
  );
  const name = document.querySelector<HTMLInputElement>('input[name=name]');
  if (name === null) throw new Error('名前の欄がない');
  name.value = '連携';
  await act(async () => name.form?.requestSubmit());
  expect(document.body.textContent).toContain('接続を待っています');
  tokens.list.mockResolvedValue({ tokens: [] });
  await act(async () => vi.advanceTimersByTime(5_000));
  expect(document.body.textContent).not.toContain('接続を待っています');
  const asked = tokens.list.mock.calls.length;
  await act(async () => vi.advanceTimersByTime(60_000));
  expect(tokens.list).toHaveBeenCalledTimes(asked);
  vi.useRealTimers();
});
