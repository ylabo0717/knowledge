'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ClockAlertIcon } from '../../../components/ui/icons';
import { Toggle } from '../../../components/ui/toggle';
import { Tooltip } from '../../../components/ui/tooltip';
import { browserApi } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { rememberWrite } from '../../../lib/own-writes';
import { useServerValue } from '../../../lib/server-value';
import { Failure } from '../../failure-message';

/**
 * 持ち主が、このノートに「この情報は古い」の印を付ける・外すボタン。読む画面と一覧の印は、書く画面を離れたときに合わせる（rememberWrite）
 */
export function OutdatedButton({ id, initial }: { id: string; initial: boolean }) {
  const t = useTranslations('OutdatedButton');
  const errorMessage = useApiErrorMessage();
  const [outdated, setOutdated] = useServerValue(initial);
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
      });
      // 印の状態は、押したときではなく API の応答から出す
      setOutdated(saved.status === 'outdated');
      rememberWrite(false);
    } catch (e) {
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
