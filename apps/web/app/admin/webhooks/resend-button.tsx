'use client';

import { isDefinedError, safe } from '@orpc/client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '../../../components/ui/button';
import { SendIcon } from '../../../components/ui/icons';
import { browserApi, type Webhook } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { useFocusWhenGone } from '../../../lib/use-focus-when-gone';
import { RowFailure } from '../../failure-message';
import { useRefreshAfterSend } from './use-refresh-after-send';

/**
 * 一覧の行の「今すぐ再送」。次に送る時刻を待たずに送る。何度押しても同じなので、確かめずに送る。
 * 届くとボタンが消えるので、フォーカスを一覧の見出し（headingId）へ移す
 */
export function ResendButton({
  webhook: { id, url },
  headingId,
}: {
  webhook: Webhook;
  headingId: string;
}) {
  const t = useTranslations('ResendWebhook');
  const errorMessage = useApiErrorMessage();
  const refresh = useRefreshAfterSend();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const focusHeadingWhenGone = useFocusWhenGone(headingId);

  async function resend() {
    setError(null);
    setPending(true);
    const result = await safe(browserApi.admin.webhooks.retry({ id }));
    setPending(false);
    // ほかの画面で先に消していても、一覧を読み直せば消える
    const gone = isDefinedError(result.error) && result.error.code === 'WEBHOOK_NOT_FOUND';
    if (result.error !== null && !gone) {
      setError(errorMessage(result.error, t('failed')));
      return;
    }
    focusHeadingWhenGone();
    refresh();
  }

  return (
    <>
      <Button
        disabled={pending}
        onClick={() => void resend()}
        aria-label={t('label', { url })}
        data-agent-confirm={t('confirm', { url })}
      >
        <SendIcon />
        {t('resend')}
      </Button>
      {error && <RowFailure>{error}</RowFailure>}
    </>
  );
}
