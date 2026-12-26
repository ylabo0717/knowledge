'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { waitingForSaves, watchWaitingForSaves } from '../lib/pending-saves';
import { cornerNotice } from './corner-alert';
import { noticeBox } from './styles';

/** 待たせていると知らせるまでの時間（ミリ秒）。たいていの保存はこれより早く済み、出すとちらつく */
const NOTICE_DELAY_MS = 300;

/**
 * 「書く」・「ゴミ箱に移す」・ログアウトなどが、変更の保存と添付のアップロードが済むのを待っていることを、画面の右下に出す。
 * 添付を待つと長くかかり、押しても何も起きないように見えるため
 */
export function WaitingForSaves() {
  const waiting = useSyncExternalStore(watchWaitingForSaves, waitingForSaves, () => false);
  return waiting && <Notice />;
}

function Notice() {
  const t = useTranslations('WaitingForSaves');
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), NOTICE_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    slow && (
      <p role="status" className={`${cornerNotice} ${noticeBox}`}>
        {t('saving')}
      </p>
    )
  );
}
