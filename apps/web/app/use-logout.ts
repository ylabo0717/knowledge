'use client';

import { safe } from '@orpc/client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { forgetClosedAnnouncement } from '../lib/announcement';
import { browserApi } from '../lib/api';
import { settlePendingSaves } from '../lib/pending-saves';
import { forgetReading } from '../lib/reading-marks';
import { leaveUnasked } from '../lib/unsaved-mark';

/**
 * ログアウト。書く画面の保存が済むのを待ってから、セッションを消してログインのページへ移る。
 * この端末に残した読み位置・フィードの確認位置・保存した検索（lib/reading-marks.ts の forgetReading）も消す。
 * 前の人の画面が残らないよう、ページごと読み込み直し、履歴も置き換える
 */
export function useLogout() {
  const t = useTranslations('AccountMenu');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setPending(true);
    setError(null);
    if (!(await settlePendingSaves())) {
      setPending(false);
      setError(t('logOutUnsaved'));
      return;
    }
    // ログインしていなくても 204 が返るので、失敗は届かなかったときだけ
    const result = await safe(browserApi.auth.logout());
    if (result.error === null) {
      // この端末に残した読み位置・保存した検索も消す（共有の端末で、次の人に前の人の読んだものと検索語を残さない）
      try {
        forgetReading(window.localStorage);
      } catch {
        // localStorage を使えなければ、もともと残っていない
      }
      forgetClosedAnnouncement();
      leaveUnasked();
      window.location.replace('/login');
      return;
    }
    setPending(false);
    setError(t('logOutFailed'));
  }

  return { run, pending, error, dismiss: () => setError(null) };
}
