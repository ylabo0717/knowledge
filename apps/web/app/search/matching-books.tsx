import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { BookSummary } from '../../lib/api';
import { bookPath, DEFAULT_BOOK_EMOJI } from '../../lib/books';
import { useNoteWords } from '../../lib/use-note-words';
import { actionLink, badge, card, cardLink, noteMeta } from '../styles';

/**
 * 検索の結果の上に出す、同じ言葉に一致した本。ノートの結果を画面の下へ押しやらないよう、本の一覧のカード（BookItem）でなく、
 * 1 枚のカードに詰めて並べる。allPath は、並べ切れなかったときの、一致する本をすべて並べるパス
 */
export function MatchingBooks({
  books,
  allPath,
}: {
  books: readonly BookSummary[];
  allPath: string | null;
}) {
  const t = useTranslations('Search');
  const tBook = useTranslations('BookItem');
  const words = useNoteWords();
  return (
    <section aria-labelledby="search-books" className="mb-6">
      <h3 id="search-books">{t('books')}</h3>
      <ul className={`m-0 grid list-none grid-cols-[minmax(0,1fr)] gap-3 ${card}`}>
        {books.map((book) => (
          <li key={book.id} className="group relative flex items-start gap-3">
            <span aria-hidden="true">{book.emoji ?? DEFAULT_BOOK_EMOJI}</span>
            <div className="min-w-0 grow">
              <div className="flex flex-wrap items-baseline gap-x-3">
                <Link
                  href={bookPath(book.id)}
                  className={`${cardLink} wrap-anywhere font-bold text-fg after:rounded-control`}
                >
                  {book.title}
                </Link>
                <span className={noteMeta}>
                  {words.authorName(book.author)}
                  <span>{tBook('notes', { count: book.noteCount })}</span>
                  {book.visibility === 'private' && (
                    <span className={badge}>{words.t('private')}</span>
                  )}
                </span>
              </div>
              {book.description !== '' && (
                <p className="m-0 line-clamp-1 wrap-anywhere text-meta text-muted">
                  {book.description}
                </p>
              )}
            </div>
          </li>
        ))}
      </ul>
      {allPath !== null && (
        <p className="mt-3 mb-0 text-meta">
          <Link href={allPath} className={actionLink}>
            {t('allBooks')}
          </Link>
        </p>
      )}
    </section>
  );
}
