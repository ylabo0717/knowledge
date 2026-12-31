'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Button } from '../../components/ui/button';
import { TrashIcon } from '../../components/ui/icons';
import { Switch } from '../../components/ui/switch';
import { clearFeedCheck } from '../../lib/feed-check';
import { clearReads, isReadingOff, setReadingOff } from '../../lib/reading-marks';
import { readingStorage } from '../../lib/reading-storage';
import { actions, hint } from '../styles';
import { SettingRow } from './setting-row';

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
    <SettingRow id="reading-records" label={t('title')} help={t('guide')}>
      <div className="flex min-h-6.5 items-center justify-between gap-4">
        <span id="reading-records-on">{t('on')}</span>
        {/* 記録しているかは端末にしかないので、分かるまでは出さない */}
        {off !== null && (
          <Switch
            checked={!off}
            onCheckedChange={(on) => changeOff(!on)}
            aria-labelledby="reading-records-on"
          />
        )}
      </div>
      <div className={`${actions} mt-3`}>
        <Button size="small" onClick={forgetReads} disabled={off !== false}>
          <TrashIcon />
          {t('clearReads')}
        </Button>
        <Button size="small" onClick={forgetFeedCheck} disabled={off !== false}>
          <TrashIcon />
          {t('clearFeed')}
        </Button>
      </div>
      <p role="status" className={`${hint} mt-1.5 mb-0 empty:hidden`}>
        {message}
      </p>
    </SettingRow>
  );
}
