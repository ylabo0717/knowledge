'use client';

import { isDefinedError, safe } from '@orpc/client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '../../components/ui/alert-dialog';
import { Button } from '../../components/ui/button';
import { Checkbox } from '../../components/ui/checkbox';
import { TrashIcon, UndoIcon } from '../../components/ui/icons';
import { browserApi, type TrashedNote } from '../../lib/api';
import { useApiErrorMessage } from '../../lib/api-error-message';
import { draftHeading } from '../../lib/draft-display';
import { publicationAudience } from '../../lib/restricted-audience';
import { rememberLeftTrash } from '../../lib/trashed-notes';
import { useNoteWords } from '../../lib/use-note-words';
import { EmptyState } from '../empty-state';
import { Failure } from '../failure-message';
import { actions, badge, card, noteList, noteMeta, notice, textLink } from '../styles';

/** 行の操作。済むと、その行は一覧から外れる。行のボタンの data-operation に付け、次の行の同じボタンを探すのに使う */
type Operation = 'restore' | 'purge';

// 同じノートが再びゴミ箱に入ったら、開いていた確認画面も済んだ操作も引き継がない。
const entryKey = (note: TrashedNote) => `${note.id}:${note.trashGeneration}`;

/** 一覧で見える題と書き出し */
const looksOf = (note: TrashedNote, words: ReturnType<typeof useNoteWords>) =>
  JSON.stringify([draftHeading(note, words).text, note.opening]);

// 非公開でも確定済みの版は管理者が読める。確認を省くのは自分だけの下書きに限る。
const needsRestoreConfirmation = (note: TrashedNote) =>
  note.publishedRevision !== null || note.coEditors.some((person) => !person.disabled);

/**
 * ゴミ箱のノートの一覧。「戻す」か「完全に削除」が済んだノートは一覧から外し、済んだことを一覧の上に出す（戻したノートは読む画面へのリンクを付ける）。
 * 押したボタンは行ごと消えるので、フォーカスを次のノートの同じボタンへ（最後の行なら前の行へ、なくなれば済んだことの知らせへ）移す。
 * 同じボタンにするのは、続けて Enter を押したときに、消すつもりの下書きを誤って戻さないため。
 * 済んだら画面を読み直し、「戻る」で前の一覧に来たときに、戻したノートを出す。済んだことの知らせとフォーカスは、読み直しても残る
 */
export function TrashList({ notes }: { notes: TrashedNote[] }) {
  const t = useTranslations('TrashList');
  const router = useRouter();
  const words = useNoteWords();
  const [done, setDone] = useState<{ note: TrashedNote; operation: Operation }[]>([]);
  const remaining = notes.filter((note) => !done.some((d) => entryKey(d.note) === entryKey(note)));
  /** 題と書き出しの組ごとの数。2 つ以上あるノートは、見分けられるよう ID も出す */
  const alike = new Map<string, number>();
  for (const note of notes) {
    const looks = looksOf(note, words);
    alike.set(looks, (alike.get(looks) ?? 0) + 1);
  }
  const notices = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);

  /** 最後に「戻す」を押した行 */
  const restoring = useRef<string>(null);

  function onDone(note: TrashedNote, operation: Operation) {
    const rows = [...(list.current?.querySelectorAll('li') ?? [])];
    const at = rows.findIndex(({ dataset }) => dataset.note === note.id);
    // 送っている間の、押せないボタンは飛ばす
    const next = [...rows.slice(at + 1), ...rows.slice(0, at).reverse()]
      .map((el) =>
        el.querySelector<HTMLElement>(`[data-operation="${operation}"]:not([data-disabled])`),
      )
      .find((el) => el !== null);
    // 確認中は送信が終わるまでダイアログにフォーカスが残る。直接戻すときだけ、待つ間に移った先を優先する。
    const focusMovedDuringRestore =
      operation === 'restore' &&
      (restoring.current !== entryKey(note) ||
        (!needsRestoreConfirmation(note) &&
          (document.activeElement?.matches('button:not([data-disabled]), a, input') ?? false)));
    flushSync(() => setDone((before) => [{ note, operation }, ...before]));
    router.refresh();
    if (focusMovedDuringRestore) return;
    (next ?? notices.current?.querySelector<HTMLElement>('a, [tabindex]'))?.focus();
  }

  return (
    <>
      <div ref={notices} role="status">
        {done.map(({ note, operation }) => {
          const title = draftHeading(note, words).text;
          return operation === 'restore' ? (
            <p key={entryKey(note)} className={notice}>
              {t.rich('restored', {
                title,
                a: (text) => (
                  <Link href={`/notes/${encodeURIComponent(note.id)}`} className={textLink}>
                    {text}
                  </Link>
                ),
              })}
            </p>
          ) : (
            <p key={entryKey(note)} tabIndex={-1} className={notice}>
              {t('deleted', { title })}
            </p>
          );
        })}
      </div>
      {remaining.length === 0 ? (
        <EmptyState icon={<TrashIcon />}>{t('empty')}</EmptyState>
      ) : (
        <ul ref={list} className={noteList}>
          {remaining.map((note) => (
            <TrashItem
              key={entryKey(note)}
              note={note}
              showId={(alike.get(looksOf(note, words)) ?? 0) > 1}
              onRestore={() => {
                restoring.current = entryKey(note);
              }}
              onDone={(operation) => onDone(note, operation)}
            />
          ))}
        </ul>
      )}
    </>
  );
}

