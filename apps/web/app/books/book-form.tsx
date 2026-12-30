'use client';

import {
  BOOK_DESCRIPTION_MAX_LENGTH,
  BOOK_HEADINGS_MAX,
  BOOK_NOTES_MAX,
  bookVisibility,
  NOTE_TITLE_MAX_LENGTH,
} from '@knowledge/contract';
import { safe } from '@orpc/client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  type FormEvent,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { Button } from '../../components/ui/button';
import { Field, FieldLabel } from '../../components/ui/field';
import { HeadingIcon, SaveIcon, XIcon } from '../../components/ui/icons';
import { Input } from '../../components/ui/input';
import { Radio, RadioGroup } from '../../components/ui/radio';
import { Textarea } from '../../components/ui/textarea';
import { type Book, browserApi, type SearchResult } from '../../lib/api';
import { useApiErrorText } from '../../lib/api-error-message';
import { bookBackup } from '../../lib/book-backup';
import { type BookSaved, bookSaver } from '../../lib/book-saver';
import { changedSelection } from '../../lib/book-selection';
import { type BookRow, type BookRowNote, bookPath, bookRows } from '../../lib/books';
import { type PendingMove, startMove } from '../../lib/pending-move';
import { requestFailure } from '../../lib/request-failure';
import { UnsavedMark } from '../../lib/unsaved-mark';
import { useNoteWords } from '../../lib/use-note-words';
import { ClientForm } from '../client-form';
import { Failure } from '../failure-message';
import { NoteFinder, numberedTitle } from '../note-finder';
import { EmojiPicker } from '../notes/emoji-picker';
import { CopyButton } from '../settings/tokens/copy-button';
import { actions, hint, linkButton } from '../styles';
import { BookRows } from './book-rows';

/**
 * 本を作る・編集する欄。並べ替えの途中を人に見せないよう自動では保存せず、「保存する」でまとめて送り、本のページへ移る。
 * book が null なら新しく作り、first を初めから並べておく。userId は書いている人
 */
