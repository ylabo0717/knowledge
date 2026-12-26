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
import { browserApi, type TokenWrite } from '../../../../../lib/api';
import { useApiErrorMessage } from '../../../../../lib/api-error-message';
import { countWrites } from '../../../../../lib/token-writes';
import { rememberTrashed } from '../../../../../lib/trashed-notes';
import { useNoteWords } from '../../../../../lib/use-note-words';
import { EmptyState } from '../../../../empty-state';
import { Failure } from '../../../../failure-message';
import { actions, badge, card, hint, noteList, notice, textLink } from '../../../../styles';

/**
 * 戻す対象のノートの一覧と「まとめて戻す」。ダイアログで件数を確かめてから戻し、戻したあとは同じ場所に、したことを出す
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
  notes: TokenWrite[];
  none: ReactNode;
}) {
  const t = useTranslations('RevertWrites');
  const errorMessage = useApiErrorMessage();
  const router = useRouter();
  const [done, setDone] = useState<TokenWrite[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const count = countWrites(done ?? notes);

  // 確かめるダイアログで「まとめて戻す」を押したときに呼ぶ。終わるまでダイアログが開いたままで、ほかの操作はできない
  async function revert() {
    setError(null);
    const result = await safe(browserApi.me.tokens.revert({ tokenId, since }));
    if (result.error !== null) {
      setError(errorMessage(result.error, t('failed')));
      return;
    }
    setDone(result.data.notes);
    // 「戻る」で開く前の一覧やノートを、戻す前のまま出さない
    for (const { id, action } of result.data.notes) if (action === 'trash') rememberTrashed(id);
    router.refresh();
  }

  if (!done && notes.length === 0) return <EmptyState>{none}</EmptyState>;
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
      {!done && count.restore + count.trash > 0 && (
        <div className="mb-4">
          <AlertDialog>
            <AlertDialogTrigger tone="danger">
              <UndoIcon />
              {t('revert')}
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogTitle>{t('confirmTitle')}</AlertDialogTitle>
              <AlertDialogDescription>{t('confirm', count)}</AlertDialogDescription>
              <p className="m-0">{t('undo')}</p>
              <div className={actions}>
                <AlertDialogClose>
                  <XIcon />
                  {t('cancel')}
                </AlertDialogClose>
                <AlertDialogClose value="confirm" tone="danger" action={revert}>
                  <UndoIcon />
                  {t('revert')}
                </AlertDialogClose>
              </div>
            </AlertDialogContent>
          </AlertDialog>
          {error && <Failure className="mt-2 mb-0">{error}</Failure>}
        </div>
      )}
      <ul className={noteList}>
        {(done ?? notes).map((note) => (
          <WrittenNote key={note.id} note={note} done={done !== null} />
        ))}
      </ul>
    </>
  );
}

function WrittenNote({ note, done }: { note: TokenWrite; done: boolean }) {
  const t = useTranslations('RevertWrites');
  const { displayTitle } = useNoteWords();
  const { id, action, published } = note;
  const title = <span className="wrap-anywhere font-semibold">{displayTitle(note.title)}</span>;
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
      {action === 'keep' && <p className={`mt-1 mb-0 ${hint}`}>{t('kept')}</p>}
      {(action === 'restore' || action === 'republish') && published && (
        <p className={`mt-1 mb-0 ${hint}`}>{t(toPublish ? 'publishAgain' : 'stillPublished')}</p>
      )}
    </li>
  );
}
