// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import type { AdminUser } from '../../lib/api';

const preview = vi.hoisted(() => ({
  count: 2,
  changed: 1,
  books: 0,
  notes: [
    { number: 1, title: '手順', changed: true },
    { number: 2, title: null, changed: false },
  ],
  publicBooks: [] as { id: string; title: string }[],
}));
const calls = vi.hoisted(() => ({
  sent: [] as unknown[],
  preview: vi.fn(async () => preview),
  answer: async (): Promise<{ count: number; books?: number }> => ({ count: 2 }),
}));
vi.mock('../../lib/api', () => ({
  browserApi: {
    users: { list: async () => ({ users: [] }) },
    admin: {
      users: {
        transferPreview: calls.preview,
        transferNotes: (input: unknown) => {
          calls.sent.push(input);
          return calls.answer();
        },
      },
    },
  },
}));

import { TransferNotesButton } from './transfer-notes-button';

let root: Root;
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  calls.sent = [];
  calls.answer = async () => ({ count: 2 });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <WithMessages>
        <TransferNotesButton
          user={
            { id: 'u-1', handle: 'carol', displayName: 'キャロル', disabled: true } as AdminUser
          }
          me={{ handle: 'boss', displayName: '管理 花子' }}
        />
      </WithMessages>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const button = (name: string) =>
  [...document.querySelectorAll('button')].findLast(
    (b) => b.textContent === name || (name === '引き継ぐ' && b.textContent?.endsWith('に引き継ぐ')),
  );
const toggle = (index: number) =>
  act(async () => document.querySelectorAll<HTMLElement>('[role=checkbox]')[index]?.click());
const press = async (name: string) => {
  await act(async () => button(name)?.click());
  if (name === 'ノートを引き継ぐ') await toggle(0);
};

it('未選択から個別に選び、残りは別の人に引き継げる。次の画面に選択と引き継ぎ先を残さない', async () => {
  await act(async () => button('ノートを引き継ぐ')?.click());
  await press('自分が引き継ぐ');
  await press('引き継ぐ');
  expect(calls.sent).toEqual([]);
  expect(document.body.textContent).toContain('残りはノート 2 件');
  await toggle(1);
  expect(document.body.textContent).toContain('残りはノート 1 件');
  calls.answer = async () => ({ count: 1, books: 0 });
  await press('引き継ぐ');
  expect(calls.sent).toEqual([
    {
      id: 'u-1',
      to: 'boss',
      expected: {
        count: 1,
        changed: 1,
        books: 0,
        selection: { noteNumbers: [1], bookIds: [], totalNotes: 2, totalBooks: 0 },
      },
    },
  ]);
  expect(document.body.textContent).toContain('残りはノート 1 件');
  calls.preview.mockResolvedValueOnce({
    ...preview,
    count: 1,
    changed: 0,
    notes: preview.notes.slice(1),
  });
  await press('残りを引き継ぐ');
  expect(document.body.textContent).toContain('引き継ぐ人を選んでください');
  expect(document.body.textContent).toContain('選択中のノート 0 件');
  expect(document.body.textContent).not.toContain('手順');
});

it('すべて選択をもう一度押すと全件解除し、本だけを送れる', async () => {
  calls.preview.mockResolvedValueOnce({
    ...preview,
    books: 1,
    publicBooks: [{ id: 'book', title: '総務' }],
  });
  await press('ノートを引き継ぐ');
  await press('自分が引き継ぐ');
  await toggle(0);
  await press('引き継ぐ');
  expect(calls.sent).toEqual([]);
  await toggle(3);
  calls.answer = async () => ({ count: 0, books: 1 });
  await press('引き継ぐ');
  expect(calls.sent).toEqual([
    {
      id: 'u-1',
      to: 'boss',
      expected: {
        count: 0,
        changed: 0,
        books: 1,
        selection: { noteNumbers: [], bookIds: ['book'], totalNotes: 2, totalBooks: 1 },
      },
    },
  ]);
  expect(document.body.textContent).toContain('残りはノート 2 件、本 0 冊');
});

