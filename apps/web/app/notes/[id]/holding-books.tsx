import { getTranslations } from 'next-intl/server';
import type { BookSummary } from '../../../lib/api';
import { BOOKS_ID } from '../../../lib/note-sections';
import { BookItem } from '../../books/book-item';
import { ListRetry } from '../../list-retry';
import { noteList } from '../../styles';

/** 読む画面の「このノートが入っている本」。読める本だけが届く。なければ何も出さない */
export async function HoldingBooks({ books: loading }: { books: Promise<BookSummary[] | null> }) {
  const t = await getTranslations('HoldingBooks');
  const books = await loading;
  if (books === null) return <ListRetry>{t('failed')}</ListRetry>;
  if (books.length === 0) return null;
  return (
    <section aria-labelledby={BOOKS_ID}>
      <h2 id={BOOKS_ID}>{t('title')}</h2>
      <ul className={noteList}>
        {books.map((book) => (
          <BookItem key={book.id} book={book} />
        ))}
      </ul>
    </section>
  );
}