function TrashItem({
  note,
  showId,
  onRestore,
  onDone,
}: {
  note: TrashedNote;
  /** 題と書き出しが同じノートがほかにもあるとき */
  showId: boolean;
  /** 「戻す」を押したとき */
  onRestore: () => void;
  /** 操作が済んだとき */
  onDone: (operation: Operation) => void;
}) {
  const errorMessage = useApiErrorMessage();
  const t = useTranslations('TrashList');
  const words = useNoteWords();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { text: title, untitled } = draftHeading(note, words);

  const { audience, people } = publicationAudience(note);
  const editors = note.coEditors.filter((person) => !person.disabled);
  const confirm = needsRestoreConfirmation(note);
  const [daily, setDaily] = useState(false);
  const label = {
    'aria-label': t('restoreNote', { title }),
    'aria-describedby': `identity-${note.id}`,
    'data-operation': 'restore',
    disabled: pending,
  };
  // ブラウザーの確認文は 200 文字で切られるので、長い題より先に操作の影響を伝える。
  const agentConfirmation = t('agent', { title });
  const action = (
    <>
      <UndoIcon />
      {t('restore')}
    </>
  );

  async function restore() {
    onRestore();
    setPending(true);
    setError(null);
    const result = await safe(
      browserApi.notes.restore({
        params: { id: note.id },
        body: {
          trashGeneration: note.trashGeneration,
          ...(daily && { dailyDate: note.dailyDate }),
        },
      }),
    );
    if (result.error === null) {
      rememberLeftTrash(note.id);
      onDone('restore');
      return;
    }
    setPending(false);
    if (isDefinedError(result.error) && result.error.code === 'CONFLICT') {
      setError(t('movedAgain'));
      return;
    }
    // 自分のゴミ箱にあったノートが見つからないのは、完全に削除されたとき
    const purged = isDefinedError(result.error) && result.error.code === 'NOT_FOUND';
    if (purged) rememberLeftTrash(note.id);
    setError(purged ? t('purged') : errorMessage(result.error, t('failed')));
  }

  // 確かめるダイアログで「完全に削除」を押したときに呼ぶ。終わるまでダイアログが開いたままで、ほかの操作はできない
  async function purge() {
    setError(null);
    const result = await safe(
      browserApi.notes.purge({
        params: { id: note.id },
        headers: { 'if-match': String(note.trashGeneration) },
      }),
    );
    if (result.error === null) {
      rememberLeftTrash(note.id);
      onDone('purge');
      return;
    }
    if (isDefinedError(result.error) && result.error.code === 'CONFLICT') {
      setError(t('movedAgain'));
      return;
    }
    // 見つからないのは、ほかの画面で戻したか、もう完全に消えたとき。どちらかは分からないので、消したことにはしない
    const gone = isDefinedError(result.error) && result.error.code === 'NOT_FOUND';
    if (gone) rememberLeftTrash(note.id);
    setError(gone ? t('gone') : errorMessage(result.error, t('deleteFailed')));
  }

  return (
    // 狭い画面では、操作を題と日時の下に置く
    <li
      data-note={note.id}
      className={`flex flex-col gap-x-4 gap-y-2 sm:flex-row sm:items-center sm:justify-between ${card}`}
    >
      <div>
        <span className={`wrap-anywhere font-semibold ${untitled ? 'text-muted' : ''}`}>
          {title}
        </span>
        <div id={`identity-${note.id}`}>
          {note.opening && <p className="m-0 wrap-anywhere">{note.opening}</p>}
          {showId && <span className={`${noteMeta} wrap-anywhere`}>#{note.id}</span>}
        </div>
        <div className={noteMeta}>
          {untitled && title !== words.t('untitled') && (
            <span className={badge}>{words.t('untitled')}</span>
          )}
          <span>
            {t.rich('moved', {
              deletedAt: words.formatDateTime(note.deletedAt),
              time: (text) => <time dateTime={note.deletedAt}>{text}</time>,
            })}
          </span>
          <span>
            {t.rich('purge', {
              purgeAfter: words.formatDateTime(note.purgeAfter),
              time: (text) => <time dateTime={note.purgeAfter}>{text}</time>,
            })}
          </span>
        </div>
        {note.dailyDate && (
          <Checkbox checked={daily} disabled={pending} onCheckedChange={setDaily}>
            {t('daily', { date: note.dailyDate })}
          </Checkbox>
        )}
        {error && <Failure className="mt-1 mb-0">{error}</Failure>}
      </div>
      {/* 元に戻せない「完全に削除」は、枠のない弱い見た目にして「戻す」のあとに置く。狭い画面では左右の端に離す */}
      <div className="flex flex-wrap justify-between gap-2 sm:shrink-0">
        {confirm ? (
          <AlertDialog>
            <AlertDialogTrigger {...label}>{action}</AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogTitle>
                <span className="wrap-anywhere">{t('restoreTitle', { title })}</span>
              </AlertDialogTitle>
              <p className="m-0 wrap-anywhere empty:hidden">
                {note.opening}
                {showId && ` #${note.id}`}
              </p>
              <AlertDialogDescription>
                <span className="wrap-anywhere">
                  {note.publishedRevision === null
                    ? t('draft')
                    : t('audience', {
                        audience,
                        revision: note.publishedRevision,
                        names: people
                          .map(({ person }) => `@${person.handle}`)
                          .join(words.t('nameSeparator')),
                      })}
                  {editors.length > 0 &&
                    t('editors', {
                      names: editors
                        .map((person) => `@${person.handle}`)
                        .join(words.t('nameSeparator')),
                    })}
                </span>
              </AlertDialogDescription>
              <div className={actions}>
                <AlertDialogClose>{t('cancel')}</AlertDialogClose>
                <AlertDialogClose
                  value="confirm"
                  action={restore}
                  data-agent-confirm={agentConfirmation}
                >
                  {action}
                </AlertDialogClose>
              </div>
            </AlertDialogContent>
          </AlertDialog>
        ) : (
          <Button {...label} onClick={() => void restore()} data-agent-confirm={agentConfirmation}>
            {action}
          </Button>
        )}
        <PurgeButton title={title} note={note} showId={showId} disabled={pending} purge={purge} />
      </div>
    </li>
  );
}

/** 行の「完全に削除」。元に戻せないので、ダイアログで確かめてから消し、AI エージェントには確かめるダイアログごと出さない */
function PurgeButton({
  note,
  showId,
  title,
  disabled,
  purge,
}: {
  note: TrashedNote;
  showId: boolean;
  title: string;
  disabled: boolean;
  purge: () => Promise<void>;
}) {
  const t = useTranslations('TrashList');
  return (
    <AlertDialog>
      <AlertDialogTrigger
        tone="ghost"
        disabled={disabled}
        aria-label={t('deleteNote', { title })}
        aria-describedby={`identity-${note.id}`}
        data-operation="purge"
        data-agent-hidden=""
      >
        <TrashIcon />
        {t('delete')}
      </AlertDialogTrigger>
      <AlertDialogContent data-agent-hidden="">
        <AlertDialogTitle>
          <span className="wrap-anywhere">{t('confirmTitle', { title })}</span>
        </AlertDialogTitle>
        <p className="m-0 wrap-anywhere empty:hidden">
          {note.opening}
          {showId && ` #${note.id}`}
        </p>
        <AlertDialogDescription>{t('confirmGuide')}</AlertDialogDescription>
        <div className={actions}>
          <AlertDialogClose>{t('cancel')}</AlertDialogClose>
          <AlertDialogClose value="confirm" tone="danger" action={purge}>
            <TrashIcon />
            {t('delete')}
          </AlertDialogClose>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
