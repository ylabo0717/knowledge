'use client';

import { safe } from '@orpc/client';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/ui/button';
import { Checkbox } from '../../components/ui/checkbox';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '../../components/ui/dialog';
import { ArrowRightIcon, UserIcon, XIcon } from '../../components/ui/icons';
import { type AdminUser, browserApi } from '../../lib/api';
import { useApiErrorMessage } from '../../lib/api-error-message';
import { requestFailure } from '../../lib/request-failure';
import { Failure } from '../failure-message';
import { type PersonCandidate, PersonSearch } from '../notes/person-search';
import { actions } from '../styles';

type Recipient = Pick<PersonCandidate, 'handle' | 'displayName'>;

/**
 * 一覧の無効の人の行の「ノートを引き継ぐ」。ダイアログで引き継ぐ人を 1 人選んで確かめ、結果もダイアログに出す。
 * 候補（GET /users）に自分は出ないので、me を選ぶボタンを別に置く
 */
export function TransferNotesButton({ user, me }: { user: AdminUser; me: Recipient }) {
  const t = useTranslations('TransferNotes');
  const [round, setRound] = useState(0);
  const target = { displayName: user.displayName, handle: user.handle };
  return (
    <Dialog>
      <DialogTrigger aria-label={t('label', target)}>
        <ArrowRightIcon />
        {t('open')}
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>{t('title', target)}</DialogTitle>
        <TransferForm
          key={round}
          user={user}
          me={me}
          restart={() => setRound((value) => value + 1)}
        />
      </DialogContent>
    </Dialog>
  );
}

type Preview = Awaited<ReturnType<typeof browserApi.admin.users.transferPreview>>;
type Choice = number | string;

function TransferList({
  preview,
  selected,
  onChange,
  pending,
}: {
  preview: Preview;
  selected: Set<Choice>;
  onChange: (next: Set<Choice>) => void;
  pending: boolean;
}) {
  const t = useTranslations('TransferNotes');
  const { notes, publicBooks } = preview;
  if (!notes.length && !publicBooks.length) return <p role="status">{t('none')}</p>;
  function item(key: Choice, label: string) {
    return (
      <Checkbox
        key={key}
        disabled={pending}
        checked={selected.has(key)}
        onCheckedChange={(checked) => {
          const next = new Set(selected);
          if (checked) next.add(key);
          else next.delete(key);
          onChange(next);
        }}
      >
        <span className="wrap-anywhere">{label}</span>
      </Checkbox>
    );
  }
  return (
    <fieldset className="grid min-w-0 gap-2">
      <legend className="font-semibold">{t('items')}</legend>
      <Checkbox
        checked={selected.size === notes.length + publicBooks.length}
        disabled={pending}
        onCheckedChange={(all) =>
          onChange(
            new Set<Choice>(
              all ? [...notes.map((n) => n.number), ...publicBooks.map((b) => b.id)] : [],
            ),
          )
        }
      >
        {t('selectAll')}
      </Checkbox>
      <div className="grid max-h-48 gap-2 overflow-y-auto rounded-control border border-border p-2">
        {notes.map((note) =>
          item(
            note.number,
            t('note', {
              number: note.number,
              title: note.title === null ? t('hidden') : note.title || t('untitled'),
              changed: note.changed ? 'yes' : 'no',
            }),
          ),
        )}
        {publicBooks.map((book) =>
          item(book.id, t('book', { title: book.title, id: book.id.slice(-8) })),
        )}
      </div>
    </fieldset>
  );
}

