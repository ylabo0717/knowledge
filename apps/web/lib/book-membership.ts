import { BOOK_NOTES_MAX } from '@knowledge/contract';
import { isDefinedError, safe } from '@orpc/client';
import type { ApiClient, BookSummary } from './api';

type BooksApi = Pick<ApiClient['books'], 'get' | 'list' | 'update'>;

/** 自分の本と、そのうちこのノートを入れたものの ID */
export interface MyBooks {
  books: BookSummary[];
  holding: Set<string>;
}

/** 自分（handle）の本をすべて読み、このノート（note）を入れた本を見分ける */
export async function myBooks(
  api: Pick<BooksApi, 'list'>,
  handle: string,
  note: string,
): Promise<MyBooks> {
  const all = async (query: { author: string; note?: string }) => {
    const books: BookSummary[] = [];
    let cursor: string | undefined;
    do {
      const page = await api.list({ ...query, cursor, limit: 50 });
      books.push(...page.books);
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    return books;
  };
  const [books, holding] = await Promise.all([
    all({ author: handle }),
    all({ author: handle, note }),
  ]);
  return { books, holding: new Set(holding.map(({ id }) => id)) };
}

/** 本の並びを送り直す回数の上限。ほかの画面が続けて変えている間、終わりなく送らない */
const ATTEMPTS = 3;

/**
 * 自分の本の最後にこのノートを足すか、本から外す。並びは全体を置き換えるので、押したときのいまの並びを取り直してから変え、
 * 送る間にほかの画面が変えていたら、その並びに変え直して送る。もう変わっていれば送らない（応答だけを失ったあとに押し直したときも）。
 * 書けたとの応答でも、送ったとおりに変わった並びが返るまでは済んだことにしない。
 * 本の見出しは、noteIds だけを送れば API が残す。
 * full は、上限まで入っていて足せなかったこと。ほかの失敗は投げる
 */
export async function setInBook(
  api: Pick<BooksApi, 'get' | 'update'>,
  { bookId, noteId, writer }: { bookId: string; noteId: string; writer: string },
  included: boolean,
): Promise<'done' | 'full'> {
  let book = await api.get({ id: bookId });
  for (let attempt = 1; ; attempt += 1) {
    const { noteIds } = book;
    // 作った人にだけ届く。ほかのタブで別の人がログインし直すと null になる
    if (noteIds === null) throw new Error('not the owner of the book');
    if (noteIds.includes(noteId) === included) return 'done';
    if (included && noteIds.length >= BOOK_NOTES_MAX) return 'full';
    const next = included ? [...noteIds, noteId] : noteIds.filter((id) => id !== noteId);
    const { error, data } = await safe(
      api.update(
        {
          params: { id: bookId },
          headers: { 'if-match': String(book.version) },
          body: { noteIds: next },
        },
        { context: { writer } },
      ),
    );
    if (error === null) {
      if (data.noteIds?.includes(noteId) === included) return 'done';
      if (attempt === ATTEMPTS) throw new Error('the saved notes differ from the sent ones');
      book = data;
      continue;
    }
    if (!isDefinedError(error) || error.code !== 'CONFLICT' || attempt === ATTEMPTS) throw error;
    book = error.data.current;
  }
}
