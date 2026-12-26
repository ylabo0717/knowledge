'use client';

import { safe } from '@orpc/client';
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
import { KeyIcon, XIcon } from '../../../components/ui/icons';
import { browserApi, type Webhook } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { requestFailure } from '../../../lib/request-failure';
import { useNoteWords } from '../../../lib/use-note-words';
import { RowFailure } from '../../failure-message';
import { actions } from '../../styles';
import { useShowSecret } from './secret-notices';
import { useRefreshAfterSend } from './use-refresh-after-send';

/** 一覧の行の「署名の値を交換」。受け取る側も期限までに替える必要があるので、ダイアログで確かめてから交換する。新しい値は一覧の上（SecretNotices）に出す */
export function RotateSecretButton({ webhook: { id, url } }: { webhook: Webhook }) {
  const t = useTranslations('RotateWebhookSecret');
  const errorMessage = useApiErrorMessage();
  const { formatDateTime } = useNoteWords();
  const showSecret = useShowSecret();
  const refresh = useRefreshAfterSend();
  const [error, setError] = useState<string | null>(null);

  async function rotate() {
    setError(null);
    // 前に見せた値は、応答が届かなくても替わっていることがある
    showSecret(id, null);
    const result = await safe(browserApi.admin.webhooks.rotateSecret({ id }));
    if (result.error !== null) {
      const failure = requestFailure(result.error, t('unsettled'), (each) =>
        errorMessage(each, t('failed')),
      );
      setError(failure.message);
      return;
    }
    const { secret, previousUntil } = result.data;
    const message =
      previousUntil === null
        ? t('rotatedNow', { url })
        : t.rich('rotated', {
            url,
            until: formatDateTime(previousUntil),
            time: (until) => <time dateTime={previousUntil}>{until}</time>,
          });
    showSecret(id, { secret, message });
    // 値を読めずに止まっていた送り先は、交換するとすぐ送り直す
    refresh();
  }

  return (
    <>
      <AlertDialog>
        <AlertDialogTrigger aria-label={t('label', { url })}>
          <KeyIcon />
          {t('rotate')}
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
              tone="primary"
              action={rotate}
              data-agent-confirm={t('confirm', { url })}
            >
              <KeyIcon />
              {t('submit')}
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>
      {error && <RowFailure>{error}</RowFailure>}
    </>
  );
}
