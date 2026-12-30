import { ORPCError } from '@orpc/client';
import { expect, it } from 'vitest';
import type { Book, BookSummary } from './api';
import { myBooks, setInBook } from './book-membership';

type Update = {
  headers: { 'if-match'?: string };
  body: { noteIds?: string[]; outline?: { id: string }[] };
};

/** 本が 1 冊ある API。before は、書き換えが届く直前に起こること、lost は応答だけを失う回数、state.ignored は送った並びを書かずに、いまの本を返す回数 */
function booksApi(noteIds: string[] | null, before: (() => void) | null = null, lost = 0) {
  const state = { noteIds, version: 1, sent: [] as (string[] | null)[], before, lost, ignored: 0 };
  const book = () =>
    ({
      id: 'b-1',
      noteIds: state.noteIds,
      noteCount: state.noteIds?.length ?? 0,
      outline: state.noteIds?.map((id) => ({ kind: 'note', id })),
      version: state.version,
    }) as Book;
  const api = {
    get: async () => book(),
    update: async ({ headers, body }: Update) => {
      state.before?.();
      if (headers['if-match'] !== String(state.version)) {
        throw new ORPCError('CONFLICT', { defined: true, status: 409, data: { current: book() } });
      }
      if (state.ignored > 0) {
        state.ignored -= 1;
        return book();
      }
      state.noteIds = body.outline?.map((entry) => entry.id) ?? body.noteIds ?? state.noteIds;
      state.version += 1;
      state.sent.push(state.noteIds);
      if (state.lost > 0) {
        state.lost -= 1;
        throw new TypeError('Failed to fetch');
      }
      return book();
    },
  };
  const set = (included: boolean, version = 1) =>
    setInBook(
      api as unknown as Parameters<typeof setInBook>[0],
      { bookId: 'b-1', version, noteId: 'n-1', writer: 'u-1', revision: 3 },
      included,
    );
  return { state, set };
}

it('いまの並びの最後に足し、外すとほかの並びは変えない', async () => {
  const { state, set } = booksApi(['n-2', 'n-3']);
  expect(await set(true)).toEqual({ version: 2, noteCount: 3 });
  expect(await set(false, 2)).toEqual({ version: 3, noteCount: 2 });
  expect(state.sent).toEqual([
    ['n-2', 'n-3', 'n-1'],
    ['n-2', 'n-3'],
  ]);
});

it('送る間にほかの画面が並びを変えていたら、その並びに送り直さない', async () => {
  const { state, set } = booksApi(['n-2']);
  state.before = () => {
    state.before = null;
    state.noteIds = ['n-3', 'n-2'];
    state.version += 1;
  };
  expect(await set(true)).toBe('changed');
  expect(state.sent).toEqual([]);
});

it('ほかの画面の更新が続いても一度で止まる', async () => {
  const { state, set } = booksApi(['n-2']);
  state.before = () => {
    state.version += 1;
  };
  expect(await set(true)).toBe('changed');
  expect(state.version).toBe(2);
});

it('応答だけを失ったあとに押し直しても、二重に足さない', async () => {
  const { state, set } = booksApi(['n-2'], null, 1);
  await expect(set(true)).rejects.toThrow('Failed to fetch');
  expect(await set(true)).toBe('changed');
  expect(await set(true, 2)).toEqual({ version: 2, noteCount: 2 });
  expect(state.sent).toEqual([['n-2', 'n-1']]);
});

it('応答が送った並びと違えば、入れたことにせず失敗を伝える', async () => {
  const { state, set } = booksApi(['n-2']);
  state.ignored = 1;
  await expect(set(true)).rejects.toThrow();
  expect(await set(true)).toEqual({ version: 2, noteCount: 2 });
  expect(state.noteIds).toEqual(['n-2', 'n-1']);
  state.ignored = Number.POSITIVE_INFINITY;
  await expect(set(false, 2)).rejects.toThrow();
});

it('いまログインしている人の本でなければ（noteIds が届かなければ）、入れた・外したことにしない', async () => {
  const { state, set } = booksApi(null);
  await expect(set(false)).rejects.toThrow();
  await expect(set(true)).rejects.toThrow();
  expect(state.sent).toEqual([]);
});

it('上限まで入っていれば送らない。入っているものを外すことはできる', async () => {
  const others = Array.from({ length: 99 }, (_, i) => `x-${i}`);
  const { state, set } = booksApi([...others, 'x-99']);
  expect(await set(true)).toBe('full');
  expect(state.sent).toEqual([]);
  state.noteIds = [...others, 'n-1'];
  expect(await set(false)).toEqual({ version: 2, noteCount: 99 });
  expect(state.sent).toEqual([others]);
});

it('自分の本を続きのページまで読み、ノートを入れた本を見分ける', async () => {
  const ids = Array.from({ length: 3 }, (_, i) => `b-${i}`);
  const list = async ({ note, cursor }: { note?: string; cursor?: string }) => {
    const found = note === undefined ? ids : ['b-2'];
    const from = Number(cursor ?? 0);
    return {
      books: found.slice(from, from + 1).map((id) => ({ id }) as BookSummary),
      nextCursor: from + 1 < found.length ? String(from + 1) : null,
    };
  };
  const mine = await myBooks({ list } as unknown as Parameters<typeof myBooks>[0], 'alice', 'n-1');
  expect(mine.books.map(({ id }) => id)).toEqual(ids);
  expect(mine.holding).toEqual(new Set(['b-2']));
});
