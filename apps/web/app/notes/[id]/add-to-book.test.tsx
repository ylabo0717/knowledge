// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
const api = vi.hoisted(() => ({
  books: [] as { id: string; title: string; version: number; noteIds: string[] }[],
  heading: false,
  lost: false,
  revised: false,
  /** 一覧の応答を待たせるもの */
  wait: null as Promise<void> | null,
  /** 書き換えを待たせるもの */
  saving: null as Promise<void> | null,
}));
vi.mock('../../../lib/api', () => ({
  browserApi: {
    books: {
      list: async ({ note }: { note?: string }) => {
        await api.wait;
        if (api.lost) throw new TypeError('Failed to fetch');
        const books = api.books.filter((b) => note === undefined || b.noteIds.includes(note));
        return {
          books: books.map((b) => ({ visibility: 'private', ...b })),
          nextCursor: null,
        };
      },
      get: async ({ id }: { id: string }) => ({
        ...api.books.find((b) => b.id === id),
        visibility: api.heading ? 'public' : 'private',
        outline: api.heading
          ? [
              { kind: 'note', id: 'n-2' },
              { kind: 'heading', title: '次回未確定' },
            ]
          : api.books.find((b) => b.id === id)?.noteIds.map((id) => ({ kind: 'note', id })),
      }),
      update: async ({
        params,
        headers,
        body,
      }: {
        headers: { 'if-match': string };
        params: { id: string };
        body: { noteIds?: string[]; outline?: { kind: string; id?: string; revision?: number }[] };
      }) => {
        await api.saving;
        if (api.revised)
          throw new ORPCError('BOOK_NOTES_UNAVAILABLE', {
            defined: true,
            status: 422,
            data: { noteIds: ['n-1'] },
          });
        if (api.lost) throw new TypeError('Failed to fetch');
        const book = api.books.find((b) => b.id === params.id);
        if (!book || headers['if-match'] !== String(book.version)) throw new Error('版が違う');
        if (body.outline)
          expect(body.outline.at(-1)).toEqual({ kind: 'note', id: 'n-1', revision: 3 });
        book.noteIds = body.noteIds ?? body.outline?.flatMap((e) => (e.id ? [e.id] : [])) ?? [];
        book.version++;
        return { ...book };
      },
    },
  },
}));

import { AddToBook } from './add-to-book';

let root: Root;
const dialog = () => document.querySelector('[role=dialog]');
const named = (text: string) =>
  [...document.querySelectorAll('button')].find((b) =>
    (b.getAttribute('aria-label') ?? b.textContent ?? '').includes(text),
  );
const press = (text: string) => act(async () => named(text)?.click());

beforeEach(async () => {
  refresh.mockReset();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.assign(api, {
    heading: false,
    lost: false,
    revised: false,
    wait: null,
    saving: null,
    books: [
      { id: 'b-1', title: '検索の本', version: 1, noteIds: ['n-2'] },
      { id: 'b-2', title: '運用の本', version: 1, noteIds: ['n-1'] },
    ],
  });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <WithMessages>
        <AddToBook revision={3} noteId="n-1" reader={{ id: 'u-1', handle: 'sato' }} />
      </WithMessages>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('自分の本を並べ、入っている本に印を付ける。押すと入れ、もう一度押すと外す', async () => {
  await press('本に入れる');
  expect(named('検索の本')?.getAttribute('aria-pressed')).toBe('false');
  expect(named('運用の本')?.getAttribute('aria-pressed')).toBe('true');
  await press('検索の本');
  expect(named('検索の本')?.getAttribute('aria-pressed')).toBe('true');
  expect(api.books[0]?.noteIds).toEqual(['n-2', 'n-1']);
  await press('検索の本');
  expect(api.books[0]).toMatchObject({ version: 3, noteIds: ['n-2'] });
  // 「このノートが入っている本」を描き直す
  expect(refresh).toHaveBeenCalledTimes(2);
});

it('入れられなければ、その本の行に伝え、入っていないままにする', async () => {
  await press('本に入れる');
  api.lost = true;
  await press('検索の本');
  expect(dialog()?.querySelector('[role=alert]')?.textContent).toContain(
    '本に入れられませんでした',
  );
  expect(named('検索の本')?.getAttribute('aria-pressed')).toBe('false');
  expect(refresh).not.toHaveBeenCalled();
});

it('自分の本を読めなければ、読み込み直せる', async () => {
  api.lost = true;
  await press('本に入れる');
  expect(dialog()?.textContent).toContain('自分の本を読み込めませんでした');
  api.heading = false;
  api.lost = false;
  await press('再読み込み');
  expect(named('検索の本')).toBeDefined();
});

it('自分の本がなければ、このノートを入れた本を作る画面へ案内する', async () => {
  api.books = [];
  await press('本に入れる');
  expect(dialog()?.textContent).toContain('自分の本はまだありません');
  expect(dialog()?.querySelector('a')?.getAttribute('href')).toBe('/books/new?note=n-1');
});

it('新しい本を作る画面へ移ると閉じ、戻ったときに前の並びを開いたままにしない', async () => {
  await press('本に入れる');
  const link = dialog()?.querySelector('a');
  // jsdom はページを移れないので、移る動きだけを止める
  link?.addEventListener('click', (event) => event.preventDefault());
  await act(async () => link?.click());
  expect(dialog()).toBeNull();
});

it('閉じて開き直したあとに、前に始めた読み込みが失敗しても、あとから読めた並びを消さない', async () => {
  let fail = (_: Error) => {};
  api.wait = new Promise((_, reject) => {
    fail = reject;
  });
  await press('本に入れる');
  await press('閉じる');
  api.wait = null;
  await press('本に入れる');
  expect(named('検索の本')).toBeDefined();
  await act(async () => fail(new Error('時間切れ')));
  expect(named('検索の本')).toBeDefined();
});

it('入れるのを待つ間に閉じて開き直しても、書き終わったあとの並びを出す', async () => {
  let finish = () => {};
  api.saving = new Promise((resolve) => {
    finish = resolve;
  });
  await press('本に入れる');
  await press('検索の本');
  await press('閉じる');
  await press('本に入れる');
  expect(named('検索の本')?.getAttribute('aria-pressed')).not.toBe('false');
  await act(async () => finish());
  expect(named('検索の本')?.getAttribute('aria-pressed')).toBe('true');
});

it('選択後に公開した本には追加せず、一覧を開き直すよう伝える', async () => {
  await press('本に入れる');
  const book = api.books[0];
  if (!book) throw new Error('本がない');
  Object.assign(book, { version: 2, visibility: 'public' });
  await press('検索の本');
  expect(book.noteIds).toEqual(['n-2']);
  expect(dialog()?.textContent).toContain('開き直してください');
});

it('公開本の末尾にある見出しを確認するまでは追加しない', async () => {
  api.heading = true;
  await press('本に入れる');
  await press('検索の本');
  expect(dialog()?.textContent).toContain('次回未確定');
  expect(api.books[0]?.version).toBe(1);
  await press('検索の本');
  expect(api.books[0]?.noteIds).toEqual(['n-2', 'n-1']);
  api.heading = false;
});

it('見出しの確認後に改訂されたら、追加せず本文を読み込み直せる', async () => {
  api.heading = true;
  await press('本に入れる');
  await press('検索の本');
  api.revised = true;
  await press('検索の本');
  expect(dialog()?.textContent).not.toContain('次回未確定');
  expect(dialog()?.textContent).toContain('追加していません');
  await press('ノートを読み込み直す');
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(dialog()).toBeNull();
  expect(api.books[0]?.version).toBe(1);
});