/** ダイアログの中身と操作。閉じると消えるので、開き直すと初めからになる */
function TransferForm({
  user,
  me,
  restart,
}: {
  user: AdminUser;
  me: Recipient;
  restart: () => void;
}) {
  const t = useTranslations('TransferNotes');
  const errorMessage = useApiErrorMessage();
  const [to, setTo] = useState<Recipient | null>(null);
  const [selected, setSelected] = useState(new Set<Choice>());
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 書いたかどうかが分からない要求があったか。あれば、押し直した結果の 0 件は、前の要求で済んでいるからかもしれない */
  const [unsettled, setUnsettled] = useState(false);
  const [done, setDone] = useState<{ count: number; books: number; to: Recipient } | null>(null);

  const result = useRef<HTMLParagraphElement>(null);
  // 押したボタンが結果と入れ替わって消えるので、フォーカスを結果へ移す
  useEffect(() => {
    if (done !== null) result.current?.focus();
  }, [done]);

  useEffect(() => {
    let active = true;
    void safe(browserApi.admin.users.transferPreview({ id: user.id })).then((result) => {
      if (!active) return;
      if (result.error !== null) setError(errorMessage(result.error, t('previewFailed')));
      else if (!result.data.notes || !result.data.publicBooks) setError(t('previewFailed'));
      else setPreview(result.data);
    });
    return () => {
      active = false;
    };
  }, [user.id, errorMessage, t]);

  function choose(person: Recipient) {
    if (pending) return;
    setTo(person);
    if (preview) setError(null);
  }

  const chosen = preview?.notes.filter((n) => selected.has(n.number)) ?? [];
  const bookIds = preview?.publicBooks.filter((b) => selected.has(b.id)).map((b) => b.id) ?? [];
  const counts = {
    count: chosen.length,
    changed: chosen.filter((n) => n.changed).length,
    books: bookIds.length,
  };
  const remaining = preview && {
    count: preview.count - (done?.count ?? counts.count),
    books: preview.books - (done?.books ?? counts.books),
  };
  async function transfer(recipient: Recipient, items: Preview) {
    if (!selected.size || pending) return;
    const expected = {
      ...counts,
      selection: {
        noteNumbers: chosen.map((n) => n.number),
        bookIds,
        totalNotes: items.count,
        totalBooks: items.books,
      },
    };
    setPending(true);
    setError(null);
    const sent = await safe(
      browserApi.admin.users.transferNotes({ id: user.id, to: recipient.handle, expected }),
    );
    setPending(false);
    if (sent.error !== null) {
      if (
        sent.error instanceof Error &&
        'code' in sent.error &&
        sent.error.code === 'TRANSFER_CHANGED'
      ) {
        setPreview(null);
        setError(t(unsettled ? 'checkLog' : 'changed'));
        return;
      }
      const reason = errorMessage(sent.error, t('failed'));
      const failure = requestFailure(sent.error, t('unsettled'), () => reason);
      setError(failure.message);
      if (failure.unknown) setUnsettled(true);
      return;
    }
    setDone({ count: sent.data.count, books: sent.data.books ?? 0, to: recipient });
  }

  return (
    <>
      <div className="grid content-start gap-3 overflow-y-auto overscroll-contain p-0.5">
        {done !== null ? (
          <>
            <p ref={result} tabIndex={-1} role="status" className="m-0 wrap-anywhere">
              {done.books > 0
                ? t('doneBooks', { count: done.count, books: done.books, ...done.to })
                : done.count === 0 && unsettled
                  ? t('nothingLeft')
                  : t('done', { count: done.count, ...done.to })}
            </p>
            {remaining && <p className="m-0 font-semibold">{t('remaining', remaining)}</p>}
            {remaining && (remaining.count > 0 || remaining.books > 0) && (
              <Button onClick={restart}>{t('next')}</Button>
            )}
          </>
        ) : (
          <>
            <DialogDescription>{t('description')}</DialogDescription>
            {preview && remaining && (
              <>
                <TransferList
                  preview={preview}
                  selected={selected}
                  onChange={setSelected}
                  pending={pending}
                />
                <div aria-live="polite">
                  <p className="m-0 font-semibold">{t('preview', counts)}</p>
                  <p className="m-0">{t('remaining', remaining)}</p>
                </div>
              </>
            )}
            <PersonSearch
              label={t('recipient')}
              placeholder={t('placeholder')}
              confirmText={(name) => t('agentChoose', { name })}
              isChosen={(handle) => handle === to?.handle}
              onSelect={choose}
            />
            {to?.handle !== me.handle && (
              <div>
                <Button size="small" onClick={() => choose(me)}>
                  <UserIcon />
                  {t('chooseMe')}
                </Button>
              </div>
            )}
            <p role="status" className="m-0 wrap-anywhere">
              {to === null ? t('notChosen') : t('chosen', { ...to })}
            </p>
            {error !== null && <Failure className="m-0">{error}</Failure>}
          </>
        )}
      </div>
      <div className={actions}>
        <DialogClose>
          <XIcon />
          {t(done === null ? 'cancel' : 'close')}
        </DialogClose>
        {done === null && (
          <Button
            tone="primary"
            disabled={to === null || !preview || !selected.size || pending}
            onClick={() => to && preview && transfer(to, preview)}
            data-agent-confirm={t('confirm', {
              from: `${user.displayName} (@${user.handle})`,
              to: to ? `${to.displayName} (@${to.handle})` : '',
            })}
          >
            <ArrowRightIcon />
            {to && preview
              ? t('transferTo', { handle: to.handle, count: counts.count, books: counts.books })
              : t('transfer')}
          </Button>
        )}
      </div>
    </>
  );
}
