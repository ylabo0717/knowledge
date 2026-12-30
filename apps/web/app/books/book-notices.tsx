import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { Book } from '../../lib/api';
import { bookPath, type OpenBook } from '../../lib/books';
import { useNoteWords } from '../../lib/use-note-words';
import { staleNotice, textLink } from '../styles';

/** URL の本は誰でも指定できる。読み込めた本の現在の目次だけを根拠にし、以前の収録を断定しない。 */
export function RemovedChapter({
  book,
  current,
}: {
  book: Pick<Book, 'id' | 'title'> | null;
  current: OpenBook | null;
}) {
  const t = useTranslations('Book');
  return (
    book &&
    !current && (
      <aside role="note" className={staleNotice}>
        <div className="min-w-0 wrap-anywhere">
          <p className="m-0">{t('notListed')}</p>
          <Link className={textLink} href={bookPath(book.id)}>
            {t('latestContents', { title: book.title })}
          </Link>
        </div>
      </aside>
    )
  );
}

/** 読める目次の順は人によって異なるので、持ち主にだけ届く並びで編集画面の位置を数える。 */
export function MissingChapters({ book }: { book: Pick<Book, 'id' | 'notes' | 'noteIds'> }) {
  const t = useTranslations('Book');
  const { joinTags: joinPositions } = useNoteWords();
  const ids = book.noteIds ?? [];
  const readable = new Set(book.notes.map((note) => note.id));
  const missing = ids.flatMap((id, i) => (readable.has(id) ? [] : [String(i + 1)]));
  return (
    missing.length > 0 && (
      <aside role="note" className={staleNotice}>
        <div className="min-w-0 wrap-anywhere">
          <p className="m-0">
            {t('missing', {
              total: ids.length,
              count: missing.length,
              positions: joinPositions(missing),
            })}
          </p>
          <Link className={textLink} href={`${bookPath(book.id)}/edit`}>
            {t('checkOrder')}
          </Link>
        </div>
      </aside>
    )
  );
}
