// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import type { AdminUser, Webhook } from '../../lib/api';

const note = {
  id: 'n-1',
  title: '非公開のノート',
  html: '<p>本文</p>',
  visibility: 'private',
  author: { handle: 'bob', displayName: 'ボブ' },
  updatedAt: '2026-12-01T00:00:00Z',
};
/** 承認の応答。失敗はテストが決める */
const approve = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../../lib/api', () => ({
  browserApi: {
    admin: {
      users: { approve },
      deliveries: { retry: async () => undefined },
      webhooks: { retry: async () => undefined },
      notes: { get: async () => note },
    },
  },
}));
/** 一覧の読み直し。押したものが済んで、ボタンが消える */
const refresh = vi.hoisted(() => ({ current: () => {} }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => refresh.current() }),
}));

import { ApproveButton } from './approve-button';
import { RetryButton } from './deliveries/retry-button';
import { DisableButton } from './disable-button';
import { AdminNoteReader } from './notes/[id]/admin-note-reader';
import { RefusalNotice } from './refusal-notice';
import { RevokeAccessButton } from './revoke-access-button';
import { RoleButton } from './role-button';
import { ResendButton } from './webhooks/resend-button';

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const button = () => document.querySelector('button');
const press = () =>
  act(async () => {
    button()?.focus();
    button()?.click();
  });

const page = (row: ReactNode) => (
  <WithMessages>
    <h2 id="list" tabIndex={-1}>
      一覧
    </h2>
    <input />
    {row}
  </WithMessages>
);
const user = { id: 'u-1', handle: 'carol', displayName: 'キャロル', pending: true } as AdminUser;
const webhook = { id: 'w-1', url: 'https://example.com/hook' } as Webhook;
const rows: [string, ReactNode][] = [
  ['承認', <ApproveButton key="a" user={user} headingId="list" />],
  [
    '再実行',
    <RetryButton key="r" target={{ kind: 'event', id: 'e-1' }} label="公開" headingId="list" />,
  ],
  ['今すぐ再送', <ResendButton key="s" webhook={webhook} headingId="list" />],
];

it.each(rows)('「%s」が済んでボタンが消えたら、フォーカスを一覧の見出しに移す', async (_, row) => {
  await act(async () => root.render(page(row)));
  refresh.current = () => root.render(page(null));
  await press();
  expect(button()).toBeNull();
  expect(document.activeElement?.id).toBe('list');
});

it('承認している間に却下されていたら、一覧を読み直し、行が移っても、だれのことかとわけを一覧の上に出す', async () => {
  approve.mockRejectedValueOnce(new ORPCError('USER_DISABLED', { defined: true, status: 409 }));
  const list = (row: ReactNode) => page(<RefusalNotice>{row}</RefusalNotice>);
  await act(async () => root.render(list(<ApproveButton user={user} headingId="list" />)));
  refresh.current = () => root.render(list(null));
  await press();
  expect(button()).toBeNull();
  const alert = document.querySelector('[role=alert]')?.textContent;
  expect(alert).toContain('キャロル（@carol）: このユーザーは無効になっています');
  expect(document.activeElement?.id).toBe('list');
});

/** 応答を待つ間に続けて承認し、押した順に 409 で断られる。codes は断るわけ */
async function approveBoth(users: [AdminUser, AdminUser], codes: [string, string]) {
  const refusals = codes.map((code) => {
    let reject = (_: unknown) => {};
    const response = new Promise<undefined>((_, fail) => {
      reject = fail;
    });
    approve.mockReturnValueOnce(response);
    return () => reject(new ORPCError(code, { defined: true, status: 409 }));
  });
  refresh.current = () => {};
  await act(async () =>
    root.render(
      page(
        <RefusalNotice>
          <ApproveButton user={users[0]} headingId="list" />
          <ApproveButton user={users[1]} headingId="list" />
        </RefusalNotice>,
      ),
    ),
  );
  await act(async () => {
    for (const each of document.querySelectorAll('button')) each.click();
  });
  for (const refuse of refusals) await act(async () => refuse());
}
const alerts = () => [...document.querySelectorAll('[role=alert]')].map((a) => a.textContent);