export function BookForm({
  book,
  first = [],
  userId,
}: {
  book: Book | null;
  first?: BookRowNote[];
  userId: string;
}) {
  const t = useTranslations('BookForm');
  const { displayTitle, joinTags: joinNames } = useNoteWords();
  const errorText = useApiErrorText();
  const router = useRouter();
  const [saver] = useState(() =>
    bookSaver(browserApi.books, book, userId, () => crypto.randomUUID()),
  );
  const [emoji, setEmoji] = useState(book?.emoji ?? null);
  const [visibility, setVisibility] = useState<Book['visibility']>(book?.visibility ?? 'private');
  const [rows, setRows] = useState<BookRow[]>(() => {
    if (book !== null) return bookRows(book);
    return first.map((note) => ({ kind: 'note', id: note.id, note }));
  });
  const [changed, setChanged] = useState(false);
  /** 「キャンセル」で、保存していない変更を捨てて離れたか */
  const [discarded, setDiscarded] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | { backup: string } | null>(null);
  /** 並びを変えたことの読み上げ。続けて同じ文になっても（同じ題の見出しを越えたときなど）読み上げるよう、count で要素を作り直す */
  const [announcement, setAnnouncement] = useState({ text: '', count: 0 });
  const visibilityId = useId();
  const visibilityHint = useId();
  const headingsFullId = useId();
  const notesSection = useRef<HTMLElement>(null);
  const noteRows = rows.filter((row) => row.kind === 'note');
  const headingsFull = rows.length - noteRows.length >= BOOK_HEADINGS_MAX;

  // 最後の 1 件を外すと並びごと消えるので、フォーカスを追加する欄へ移す
  useLayoutEffect(() => {
    if (!changed || rows.length > 0 || document.activeElement !== document.body) return;
    notesSection.current?.querySelector('input')?.focus();
  }, [changed, rows]);

  function markChanged() {
    setChanged(true);
    // 「キャンセル」を押してから移るまでの間に、また書き始めた
    setDiscarded(false);
  }

  function titleOf(row: BookRow) {
    if (row.kind === 'heading') return row.title.trim() || t('headingUntitled');
    return row.note === null ? t('unreadable') : numberedTitle(row.note, displayTitle);
  }

  /** 保存を待つ間の画面の移動。待っていなければ null */
  const move = useRef<PendingMove | null>(null);
  const saved = useRef(false);
  // 隠れて残ったこの画面に「戻る」で来たとき（effect がやり直される）に呼ぶ
  const shownAgain = useEffectEvent(() => {
    // まだ待っている間に帰ってきたら、離れたことを取り消し、保存できたら本のページへ移す
    if (move.current !== null) move.current = startMove();
    // 捨てた変更も「戻る」で来ると欄に残っているので、また保存していない変更として扱う
    setDiscarded(false);
    // 離れている間に保存できていたら、続けて編集できるように戻す。次の保存は同じ本を更新する
    if (!saved.current) return;
    saved.current = false;
    setPending(false);
  });
  useEffect(() => shownAgain(), []);

  function changeRows(next: BookRow[], message: string) {
    setRows(next);
    setAnnouncement(({ count }) => ({ text: message, count: count + 1 }));
    markChanged();
  }
  const add = (note: SearchResult) =>
    changeRows(
      [...rows, { kind: 'note', id: note.id, note }],
      t('added', { title: numberedTitle(note, displayTitle) }),
    );

  const focusHeading = (id: string) =>
    notesSection.current?.querySelector<HTMLElement>(`[data-heading="${id}"]`)?.focus();
  /** 名前のない見出しを at 番目に足し、続けて名前を書けるようにする */
  function addHeading(at: number) {
    const id = crypto.randomUUID();
    flushSync(() =>
      changeRows(rows.toSpliced(at, 0, { kind: 'heading', id, title: '' }), t('headingAdded')),
    );
    focusHeading(id);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    const title = String(data.get('title') ?? '');
    setError(null);
    if (title.trim() === '') {
      setError(t('nameRequired'));
      return;
    }
    const blank = rows.find((row) => row.kind === 'heading' && row.title.trim() === '');
    if (blank) {
      setError(t('headingRequired'));
      focusHeading(blank.id);
      return;
    }
    move.current = startMove();
    setPending(true);
    // 先に変更された章の題を知らせ、通信中の改訂は保存時に公開版で確かめる。収録後は最新版に追従する。
    const original = saver.savedNoteIds();
    const { data: stale, error: readError } = await safe(
      changedSelection(
        noteRows.flatMap((row) => (row.note ? [row.note] : [])),
        original,
        (id) => browserApi.notes.get({ id, format: 'none' }),
      ),
    );
    if (readError || stale) {
      move.current = null;
      setPending(false);
      setError(
        stale
          ? t('noteChanged', { title: numberedTitle(stale, displayTitle) })
          : requestFailure(readError, t('noteCheckFailed'), errorText).message,
      );
      return;
    }
    const description = String(data.get('description') ?? '');
    const result = await saver.save({
      title,
      emoji,
      description,
      visibility,
      outline: rows.map((row) =>
        row.kind === 'heading'
          ? { kind: 'heading', title: row.title }
          : {
              kind: 'note',
              id: row.id,
              revision: original.includes(row.id) ? undefined : row.note?.revision,
            },
      ),
    });
    const stands = move.current.stands();
    move.current = null;
    if (result.kind === 'saved') {
      saved.current = true;
      setChanged(false);
      // 保存した画面に「戻る」で戻らないよう、履歴を置き換える。待つ間にほかのページへ移っていれば飛ばさない
      if (stands) router.replace(bookPath(result.id));
      router.refresh();
      return;
    }
    setPending(false);
    if (result.kind === 'changed') {
      // ほかの人の変更と混ぜず、保存を押したときの入力だけを控える。
      const labels = rows.map((row) => ({
        kind: row.kind,
        label: row.kind === 'heading' ? t('backupHeading', { title: row.title }) : titleOf(row),
      }));
      setError({ backup: bookBackup(title, description, labels) });
      return;
    }
    setError(failureText(result));
  }

  function failureText(result: Exclude<BookSaved, { kind: 'saved' | 'changed' }>) {
    switch (result.kind) {
      case 'unavailable': {
        const refused = noteRows.filter(({ id }) => result.noteIds.includes(id));
        return t('unavailable', { titles: joinNames(refused.map(titleOf)) });
      }
      case 'failed':
        return requestFailure(result.error, t('unsettled'), errorText).message;
    }
  }

  return (
    <ClientForm className="grid grid-cols-1 gap-6" onSubmit={submit}>
      {changed && !discarded && <UnsavedMark />}
      {/* 保存を待つ間に書き換えた分は送られないので、待つ間は触らせない */}
      <div inert={pending} className="grid grid-cols-1 gap-6">
        <div className="flex items-end gap-2">
          <EmojiPicker
            emoji={emoji}
            onChange={(next) => {
              setEmoji(next);
              markChanged();
            }}
          />
          <div className="min-w-0 grow">
            <Field>
              <FieldLabel>{t('name')}</FieldLabel>
              <Input
                name="title"
                defaultValue={book?.title}
                onChange={markChanged}
                required
                maxLength={NOTE_TITLE_MAX_LENGTH}
                className="box-border w-full min-w-0"
              />
            </Field>
          </div>
        </div>
        <Field>
          <FieldLabel>{t('description')}</FieldLabel>
          <Textarea
            name="description"
            defaultValue={book?.description ?? ''}
            onChange={markChanged}
            maxLength={BOOK_DESCRIPTION_MAX_LENGTH}
            placeholder={t('descriptionExample')}
            rows={3}
          />
        </Field>
        <section ref={notesSection} aria-labelledby="book-notes" className="grid grid-cols-1 gap-2">
          <h2 id="book-notes" className="m-0 text-lead">
            {t('notes', { count: noteRows.length })}
          </h2>
          <p className={`${hint} m-0`}>{t('notesGuide')}</p>
          {rows.length === 0 ? (
            <p className="m-0 text-muted">{t('notesEmpty')}</p>
          ) : (
            <BookRows
              rows={rows}
              titleOf={titleOf}
              onChange={changeRows}
              onAddHeading={addHeading}
              headingsFullId={headingsFull ? headingsFullId : undefined}
            />
          )}
          {noteRows.length >= BOOK_NOTES_MAX ? (
            <Full takeFocus={changed} />
          ) : (
            <NoteFinder
              label={t('add')}
              placeholder={t('placeholder')}
              excluded={new Set(noteRows.map(({ id }) => id))}
              onChoose={add}
            />
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Button
              onClick={() => addHeading(rows.length)}
              disabled={headingsFull}
              aria-describedby={headingsFull ? headingsFullId : undefined}
            >
              <HeadingIcon />
              {t('headingAdd')}
            </Button>
            {headingsFull && (
              <p id={headingsFullId} className="m-0 min-w-0 flex-1 basis-48">
                {t('headingsFull', { max: BOOK_HEADINGS_MAX })}
              </p>
            )}
          </div>
          <p role="status" className="sr-only">
            <span key={announcement.count}>{announcement.text}</span>
          </p>
        </section>
        <div className="grid gap-1">
          <span id={visibilityId} className="font-semibold">
            {t('visibility')}
          </span>
          <RadioGroup
            aria-labelledby={visibilityId}
            aria-describedby={visibilityHint}
            className="flex flex-wrap items-center gap-x-4 gap-y-1"
            value={visibility}
            onValueChange={(next) => {
              if (next === null) return;
              setVisibility(next);
              markChanged();
            }}
          >
            {bookVisibility.options.map((choice) => (
              <Radio key={choice} value={choice} className="flex items-center gap-1">
                {t(`choice.${choice}`)}
              </Radio>
            ))}
          </RadioGroup>
          <p id={visibilityHint} className={`${hint} m-0`}>
            {t(`visibilityGuide.${visibility}`)}
          </p>
        </div>
      </div>
      <div className="grid gap-2 border-t border-t-border pt-4">
        {typeof error === 'string' && <Failure className="m-0 wrap-anywhere">{error}</Failure>}
        {error && typeof error === 'object' && (
          <>
            <Failure className="m-0 wrap-anywhere">
              {t(book === null ? 'createdConflict' : 'conflict')}
            </Failure>
            <Textarea
              readOnly
              aria-label={t('backup')}
              rows={6}
              value={error.backup}
              onFocus={(event) => event.currentTarget.select()}
            />
            <div className={actions}>
              <CopyButton value={error.backup} label={t('copyBackup')} />
            </div>
          </>
        )}
        <div className={actions}>
          <Button type="submit" tone="primary" disabled={pending} data-agent-confirm={t('agent')}>
            <SaveIcon />
            {pending ? t('saving') : t('save')}
          </Button>
          {/* 保存要求を送ったあとは、画面を離れても取り消せない。 */}
          {!pending && (
            <Link
              href={book === null ? '/books' : bookPath(book.id)}
              className={linkButton('default')}
              onNavigate={() => setDiscarded(true)}
            >
              <XIcon />
              {t('cancel')}
            </Link>
          )}
        </div>
      </div>
    </ClientForm>
  );
}

/** 上限まで入れたことの案内。追加する欄と入れ替わるので、欄にあったフォーカス（takeFocus）を受け取る */
function Full({ takeFocus }: { takeFocus: boolean }) {
  const t = useTranslations('BookForm');
  const notice = useRef<HTMLParagraphElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 入れ替わったときだけ移す
  useLayoutEffect(() => {
    if (takeFocus && document.activeElement === document.body) notice.current?.focus();
  }, []);
  return (
    <p ref={notice} tabIndex={-1} className="m-0">
      {t('full', { max: BOOK_NOTES_MAX })}
    </p>
  );
}
