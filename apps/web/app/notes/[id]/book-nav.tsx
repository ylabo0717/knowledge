'use client';
import { safe } from '@orpc/client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Fragment, type ReactNode, useId, useState } from 'react';
import { ArrowLeftIcon, ArrowRightIcon } from '../../../components/ui/icons';
import { browserApi } from '../../../lib/api';
import {
  bookNotePath,
  bookPath,
  bookSections,
  DEFAULT_BOOK_EMOJI,
  type OpenBook,
  sameBookOrder,
} from '../../../lib/books';
import { startMove } from '../../../lib/pending-move';
import { useNoteWords } from '../../../lib/use-note-words';
import { OutdatedMark } from '../../outdated-mark';
import { tocLink } from '../../styles';

/** 本のページへのリンク */
export function BookLink({ book }: { book: OpenBook }) {
  return (
    <Link href={bookPath(book.id)} className="wrap-anywhere font-semibold">
      <span aria-hidden="true">{book.emoji ?? DEFAULT_BOOK_EMOJI} </span>
      {book.title}
    </Link>
  );
}

/** 本の目次。見出しで区切り、いま読んでいるノートの項目を強め、その下に children（ノートの中の目次）を置く */
export function BookContents({ book, children }: { book: OpenBook; children?: ReactNode }) {
  const { displayTitle } = useNoteWords();
  // 1 つのページに、右の目次と狭い画面の帯の 2 つが出る
  const id = useId();
  return bookSections(book).map(({ heading, first, notes }) => {
    const headingId = heading === null ? undefined : `${id}-${first}`;
    return (
      <Fragment key={first}>
        {heading !== null && (
          <p
            id={headingId}
            className="mt-3 mb-1 wrap-anywhere text-label font-semibold text-muted first:mt-0"
          >
            {heading}
          </p>
        )}
        <ol
          start={first}
          aria-labelledby={headingId}
          className="m-0 grid list-none gap-0.5 border-l border-l-border p-0 text-meta"
        >
          {notes.map((note, i) => {
            const isCurrent = first + i === book.index + 1;
            return (
              <li key={note.id}>
                <Link
                  href={bookNotePath(book.id, note.id)}
                  aria-current={isCurrent ? 'page' : undefined}
                  className={`${tocLink} flex gap-1.5`}
                >
                  <span className="text-muted tabular-nums">#{note.number}</span>
                  <span className="min-w-0 wrap-anywhere">
                    {displayTitle(note.title)} <OutdatedMark status={note.status} />
                  </span>
                </Link>
                {isCurrent && children}
              </li>
            );
          })}
        </ol>
      </Fragment>
    );
  });
}

/** 記事の面の上に畳んで置く、本の題と何件目か。開くと本の目次。広い画面では右の目次（NoteToc）に本の目次があるので、右に置く場所がない HTML だけの記事のほかは出さない */
export function BookStrip({ book }: { book: OpenBook }) {
  const t = useTranslations('BookNav');
  return (
    <details className="mb-6 rounded-control bg-canvas px-4 py-2 text-meta xl:hidden xl:html-only:block print:hidden">
      <summary className="cursor-pointer wrap-anywhere">
        <span aria-hidden="true">{book.emoji ?? DEFAULT_BOOK_EMOJI} </span>
        <span className="font-semibold">{book.title}</span>{' '}
        <span className="whitespace-nowrap text-muted tabular-nums">
          {t('position', { position: book.index + 1, count: book.notes.length })}
        </span>
      </summary>
      <nav aria-label={t('contents')} className="my-2 grid grid-cols-[minmax(0,1fr)] gap-2">
        <BookContents book={book} />
        <Link href={bookPath(book.id)}>{t('page')}</Link>
      </nav>
    </details>
  );
}

/** 本文の下に置く、本の前のノートと次のノートへのリンク。端では、ある側だけを出す */
export function BookPager({ book }: { book: OpenBook }) {
  const t = useTranslations('BookNav');
  const router = useRouter();
  const [notice, setNotice] = useState<'changed' | 'failed' | null>(null);
  async function follow(id: string) {
    const move = startMove();
    const result = await safe(browserApi.books.get({ id: book.id }));
    if (!move.stands()) return;
    if (result.error !== null) {
      setNotice('failed');
      return;
    }
    if (!sameBookOrder(book.notes, result.data.notes)) {
      setNotice('changed');
      router.refresh();
      return;
    }
    router.push(bookNotePath(book.id, id));
  }
  const sections = bookSections(book);
  const headingOf = (index: number) =>
    sections.findLast(({ first }) => first <= index + 1)?.heading;
  const previous = book.notes[book.index - 1];
  const next = book.notes[book.index + 1];
  if (previous === undefined && next === undefined) return null;
  return (
    <nav aria-label={t('pager')} className="mt-12 grid gap-3 sm:grid-cols-2 print:hidden">
      {notice && (
        <p className="sm:col-span-2" role="status">
          {t(notice)} <BookLink book={book} />
        </p>
      )}
      {previous && (
        <PagerLink
          follow={follow}
          bookId={book.id}
          note={previous}
          heading={headingOf(book.index - 1)}
          rel="prev"
        />
      )}
      {next && (
        <PagerLink
          follow={follow}
          bookId={book.id}
          note={next}
          heading={headingOf(book.index + 1)}
          rel="next"
        />
      )}
    </nav>
  );
}

/** 前か次のノート 1 件。広い幅では、次のノートを右に寄せる */
function PagerLink({
  follow,
  bookId,
  note,
  heading,
  rel,
}: {
  follow: (id: string) => void;
  bookId: string;
  note: OpenBook['notes'][number];
  heading: string | null | undefined;
  rel: 'prev' | 'next';
}) {
  const t = useTranslations('BookNav');
  const { displayTitle } = useNoteWords();
  const isNext = rel === 'next';
  return (
    <Link
      href={bookNotePath(bookId, note.id)}
      rel={rel}
      prefetch={false}
      onNavigate={(event) => {
        event.preventDefault();
        follow(note.id);
      }}
      className={`grid content-start gap-1 rounded-card border border-border px-5 py-4 text-fg no-underline transition-colors hover:border-accent/50 hover:no-underline ${isNext ? 'sm:col-start-2 sm:text-right' : ''}`}
    >
      <span
        className={`flex items-center gap-1 text-meta text-muted ${isNext ? 'sm:justify-end' : ''}`}
      >
        {!isNext && <ArrowLeftIcon />}
        {t(isNext ? 'next' : 'previous')}
        {isNext && <ArrowRightIcon />}
      </span>
      {heading ? <span className="wrap-anywhere text-meta text-muted">{heading}</span> : null}
      <span className="wrap-anywhere font-semibold">
        <span className="text-muted tabular-nums">#{note.number}</span> {displayTitle(note.title)}{' '}
        <OutdatedMark status={note.status} />
      </span>
    </Link>
  );
}
