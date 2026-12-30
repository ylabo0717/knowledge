import { expect, it } from 'vitest';
import type { SessionViewer } from '../domain/note.js';
import type { Book, BookContent, BookRepository } from '../ports/index.js';
import { type BookDeps, createBook, updateBook } from './books.js';

const viewer: SessionViewer = { kind: 'session', userId: 'u-1', role: 'member' };
const at = new Date('2026-12-25T10:00:00+09:00');
const content = (title: string): BookContent => ({
  title,
  emoji: null,
  description: '',
  visibility: 'private',
  outline: [],
});
const bookOf = (title: string, version: number): Book => ({
  ...content(title),
  id: 'b-1',
  owner: { id: 'u-1', handle: 'sato', displayName: '佐藤', disabled: false },
  version,
  createdAt: at,
  updatedAt: at,
});

/** 本が 1 冊だけある保存先。作成か更新が確定した直後に、ほかの画面が同じ本を書き換える */
function setup() {
  let stored = bookOf('前の題', 1);
  const confirm = (book: Book) => {
    stored = bookOf('ほかの画面の題', book.version + 1);
    return book;
  };
  const books: BookRepository = {
    resumeChapters: async () => new Map(),
    create: async ({ title }) => ({ kind: 'created', book: confirm(bookOf(title, 1)) }),
    update: async (_, version, { title }) => ({
      kind: 'updated',
      book: confirm(bookOf(title, version + 1)),
    }),
    findById: async () => stored,
    findByIdempotencyKey: async () => null,
    list: async () => ({ books: [stored], next: null }),
    delete: async () => false,
  };
  const deps: BookDeps = {
    books,
    notes: { findSummaries: async () => [] },
    ids: { newId: () => 'b-1' },
    clock: { now: () => at },
  };
  return deps;
}

it('作成は、確定した本を返し、あとから読み直さない', async () => {
  expect(await createBook(setup(), viewer, content('自分の題'), null)).toMatchObject({
    kind: 'created',
    opened: { book: { title: '自分の題', version: 1 } },
  });
});

it('更新は、確定した本を返し、あとから読み直さない', async () => {
  expect(await updateBook(setup(), viewer, 'b-1', 1, { title: '自分の題' })).toMatchObject({
    kind: 'updated',
    opened: { book: { title: '自分の題', version: 2 } },
  });
});
