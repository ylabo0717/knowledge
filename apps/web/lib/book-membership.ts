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

export type MembershipResult =
  Pick<BookSummary, 'version' | 'noteCount'> | 'changed' | 'full' | { heading: string };

/**
 * 選んだ版だけを書き換え、保存した版の番号と、その人が読めるノートの件数を返す。公開本に足すときは最後の見出しを確認してから、その下に追加する。
 * 版が変わっていたら changed、章の上限で足せなければ full を返す。ほかの失敗は例外を投げる。
 */
export async function setInBook(
  api: Pick<BooksApi, 'get' | 'update'>,
  {
    bookId,
    noteId,
    writer,
    version,
    revision,
    confirmedHeading,
  }: {
    bookId: string;
    noteId: string;
    writer: string;
    version: number;
    revision: number;
    confirmedHeading?: string | undefined;
  },
  included: boolean,
): Promise<MembershipResult> {
  const book = await api.get({ id: bookId });
  const { noteIds } = book;
  // 全章の ID は作った人にだけ届く。ほかのタブで別の人がログインし直すと null になる。
  if (noteIds === null || !book.outline) throw new Error('not the owner of the book');
  if (book.version !== version) return 'changed';
  if (noteIds.includes(noteId) === included) return { version, noteCount: book.noteCount };
  if (included && noteIds.length >= BOOK_NOTES_MAX) return 'full';
  // 末尾の区切りに初めて読める章が入ると、それまで見えなかった見出しも読者に見える。
  if (included && book.visibility === 'public') {
    const last = book.outline.findLast((entry) => entry.kind === 'heading');
    if (last && last.title !== confirmedHeading) return { heading: last.title };
  }

  const { error, data } = await safe(
    api.update(
      {
        params: { id: bookId },
        headers: { 'if-match': String(version) },
        body: included
          ? { outline: [...book.outline, { kind: 'note', id: noteId, revision }] }
          : { noteIds: noteIds.filter((id) => id !== noteId) },
      },
      { context: { writer } },
    ),
  );
  if (error !== null) {
    if (isDefinedError(error) && error.code === 'CONFLICT') return 'changed';
    throw error;
  }
  if (data.noteIds?.includes(noteId) !== included)
    throw new Error('the saved notes differ from the sent ones');
  return { version: data.version, noteCount: data.noteCount };
}