it('続けて承認した 2 人とも断られたら、2 人のわけを残し、次の操作を始めたら消す', async () => {
  const dave = { ...user, id: 'u-2', handle: 'dave', displayName: 'デイブ' };
  await approveBoth([user, dave], ['USER_DISABLED', 'USER_DISABLED']);
  expect(alerts()).toEqual([
    expect.stringContaining('キャロル（@carol）'),
    expect.stringContaining('デイブ（@dave）'),
  ]);
  await act(async () => button()?.click());
  expect(alerts()).toEqual([]);
});

it('同じ人への続けた操作がどちらも断られたら、あとのわけだけを出す', async () => {
  await approveBoth([user, user], ['USER_ALREADY_APPROVED', 'USER_DISABLED']);
  expect(alerts()).toEqual([
    expect.stringContaining('キャロル（@carol）: このユーザーは無効になっています'),
  ]);
});

it('承認がほかのわけで失敗したら、行に知らせを出してボタンを残す', async () => {
  approve.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await act(async () => root.render(page(<ApproveButton user={user} headingId="list" />)));
  await press();
  expect(button()).not.toBeNull();
  expect(document.querySelector('[role=alert]')).not.toBeNull();
});

it('ボタンが消える前にほかの所へ移ったフォーカスは、奪わない', async () => {
  await act(async () => root.render(page(rows[2]?.[1])));
  refresh.current = () => {};
  await press();
  const input = document.querySelector('input');
  input?.focus();
  await act(async () => root.render(page(null)));
  expect(document.activeElement).toBe(input);
});

it('管理者が読む操作をしてから、コピーする図を番号で選べる', async () => {
  const original = note.html;
  // jsdom は大きさの変化と字の読み込みを知らせない
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  Object.defineProperty(document, 'fonts', {
    value: { ready: Promise.resolve() },
    configurable: true,
  });
  try {
    note.html =
      '<div class="mermaid"><svg></svg><div class="diagram-actions"><button type="button" class="diagram-copy" data-copy="source"></button></div></div>'.repeat(
        3,
      );
    await act(async () =>
      root.render(
        <WithMessages>
          <AdminNoteReader id="n-1" />
        </WithMessages>,
      ),
    );
    expect(document.querySelector('.diagram-copy')).toBeNull();
    await press();
    expect(
      [...document.querySelectorAll('.diagram-copy')].map((b) => b.getAttribute('aria-label')),
    ).toEqual(['図 1 のソースをコピー', '図 2 のソースをコピー', '図 3 のソースをコピー']);
  } finally {
    note.html = original;
    Reflect.deleteProperty(document, 'fonts');
  }
});

it('管理者としてノートを読むと、ボタンの代わりに出た題にフォーカスを移す', async () => {
  await act(async () =>
    root.render(
      <WithMessages>
        <AdminNoteReader id="n-1" />
      </WithMessages>,
    ),
  );
  await press();
  expect(button()).toBeNull();
  expect(document.activeElement?.textContent).toBe('非公開のノート');
});

it('同じ表示名でも、権限の変更・無効化・失効のボタンをユーザー名で区別できる', async () => {
  const users = [user, { ...user, id: 'u-2', handle: 'dave' }];
  await act(async () =>
    root.render(
      page(
        users.map((person) => (
          <div key={person.id}>
            <RoleButton user={{ ...person, role: 'member' }} headingId="list" />
            <DisableButton user={{ ...person, pending: false }} headingId="list" />
            <RevokeAccessButton user={person} headingId="list" />
          </div>
        )),
      ),
    ),
  );
  const names = [...document.querySelectorAll('button')].map((button) =>
    button.getAttribute('aria-label'),
  );
  expect(names).toEqual([
    'キャロル（@carol）を管理者に変更',
    'キャロル（@carol）を無効にする',
    'キャロル（@carol）のログインとトークンを失効',
    'キャロル（@dave）を管理者に変更',
    'キャロル（@dave）を無効にする',
    'キャロル（@dave）のログインとトークンを失効',
  ]);
});
