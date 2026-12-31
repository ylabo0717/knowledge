'use client';

import { ORPCError } from '@orpc/client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ClockAlertIcon } from '../../../components/ui/icons';
import { Toggle } from '../../../components/ui/toggle';
import { Tooltip } from '../../../components/ui/tooltip';
import { browserApi } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { Failure } from '../../failure-message';

/**
 * 持ち主が、このノートに「この情報は古い」の印を付ける・外すボタン。読む画面と一覧の印は、書く画面を離れたときに合わせる（published-actions.tsx）
 */
export function OutdatedButton({
  id,
  outdated,
  successorId,
  onConflict,
  onChange,
}: {
  id: string;
  outdated: boolean;
  successorId: string | null;
  onConflict: () => void;
  /** 確定した印の状態を知らせる */
  onChange: (outdated: boolean) => void;
}) {
  const t = useTranslations('OutdatedButton');
  const errorMessage = useApiErrorMessage();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = async () => {
    // disabled にするとフォーカスが外れるので、送っている間は押しても何もしない
    if (sending) return;
    setSending(true);
    setError(null);
    try {
      const saved = await browserApi.notes.changeStatus({
        id,
        status: outdated ? 'normal' : 'outdated',
        expectedSuccessorId: outdated ? successorId : undefined,
      });
      // 印の状態は、押したときではなく API の応答から出す
      onChange(saved.status === 'outdated');
    } catch (e) {
      if (e instanceof ORPCError && e.code === 'SUCCESSOR_CHANGED') onConflict();
      setError(errorMessage(e, t('failed')));
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <Tooltip
        tip={t('guide')}
        trigger={
          <Toggle
            tone="accent"
            size="small"
            pressed={outdated}
            onPressedChange={toggle}
            data-agent-confirm={t('agent')}
          >
            <ClockAlertIcon />
            {t('mark')}
          </Toggle>
        }
      />
      {error !== null && <Failure className="order-last m-0 basis-full">{error}</Failure>}
    </>
  );
}
