'use client';

import { isDefinedError, safe } from '@orpc/client';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '../../../components/ui/alert-dialog';
import { TrashIcon, XIcon } from '../../../components/ui/icons';
import { browserApi } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { startMove } from '../../../lib/pending-move';
import { Failure } from '../../failure-message';
import { actions } from '../../styles';

/** 本を消すボタン。本にはゴミ箱がなく戻せないので、確かめてから消し、本の一覧へ移る */
export function DeleteBookButton({ id, title }: { id: string; title: string }) {
  const t = useTranslations('DeleteBook');
  const errorMessage = useApiErrorMessage();
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    const move = startMove();
    setPending(true);
    setError(null);
    const result = await safe(browserApi.books.delete({ id }));
    // ほかの画面で先に消していても、消えたことに変わりはない
    const gone = isDefinedError(result.error) && result.error.code === 'BOOK_NOT_FOUND';
    if (result.error !== null && !gone) {
      setPending(false);
      setError(errorMessage(result.error, t('failed')));
      return;
    }
    // 消した本のページに「戻る」で戻らないよう、履歴を置き換える
    if (move.stands()) router.replace('/books');
    router.refresh();
  }

  return (
    <>
      <AlertDialog>
        <AlertDialogTrigger tone="danger" disabled={pending}>
          <TrashIcon />
          {t('delete')}
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogTitle>{t('question', { title })}</AlertDialogTitle>
          <AlertDialogDescription>{t('guide')}</AlertDialogDescription>
          <div className={actions}>
            <AlertDialogClose>
              <XIcon />
              {t('cancel')}
            </AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              tone="danger"
              action={remove}
              data-agent-confirm={t('agent', { title })}
            >
              <TrashIcon />
              {t('confirm')}
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>
      {error !== null && <Failure className="m-0 basis-full">{error}</Failure>}
    </>
  );
}
