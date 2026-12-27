'use client';

import { safe } from '@orpc/client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '../../../../../components/ui/alert-dialog';
import { UndoIcon, XIcon } from '../../../../../components/ui/icons';
import { browserApi, type TokenWrite, type TokenWritePreview } from '../../../../../lib/api';
import { useApiErrorMessage } from '../../../../../lib/api-error-message';
import { countWrites } from '../../../../../lib/token-writes';
import { rememberTrashed } from '../../../../../lib/trashed-notes';
import { useNoteWords } from '../../../../../lib/use-note-words';
import { EmptyState } from '../../../../empty-state';
import { Failure } from '../../../../failure-message';
import { actions, badge, card, hint, noteList, notice, textLink } from '../../../../styles';

type WriteResult = TokenWrite & Partial<Pick<TokenWritePreview, 'provisionalTitle' | 'opening'>>;

function resultsWithGuidance(done: WriteResult[], previews: Map<string, TokenWritePreview>) {
  const results = new Map(done.map((note) => [note.id, note]));
  for (const preview of previews.values()) {
    const result = results.get(preview.id);
    if (result?.action === 'keep' || result?.action === 'republish') {
      results.set(preview.id, { ...preview, action: result.action });
    } else if (!result && (preview.action === 'keep' || preview.action === 'republish')) {
      results.set(preview.id, preview);
    }
  }
  return [...results.values()];
}

/**
 * 残すノートのチェックを外し、ダイアログで選んだノートと件数を確かめてから戻す。戻したあとは同じ場所に結果を出す
 * （選んだあとにほかの書き込みがあったノートは変えないので、先に見せたものと違うことがある）。
 * 戻す書き込みがなければ none を出す。読み直して書き込みがなくなっても、したことは残す
 */
