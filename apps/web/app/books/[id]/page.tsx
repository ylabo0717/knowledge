import type { Metadata } from 'next';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { Fragment } from 'react';
import { ArrowLeftIcon, PenIcon } from '../../../components/ui/icons';
import { ClientMessages } from '../../../i18n/client-messages';
import type { NoteSummary } from '../../../lib/api';
import { forPage, serverApi } from '../../../lib/api-server';
import { bookNotePath, bookPath, bookSections, DEFAULT_BOOK_EMOJI } from '../../../lib/books';
import { getNoteWords } from '../../../lib/get-note-words';
import { bookTitle, dataTitle } from '../../../lib/page-title';
import { useNoteWords } from '../../../lib/use-note-words';
import { AuthorLink } from '../../author-link';
import { OutdatedMark } from '../../outdated-mark';
import { RelativeTime } from '../../relative-time';
import { SkeletonWhenSlow } from '../../skeleton-when-slow';
import { actionLink, actions, badge, cardLink, hint, linkButton, noteMeta } from '../../styles';
import { DeleteBookButton } from './delete-book-button';

type Params = Promise<{ id: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  return dataTitle(bookTitle((await params).id));
}

/**
 * 本のページ。紹介文と、読む順に並べたノートを、見出しで区切って出す。読めないノートは出さず、番号も詰める（API が除く）。
 * 作った人には編集と削除を出し、ほかの人に出ないことがあるノートに印を付ける。本がないか読めなければ 404
 */
export default function BookPage({ params }: { params: Params }) {
  return (
    <main>
      <SkeletonWhenSlow kind="page" content={BookView({ params })} />
    </main>
  );
}

async function BookView({ params }: { params: Params }) {
  const { id } = await params;
  const path = bookPath(id);
  const [t, tItem, words, book] = await Promise.all([
    getTranslations('Book'),
    getTranslations('BookItem'),
    getNoteWords(),
    forPage(path, (await serverApi()).books.get({ id })),
  ]);
  // 入れたノートの ID は、作った人にだけ届く
  const mine = book.noteIds !== null;
  // 作った人には、ノートをまだ入れていないことと、入れたノートがどれも読めなくなったことを分けて知らせる
  const empty = !mine ? 'empty' : book.noteIds?.length === 0 ? 'emptyMine' : 'allUnreadable';
  return (
    <>
      <Link href="/books" className={`${actionLink} text-meta`}>
        <ArrowLeftIcon />
        {t('all')}
      </Link>
      <p aria-hidden="true" className="m-0 mt-4 text-emoji leading-none">
        {book.emoji ?? DEFAULT_BOOK_EMOJI}
      </p>
      <h1 className="mt-2 mb-4 wrap-anywhere leading-snug">{book.title}</h1>
      <div className={noteMeta}>
        <AuthorLink user={book.author} />
        <span>{tItem('notes', { count: book.noteCount })}</span>
        <time dateTime={book.updatedAt}>
          {t('updated', { at: words.formatDateTime(book.updatedAt) })}
        </time>
        {book.visibility === 'private' && <span className={badge}>{words.t('private')}</span>}
      </div>
      {book.description !== '' && (
        <p className="wrap-anywhere whitespace-pre-wrap">{book.description}</p>
      )}
      {mine && (
        <div className={`${actions} mt-4`}>
          <Link href={`${path}/edit`} className={linkButton()}>
            <PenIcon />
            {t('edit')}
          </Link>
          <ClientMessages names={['DeleteBook']}>
            <DeleteBookButton id={book.id} title={book.title} />
          </ClientMessages>
        </div>
      )}
      <h2>{t('contents')}</h2>
      {book.notes.length === 0 ? (
        <p className={hint}>{t(empty)}</p>
      ) : (
        bookSections(book).map(({ heading, first, notes }) => (
          <Fragment key={first}>
            {heading !== null && (
              <h3 className="mt-8 mb-3 wrap-anywhere text-lead leading-snug">{heading}</h3>
            )}
            <ol start={first} className="m-0 list-none border-b border-b-border p-0">
              {notes.map((note, index) => (
                <BookNote
                  key={note.id}
                  bookId={book.id}
                  note={note}
                  position={first + index}
                  mine={mine}
                />
              ))}
            </ol>
          </Fragment>
        ))
      )}
    </>
  );
}

/** 目次の 1 行。行のどこを押してもノートに移る。mine は、見ている人が本を作った人か */
function BookNote({
  bookId,
  note,
  position,
  mine,
}: {
  bookId: string;
  note: NoteSummary;
  position: number;
  mine: boolean;
}) {
  const t = useTranslations('Book');
  const words = useNoteWords();
  return (
    <li className="group relative flex gap-3 border-t border-t-border py-4 sm:gap-4">
      {/* 番号は、list-none でも読み上げが並びとして伝えるので、見た目だけにする */}
      <span
        aria-hidden="true"
        className="min-w-6 shrink-0 text-right font-bold text-lead text-muted leading-snug tabular-nums"
      >
        {position}
      </span>
      <div className="min-w-0 grow">
        <Link
          href={bookNotePath(bookId, note.id)}
          className={`${cardLink} wrap-anywhere font-bold text-fg text-lead leading-snug after:rounded-control`}
        >
          {/* 印もリンクの名前に入れ、リンクをたどって読み上げても、開く前に古いと分かるようにする */}
          {words.displayTitle(note.title)} <OutdatedMark status={note.status} />
        </Link>
        <div className={`${noteMeta} mt-1`}>
          <AuthorLink user={note.author} />
          <RelativeTime iso={note.updatedAt} />
          {note.visibility !== 'public' && (
            <>
              <span className={badge}>{words.t(note.visibility)}</span>
              {mine && <span>{t('hidden')}</span>}
            </>
          )}
        </div>
      </div>
    </li>
  );
}
