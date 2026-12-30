'use client';

import { BOOK_NOTES_MAX } from '@knowledge/contract';
import { ORPCError } from '@orpc/client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { Dialog, DialogClose, DialogContent, DialogTitle } from '../../../components/ui/dialog';
import { BookOpenIcon, CheckIcon, PlusIcon, XIcon } from '../../../components/ui/icons';
import { Toggle } from '../../../components/ui/toggle';
import { type BookSummary, browserApi } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import {
  type MembershipResult,
  type MyBooks,
  myBooks,
  setInBook,
} from '../../../lib/book-membership';
import { bookPath, DEFAULT_BOOK_EMOJI, newBookPath } from '../../../lib/books';
import { useNoteWords } from '../../../lib/use-note-words';
import { Failure } from '../../failure-message';
import { actionButton, actions, badge, linkButton, textLink } from '../../styles';
import { SectionRetry } from './section';

/** 自分の本。読み込む前は null、読めなければ failed */
type LoadedBooks = MyBooks | 'failed' | null;

/**
 * 読む画面の題の下に、履歴や Markdown と並べる「本に入れる」。押すと自分の本を並べたダイアログを開き、
 * 本ごとのボタンで、このノートを本の最後に入れるか外す。押すたびに送り、閉じるのを待たない。
 * 新しい本を作る画面へも移れる。reader は読んでいる人
 */
