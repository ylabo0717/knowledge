'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Button } from '../../components/ui/button';
import { TrashIcon } from '../../components/ui/icons';
import { clearFeedCheck } from '../../lib/feed-check';
import { clearReads, isReadingOff, setReadingOff } from '../../lib/reading-marks';
import { readingStorage } from '../../lib/reading-storage';
import { actions, hint } from '../styles';

/**
 * 設定の、この端末の記録（lib/reading-marks.ts の読み位置。フィードの確認位置の
 * lib/feed-check.ts も同じ設定で残さず、ここで消せる。保存した検索の lib/saved-searches.ts も同じ設定で残さない）
 */
export function DeviceReading({ userId }: { userId: string }) {
  const t = useTranslations('DeviceReading');
  const [off, setOff] = useState<boolean | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    const storage = readingStorage();
    setOff(storage === null || isReadingOff(storage));
  }, []);
  const changeOff = (next: boolean) => {
    const storage = readingStorage();
    if (storage === null) return;
    setReadingOff(storage, next);
    setOff(isReadingOff(storage));
    setMessage(next ? t('turnedOff') : t('turnedOn'));
  };
  const forgetReads = () => {
    const storage = readingStorage();
    if (storage === null) return;
    clearReads(storage, userId);
    setMessage(t('readsCleared'));
  };
  const forgetFeedCheck = () => {
    const storage = readingStorage();
    if (storage === null) return;
    clearFeedCheck(storage);
    setMessage(t('feedCleared'));
  };

  return (
    <section aria-labelledby="reading-records" className="grid gap-3">
      <h3 id="reading-records" className="mb-0">
        {t('title')}
      </h3>
      {/* 何を残すかの詳しい説明は、開いたときだけ出す */}
      <details className={hint}>
        <summary className="cursor-pointer">{t('about')}</summary>
        <p className="mt-2 mb-0">{t('aboutText')}</p>
      </details>
      {off !== null && (
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={off}
            onChange={(event) => changeOff(event.currentTarget.checked)}
          />
          {t('off')}
        </label>
      )}
      <div className={actions}>
        <Button size="small" onClick={forgetReads} disabled={off !== false}>
          <TrashIcon />
          {t('clearReads')}
        </Button>
        <Button size="small" onClick={forgetFeedCheck} disabled={off !== false}>
          <TrashIcon />
          {t('clearFeed')}
        </Button>
      </div>
      <p role="status" className={`m-0 ${hint}`}>
        {message}
      </p>
    </section>
  );
}
