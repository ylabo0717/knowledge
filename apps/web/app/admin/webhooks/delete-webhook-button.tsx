'use client';

import { safe } from '@orpc/client';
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
import { browserApi, type Webhook } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { useFocusWhenGone } from '../../../lib/use-focus-when-gone';
import { RowFailure } from '../../failure-message';
import { actions } from '../../styles';

/**
 * 一覧の行の「削除」。消すと同じ署名の値には戻せないので、ダイアログで確かめてから消す。
 * 消すと行ごと消えるので、フォーカスを一覧の見出し（headingId）へ移す
 */
export function DeleteWebhookButton({
  webhook: { id, url },
  headingId,
}: {
  webhook: Webhook;
  headingId: string;
}) {
  const t = useTranslations('DeleteWebhook');
  const errorMessage = useApiErrorMessage();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const gone = useFocusWhenGone(headingId);

  async function remove() {
    setError(null);
    const result = await safe(browserApi.admin.webhooks.delete({ id }));
    if (result.error !== null) {
      setError(errorMessage(result.error, t('failed')));
      return;
    }
    gone();
    router.refresh();
  }

  return (
    <>
      <AlertDialog>
        <AlertDialogTrigger tone="danger" aria-label={t('label', { url })}>
          <TrashIcon />
          {t('delete')}
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogTitle>{t('title')}</AlertDialogTitle>
          <AlertDialogDescription>
            <span className="wrap-anywhere">{t('description', { url })}</span>
          </AlertDialogDescription>
          <div className={actions}>
            <AlertDialogClose>
              <XIcon />
              {t('cancel')}
            </AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              tone="danger"
              action={remove}
              data-agent-confirm={t('confirm', { url })}
            >
              <TrashIcon />
              {t('delete')}
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>
      {error && <RowFailure>{error}</RowFailure>}
    </>
  );
}
