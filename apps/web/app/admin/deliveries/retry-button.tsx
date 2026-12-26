'use client';

import { safe } from '@orpc/client';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '../../../components/ui/button';
import { RefreshIcon } from '../../../components/ui/icons';
import { browserApi } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { useFocusWhenGone } from '../../../lib/use-focus-when-gone';
import { RowFailure } from '../../failure-message';

/** 再実行するもの。イベントの配信か、ノートの埋め込み */
export type RetryTarget = { kind: 'event' | 'embedding'; id: string };

const retryOf = ({ kind, id }: RetryTarget) =>
  kind === 'event'
    ? safe(browserApi.admin.deliveries.retry({ id }))
    : safe(browserApi.admin.semanticIndex.retry({ id }));

/**
 * 一覧の行の「再実行」。隔離したものを次のジョブに乗せる。何度押しても同じなので、確かめずに送る。
 * 送ると行ごと消えるので、フォーカスを一覧の見出し（headingId）へ移す
 */
export function RetryButton({
  target,
  label,
  headingId,
}: {
  target: RetryTarget;
  label: string;
  headingId: string;
}) {
  const t = useTranslations('RetryDelivery');
  const errorMessage = useApiErrorMessage();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const gone = useFocusWhenGone(headingId);

  async function retry() {
    setError(null);
    setPending(true);
    const result = await retryOf(target);
    setPending(false);
    if (result.error !== null) {
      setError(errorMessage(result.error, t('failed')));
      return;
    }
    gone();
    router.refresh();
  }

  return (
    <>
      <Button
        disabled={pending}
        onClick={() => void retry()}
        aria-label={t('label', { label })}
        data-agent-confirm={t('confirm', { label })}
      >
        <RefreshIcon />
        {t('retry')}
      </Button>
      {error && <RowFailure>{error}</RowFailure>}
    </>
  );
}