export function RevertWrites({
  tokenId,
  since,
  notes,
  none,
}: {
  tokenId: string;
  since: string | null;
  notes: TokenWritePreview[];
  none: ReactNode;
}) {
  const t = useTranslations('RevertWrites');
  const errorMessage = useApiErrorMessage();
  const router = useRouter();
  const [done, setDone] = useState<WriteResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { displayTitle } = useNoteWords();
  const [excluded, setExcluded] = useState(() => new Set<string>());
  const candidates = notes.filter(({ action }) => action === 'trash' || action === 'restore');
  const selected = candidates.filter(({ id }) => !excluded.has(id));
  const unchanged = notes.filter(({ action }) => action === 'keep' || action === 'republish');
  const previews = new Map(notes.map((note) => [note.id, note]));
  const resultNotes = done && resultsWithGuidance(done, previews);
  const count = countWrites(resultNotes ?? [...selected, ...unchanged]);
  const revertLabel = selected.length === candidates.length ? t('revert') : t('selected');
  function toggle(id: string) {
    setExcluded((before) => {
      const next = new Set(before);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  async function revert() {
    setError(null);
    const result = await safe(
      browserApi.me.tokens.revert({
        tokenId,
        since,
        selected: selected.map(({ id, revision }) => ({ id, revision })),
      }),
    );
    if (result.error !== null) {
      setError(errorMessage(result.error, t('failed')));
      return;
    }
    if (result.data.notes.length === 0) {
      setError(t('changed'));
      router.refresh();
      return;
    }
    setDone(
      result.data.notes.map((note) => {
        const preview = previews.get(note.id);
        return note.action === 'trash' && preview
          ? { ...note, provisionalTitle: preview.provisionalTitle, opening: preview.opening }
          : note;
      }),
    );
    // 「戻る」で開く前の一覧やノートを、戻す前のまま出さない
    for (const { id, action } of result.data.notes) if (action === 'trash') rememberTrashed(id);
    router.refresh();
  }

  return (
    <>
      <div role="status">
        {done && (
          <div className={notice}>
            <p className="m-0">{t('done', count)}</p>
            {count.trash > 0 && (
              <p className="m-0">
                {t.rich('trashed', {
                  a: (text) => (
                    <Link href="/trash" className={textLink}>
                      {text}
                    </Link>
                  ),
                })}
              </p>
            )}
          </div>
        )}
      </div>
      {!done && candidates.length > 0 && (
        <div className="mb-4">
          <AlertDialog>
            <AlertDialogTrigger disabled={selected.length === 0} tone="danger">
              <UndoIcon />
              {revertLabel}
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogTitle>{t('confirmTitle')}</AlertDialogTitle>
              <AlertDialogDescription>{t('confirm', count)}</AlertDialogDescription>
              <ul className="m-0 ps-5 wrap-anywhere">
                {selected.map((note) => (
                  <li key={note.id}>
                    {displayTitle(note.provisionalTitle ?? note.title)} · {note.opening} #{note.id}{' '}
                    · {t(`will.${note.action}`)}
                  </li>
                ))}
              </ul>
              <p className="m-0">{t('undo')}</p>
              <div className={actions}>
                <AlertDialogClose>
                  <XIcon />
                  {t('cancel')}
                </AlertDialogClose>
                <AlertDialogClose value="confirm" tone="danger" action={revert}>
                  <UndoIcon />
                  {revertLabel}
                </AlertDialogClose>
              </div>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      )}
      {error && <Failure className="mt-2 mb-0">{error}</Failure>}
      {!done && notes.length === 0 ? (
        <EmptyState>{none}</EmptyState>
      ) : (
        <ul className={noteList}>
          {resultNotes
            ? resultNotes.map((note) => <WrittenNote key={note.id} note={note} done />)
            : notes.map((note) => (
                <WrittenNote key={note.id} note={note} done={false} updatedAt={note.updatedAt}>
                  {(note.action === 'trash' || note.action === 'restore') && (
                    <label className="flex items-center gap-2 wrap-anywhere">
                      <input
                        type="checkbox"
                        checked={!excluded.has(note.id)}
                        onChange={() => toggle(note.id)}
                        aria-label={t('include', {
                          title: displayTitle(note.provisionalTitle ?? note.title),
                          opening: note.opening ?? '',
                          id: note.id,
                        })}
                      />
                      {t('target')}
                    </label>
                  )}
                </WrittenNote>
              ))}
        </ul>
      )}
    </>
  );
}

function WrittenNote({
  note,
  done,
  children,
  updatedAt,
}: {
  note: WriteResult;
  done: boolean;
  children?: ReactNode;
  updatedAt?: string;
}) {
  const t = useTranslations('RevertWrites');
  const { displayTitle, formatDateTime } = useNoteWords();
  const { id, action, published } = note;
  const title = (
    <span className="wrap-anywhere font-semibold">
      {displayTitle(note.provisionalTitle ?? note.title)}
    </span>
  );
  const path = `/notes/${encodeURIComponent(id)}`;
  const toPublish = action === 'republish' || (done && action === 'restore');
  return (
    <li className={card}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {/* ゴミ箱に移したノートは、戻すまで本人にも開けない */}
        {done && action === 'trash' ? (
          title
        ) : (
          <Link href={toPublish ? `${path}/edit` : `${path}/revisions`}>{title}</Link>
        )}
        <span className={badge}>{t(`${done ? 'did' : 'will'}.${action}`)}</span>
      </div>
      {children}
      {note.opening && <p className="m-0 wrap-anywhere">{note.opening}</p>}
      <p className={`m-0 wrap-anywhere ${hint}`}>
        #{id}
        {updatedAt && (
          <>
            {' '}
            · <time dateTime={updatedAt}>{formatDateTime(updatedAt)}</time>
          </>
        )}
      </p>
      {action === 'keep' && <p className={`mt-1 mb-0 ${hint}`}>{t('kept')}</p>}
      {(action === 'restore' || action === 'republish') && published && (
        <p className={`mt-1 mb-0 ${hint}`}>{t(toPublish ? 'publishAgain' : 'stillPublished')}</p>
      )}
    </li>
  );
}