it('引き継ぐ人を選ぶまで引き継げない。選んで確かめると送り、件数を出す', async () => {
  await press('ノートを引き継ぐ');
  await press('引き継ぐ');
  expect(calls.sent).toEqual([]);
  await press('自分が引き継ぐ');
  expect(calls.sent).toEqual([]);
  expect(document.body.textContent).toContain('未公開の変更があるものは 1 件');
  expect(document.body.textContent).toContain('@boss に引き継ぐ');
  await press('引き継ぐ');
  expect(calls.sent).toEqual([
    {
      id: 'u-1',
      to: 'boss',
      expected: {
        count: 2,
        changed: 1,
        books: 0,
        selection: { noteNumbers: [1, 2], bookIds: [], totalNotes: 2, totalBooks: 0 },
      },
    },
  ]);
  expect(document.querySelector('[role=status]')?.textContent).toBe(
    '2 件のノートを管理 花子（@boss）に引き継ぎました。',
  );
  expect(button('引き継ぐ')).toBeUndefined();
});

it('応答を待つ間は、もう一度押しても送らない', async () => {
  calls.answer = () => new Promise(() => {});
  await press('ノートを引き継ぐ');
  await press('自分が引き継ぐ');
  await press('引き継ぐ');
  await press('引き継ぐ');
  expect(calls.sent).toHaveLength(1);
});

it.each([
  [
    '応答が届かなければ',
    new TypeError('届かない'),
    '引き継げたかどうかを確認できませんでした',
    // 前の要求で引き継げているかもしれないので、なかったとは言わない
    '引き継ぐノートは残っていません。',
  ],
  [
    '引き継ぐ人が無効になっていれば',
    new ORPCError('NEW_OWNER_NOT_FOUND', { defined: true, status: 422 }),
    '引き継ぐ人が見つからないか、有効なユーザーではありません',
    '引き継ぐノートはありませんでした。',
  ],
])('%s、わけを出し、もう一度押せる', async (_, error, message, retried) => {
  calls.answer = async () => {
    throw error;
  };
  await press('ノートを引き継ぐ');
  await press('自分が引き継ぐ');
  await press('引き継ぐ');
  expect(document.querySelector('[role=alert]')?.textContent).toContain(message);
  calls.answer = async () => ({ count: 0 });
  await press('引き継ぐ');
  expect(document.body.textContent).toContain(retried);
});

it('件数が読み込めないときは送らずに開き直すよう知らせる', async () => {
  calls.preview.mockRejectedValueOnce(new TypeError('offline'));
  await press('ノートを引き継ぐ');
  await press('自分が引き継ぐ');
  expect(document.querySelector('[role=alert]')?.textContent).toContain(
    '件数を確認できませんでした',
  );
  expect(button('引き継ぐ')?.getAttribute('aria-disabled')).toBe('true');
});
it.each([false, true])(
  '件数が変わったら止めて、前の応答がないときだけ監査ログに案内する（応答なし %s）',
  async (lost) => {
    await press('ノートを引き継ぐ');
    await press('自分が引き継ぐ');
    if (lost) {
      calls.answer = async () => {
        throw new TypeError('lost');
      };
      await press('引き継ぐ');
    }
    calls.answer = async () => {
      throw new ORPCError('TRANSFER_CHANGED', { defined: true, status: 409 });
    };
    await press('引き継ぐ');
    const text = document.querySelector('[role=alert]')?.textContent;
    expect(text).toContain('閉じて');
    expect(text?.includes('監査ログ')).toBe(lost);
    expect(button('引き継ぐ')?.getAttribute('aria-disabled')).toBe('true');
  },
);
it('本も移したらノートと本の件数を出す', async () => {
  calls.preview.mockResolvedValueOnce({
    ...preview,
    books: 1,
    publicBooks: [{ id: 'book', title: '本' }],
  });
  calls.answer = async () => ({ count: 2, books: 1 });
  await press('ノートを引き継ぐ');
  await press('自分が引き継ぐ');
  await press('引き継ぐ');
  expect(document.querySelector('[role=status]')?.textContent).toContain('ノート 2 件と本 1 冊');
});

it('目次を引き継げない場合に元の持ち主が直せる条件と順番を示す', async () => {
  calls.answer = async () => {
    throw new ORPCError('BOOK_TRANSFER_DENIED', { defined: true, status: 409 });
  };
  await press('ノートを引き継ぐ');
  await press('自分が引き継ぐ');
  await press('引き継ぐ');
  const text = document.querySelector('[role=alert]')?.textContent;
  expect(text).toContain('再開できるときだけ、有効に戻して修正を依頼し、再び無効にしてから');
});
