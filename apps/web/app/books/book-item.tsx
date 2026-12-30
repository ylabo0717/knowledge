import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { BookSummary } from '../../lib/api';
import { bookPath, DEFAULT_BOOK_EMOJI } from '../../lib/books';
import { useNoteWords } from '../../lib/use-note-words';
import { AuthorLink } from '../author-link';
import { RelativeTime } from '../relative-time';
import { badge, card, cardLink, noteMeta } from '../styles';

/** 本の一覧の 1 冊（カード）。ノートのカード（note-item.tsx）と同じく、どこを押しても本のページに移る */
export function BookItem({ book }: { book: BookSummary }) {
  const t = useTranslations('BookItem');
  const words = useNoteWords();
  return (
    <li className={`group relative transition-colors hover:border-accent/50 ${card}`}>
      <div className="flex items-start gap-3 sm:gap-4">
        <span
          aria-hidden="true"
          className="grid size-11 shrink-0 place-items-center rounded-control bg-canvas text-emoji leading-none sm:size-14"
        >
          {book.emoji ?? DEFAULT_BOOK_EMOJI}
        </span>
        <div className="min-w-0 grow">
          <Link
            href={bookPath(book.id)}
            className={`${cardLink} wrap-anywhere font-bold text-lead text-fg leading-snug after:rounded-card`}
          >
            {book.title}
          </Link>
          <div className={`${noteMeta} mt-1.5`}>
            <AuthorLink user={book.author} />
            <span>{t('notes', { count: book.noteCount })}</span>
            <span>
              {t('updated')} <RelativeTime iso={book.updatedAt} />
            </span>
            {book.visibility === 'private' && <span className={badge}>{words.t('private')}</span>}
          </div>
          {book.description !== '' && (
            <p className="m-0 mt-1 line-clamp-2 wrap-anywhere text-fg text-meta">
              {book.description}
            </p>
          )}
        </div>
      </div>
    </li>
  );
}