export function AddToBook({
  noteId,
  revision,
  reader,
}: {
  noteId: string;
  revision: number;
  reader: { id: string; handle: string };
}) {
  const t = useTranslations('AddToBook');
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [mine, setMine] = useState<LoadedBooks>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  /** 最後に始めた読み込みの番号。閉じて開き直したあとに届いた、前の読み込みの結果は使わない */
  const latest = useRef(0);
  /** 送っている途中の入れる・外す。すべて終わると済む */
  const saving = useRef<Promise<unknown>>(Promise.resolve());

  async function load() {
    latest.current += 1;
    const order = latest.current;
    setMine(null);
    // 送っている途中で閉じて開き直したときに、書く前の並びを読まない
    await saving.current;
    const loaded = await myBooks(browserApi.books, reader.handle, noteId).catch(
      () => 'failed' as const,
    );
    if (order === latest.current) setMine(loaded);
  }

  function save(bookId: string, version: number, included: boolean, confirmedHeading?: string) {
    const sent = setInBook(
      browserApi.books,
      { bookId, version, noteId, writer: reader.id, revision, confirmedHeading },
      included,
    );
    saving.current = Promise.allSettled([saving.current, sent]);
    return sent;
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="dialog"
        onClick={() => {
          setOpen(true);
          void load();
        }}
        className={actionButton}
      >
        <BookOpenIcon />
        {t('open')}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent finalFocus={() => trigger.current}>
          <DialogTitle>{t('title')}</DialogTitle>
          <div className="overflow-y-auto overscroll-contain">
            <MyBookList
              mine={mine}
              onRetry={load}
              save={save}
              // 「このノートが入っている本」と、戻った本のページにも出す
              onSaved={() => router.refresh()}
            />
          </div>
          <div className={actions}>
            {/* 移った先から戻ると、この画面は開いたときの状態のまま出るので、閉じておく */}
            <Link
              href={newBookPath(noteId)}
              onClick={() => setOpen(false)}
              className={`${linkButton()} box-border`}
            >
              <PlusIcon />
              {t('create')}
            </Link>
            <DialogClose>
              <XIcon />
              {t('close')}
            </DialogClose>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** ダイアログの中の、自分の本の並び。読み込み中・失敗・0 冊のときは、そのことを出す */
function MyBookList({
  mine,
  onRetry,
  save,
  onSaved,
}: {
  mine: LoadedBooks;
  onRetry: () => void;
  save: (
    bookId: string,
    version: number,
    included: boolean,
    confirmedHeading?: string,
  ) => Promise<MembershipResult>;
  onSaved: () => void;
}) {
  const t = useTranslations('AddToBook');
  if (mine === null) {
    return (
      <p role="status" className="m-0 text-muted">
        {t('loading')}
      </p>
    );
  }
  if (mine === 'failed') {
    return (
      <SectionRetry pending={false} onRetry={onRetry}>
        {t('loadFailed')}
      </SectionRetry>
    );
  }
  if (mine.books.length === 0) return <p className="m-0">{t('none')}</p>;
  // 同じ題の本が別のページに分かれていても、一覧を読み終えてから見分ける。
  const shownTitle = (title: string) => title.normalize().replace(/\s+/gu, ' ');
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { title } of mine.books) {
    const shown = shownTitle(title);
    if (seen.has(shown)) duplicates.add(shown);
    seen.add(shown);
  }
  return (
    <ul className="m-0 grid list-none grid-cols-[minmax(0,1fr)] p-0">
      {mine.books.map((book, index) => (
        <BookChoice
          key={book.id}
          book={book}
          position={duplicates.has(shownTitle(book.title)) ? index + 1 : null}
          initial={mine.holding.has(book.id)}
          save={(version, included, heading) => save(book.id, version, included, heading)}
          onSaved={onSaved}
        />
      ))}
    </ul>
  );
}

/** 自分の本 1 冊と、入れる・外すのボタン。initial は、開いたときに入っていたか */
function BookChoice({
  book,
  position,
  initial,
  save,
  onSaved,
}: {
  book: BookSummary;
  position: number | null;
  initial: boolean;
  save: (
    version: number,
    included: boolean,
    confirmedHeading?: string,
  ) => Promise<MembershipResult>;
  onSaved: () => void;
}) {
  const t = useTranslations('AddToBook');
  const words = useNoteWords();
  const errorMessage = useApiErrorMessage();
  const item = useTranslations('BookItem');
  const [{ version, noteCount }, setSaved] =
    useState<Pick<BookSummary, 'version' | 'noteCount'>>(book);
  // 紹介文や件数も同じなら、一覧での位置とリンクで目次を見比べられる。
  const details =
    position === null
      ? ''
      : [
          t('position', { position }),
          book.description
            .trim()
            .replace(/\s+/gu, ' ')
            .replace(/^(.{40}).+$/u, '$1…'),
          item('notes', { count: noteCount }),
        ]
          .filter(Boolean)
          .join(' · ');
  const title = details ? t('choice', { title: book.title, details }) : book.title;
  const [included, setIncluded] = useState(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const router = useRouter();
  const [unavailable, setUnavailable] = useState(false);
  const [heading, setHeading] = useState<string>();
  async function toggle() {
    setPending(true);
    setError(null);
    try {
      const result = await save(version, !included, heading);
      if (typeof result === 'object' && 'heading' in result) {
        setHeading(result.heading);
        return;
      }
      setHeading(undefined);
      if (result === 'changed') {
        setError(t('changed'));
        return;
      }
      if (result === 'full') {
        setError(t('full', { max: BOOK_NOTES_MAX }));
        return;
      }
      setSaved(result);
      setIncluded(!included);
      onSaved();
    } catch (e) {
      if (e instanceof ORPCError && e.code === 'BOOK_NOTES_UNAVAILABLE') {
        setHeading(undefined);
        setUnavailable(true);
        return;
      }
      setError(errorMessage(e, t(included ? 'removeFailed' : 'failed')));
    } finally {
      setPending(false);
    }
  }

  return (
    <li className="grid gap-1 border-b border-b-border py-2 last:border-b-0">
      {/* 文字を大きくして題の幅が足りなくなったら、ボタンを次の行に送る */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span aria-hidden="true">{book.emoji ?? DEFAULT_BOOK_EMOJI}</span>
        <span className="min-w-0 grow basis-24 wrap-anywhere">
          {details ? (
            <a
              href={bookPath(book.id)}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t('inspect', { title })}
            >
              <span className={textLink}>{book.title}</span>
              <span className="block text-muted text-meta wrap-anywhere">{details}</span>
            </a>
          ) : (
            book.title
          )}{' '}
          {book.visibility === 'private' && <span className={badge}>{words.t('private')}</span>}
        </span>
        <span className="ml-auto shrink-0">
          <Toggle
            tone="accent"
            size="small"
            pressed={included}
            onPressedChange={toggle}
            disabled={pending || unavailable}
            aria-label={
              heading
                ? t('confirmHeading', { title, heading })
                : t(included ? 'isIn' : 'put', { title })
            }
            data-agent-confirm={
              heading
                ? t('confirmHeading', { title, heading })
                : t(included ? 'agentRemove' : 'agent', { title })
            }
          >
            {included ? <CheckIcon /> : <PlusIcon />}
            {heading ? t('confirm') : t(included ? 'included' : 'add')}
          </Toggle>
        </span>
      </div>
      {unavailable && (
        <>
          <Failure className="m-0 text-meta">{t('unavailable')}</Failure>
          <DialogClose onClick={() => router.refresh()}>{t('reload')}</DialogClose>
        </>
      )}
      {heading && (
        <p className="m-0 text-meta wrap-anywhere" role="status">
          {t('heading', { heading })}
        </p>
      )}
      {error !== null && <Failure className="m-0 text-meta">{error}</Failure>}
    </li>
  );
}
