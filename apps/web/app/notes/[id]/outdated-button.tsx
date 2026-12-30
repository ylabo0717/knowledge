'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';
import { ClockAlertIcon } from '../../../components/ui/icons';
import { Toggle } from '../../../components/ui/toggle';
import { browserApi } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { useServerValue } from '../../../lib/server-value';
import { Failure } from '../../failure-message';
import { describedAction, describedActionGuide } from '../../styles';

/**
 * 持ち主が、このノートに「この情報は古い」の印を付ける・外すボタン。変えたら画面を読み直し、本文の上の知らせを合わせる
 */
export function OutdatedButton({ id, initial }: { id: string; initial: boolean }) {
  const t = useTranslations('OutdatedButton');
  const errorMessage = useApiErrorMessage();
  const router = useRouter();
  const [outdated, setOutdated] = useServerValue(initial);
  const guideId = useId();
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
      router.refresh();
    } catch (e) {
      setError(errorMessage(e, t('failed')));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className={describedAction}>
      <Toggle
        tone="accent"
        pressed={outdated}
        onPressedChange={toggle}
        aria-describedby={guideId}
        data-agent-confirm={t('agent')}
      >
        <ClockAlertIcon />
        {t('mark')}
      </Toggle>
      <p id={guideId} className={describedActionGuide}>
        {t('guide')}
      </p>
      {error !== null && <Failure className="col-span-full m-0">{error}</Failure>}
    </div>
  );
}
