import type { Metadata } from 'next';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { Fragment } from 'react';
import { PenIcon } from '../../../components/ui/icons';
import { ClientMessages } from '../../../i18n/client-messages';
import type { NoteSummary } from '../../../lib/api';
import { forPage, serverApi } from '../../../lib/api-server';
import {
  bookNotePath,
  bookPath,
  bookSections,
  DEFAULT_BOOK_EMOJI,
  resumeNoteId,
} from '../../../lib/books';
import { getNoteWords } from '../../../lib/get-note-words';
import { bookTitle, dataTitle } from '../../../lib/page-title';
import { useNoteWords } from '../../../lib/use-note-words';
import { AuthorLink } from '../../author-link';
import { OutdatedMark } from '../../outdated-mark';
import { BackLink } from '../../page-header';
import { RelativeTime } from '../../relative-time';
import { RereadAfterReading } from '../../reread-after-reading';
import { SkeletonWhenSlow } from '../../skeleton-when-slow';
import { actions, badge, cardLink, hint, linkButton, noteMeta } from '../../styles';
import { MissingChapters } from '../book-notices';
import { DeleteBookButton } from './delete-book-button';

type Params = Promise<{ id: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  return dataTitle(bookTitle((await params).id));
}

/**
 * 本のページ。紹介文と、読む順に並べたノートを、見出しで区切って出す。読めないノートは API が除く。
 * 自分が読んだノートに印を付け、最初からか続きから読み始められるようにする。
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
  const api = await serverApi();
  const [t, tItem, words, book, reads] = await Promise.all([
    getTranslations('Book'),
    getTranslations('BookItem'),
    getNoteWords(),
    forPage(path, api.books.get({ id })),
    // 読んだ印がなくても本は読めるので、読み込めなければ印を付けずに出す
    api.books.reads({ id }).catch(() => ({ noteIds: [] })),
  ]);
  // 入れたノートの ID は、作った人にだけ届く
  const mine = book.noteIds !== null;
  // 作った人には、ノートをまだ入れていないことと、入れたノートがどれも読めなくなったことを分けて知らせる
  const empty = !mine ? 'empty' : book.noteIds?.length === 0 ? 'emptyMine' : 'allUnreadable';
  const readNoteIds = new Set(reads.noteIds);
  const [firstNote] = book.notes;
  const resume = resumeNoteId(book.notes, readNoteIds);
  return (
    <>
      <RereadAfterReading
        ids={book.notes.map((note) => note.id).filter((noteId) => !readNoteIds.has(noteId))}
      />
      <div className="mb-3 text-meta">
        <BackLink href="/books" label={t('all')} />
      </div>
      <p aria-hidden="true" className="m-0 text-emoji leading-none">
        {book.emoji ?? DEFAULT_BOOK_EMOJI}
      </p>
      <h1 className="mt-2 mb-4 wrap-anywhere">{book.title}</h1>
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
      {(firstNote !== undefined || mine) && (
        <div className={`${actions} mt-4`}>
          {resume !== null && (
            <Link href={bookNotePath(book.id, resume)} className={linkButton('primary')}>
              {t('resume')}
            </Link>
          )}
          {firstNote !== undefined && (
            <Link
              href={bookNotePath(book.id, firstNote.id)}
              className={linkButton(resume === null ? 'primary' : 'default')}
            >
              {t('start')}
            </Link>
          )}
          {mine && (
            <>
              <Link href={`${path}/edit`} className={linkButton()}>
                <PenIcon />
                {t('edit')}
              </Link>
              <ClientMessages names={['DeleteBook']}>
                {/* 版が変わったら、前の版で開いていた削除確認を閉じる。 */}
                <DeleteBookButton
                  key={book.version}
                  version={book.version}
                  id={book.id}
                  title={book.title}
                />
              </ClientMessages>
            </>
          )}
        </div>
      )}
      <h2>{t('contents')}</h2>
      <MissingChapters book={book} />
      {book.notes.length === 0 ? (
        <p className={hint}>{t(empty)}</p>
      ) : (
        bookSections(book).map(({ heading, first, notes }) => (
          <Fragment key={first}>
            {heading !== null && <h3 className="wrap-anywhere">{heading}</h3>}
            <ol start={first} className="m-0 list-none border-b border-b-border p-0">
              {notes.map((note) => (
                <BookNote
                  key={note.id}
                  bookId={book.id}
                  note={note}
                  mine={mine}
                  read={readNoteIds.has(note.id)}
                />
              ))}
            </ol>
          </Fragment>
        ))
      )}
    </>
  );
}

/** 目次の 1 行。行のどこを押してもノートに移る。mine は見ている人が本を作った人か、read は見ている人がこのノートを読んだか */
function BookNote({
  bookId,
  note,
  mine,
  read,
}: {
  bookId: string;
  note: NoteSummary;
  mine: boolean;
  read: boolean;
}) {
  const t = useTranslations('Book');
  const words = useNoteWords();
  return (
    <li className="group relative border-t border-t-border py-4">
      <Link
        href={bookNotePath(bookId, note.id)}
        className={`${cardLink} wrap-anywhere font-bold text-fg text-lead leading-snug after:rounded-control`}
      >
        <span className="text-muted tabular-nums">#{note.number}</span>{' '}
        {/* 印もリンクの名前に入れ、リンクをたどって読み上げても、開く前に古いと分かるようにする */}
        {words.displayTitle(note.title)} <OutdatedMark status={note.status} />
      </Link>
      <div className={`${noteMeta} mt-1`}>
        {read && <span className={badge}>{t('read')}</span>}
        <AuthorLink user={note.author} />
        <span>
          {t('noteUpdated')} <RelativeTime iso={note.updatedAt} />
        </span>
        {note.visibility !== 'public' && (
          <>
            <span className={badge}>{words.t(note.visibility)}</span>
            {mine && <span>{t('hidden')}</span>}
          </>
        )}
      </div>
    </li>
  );
}
