import { useTranslations } from 'next-intl';
import { useState } from 'react';
import type { ShownNotifications } from '../lib/api';
import { useApiErrorMessage } from '../lib/api-error-message';
import { readNotifications } from '../lib/notification-reads';

/** 通知を「すべて既読にする」（ベルと /notifications）。できたら done を呼び、できなければ、わけを error に入れる */
export function useReadAll(done?: () => void) {
  const t = useTranslations('Notifications');
  const errorMessage = useApiErrorMessage();
  const [error, setError] = useState<string | null>(null);
  return {
    error,
    clearError: () => setError(null),
    async readAll(shown: ShownNotifications) {
      setError(null);
      const result = await readNotifications(shown, { beforeRefresh: done });
      if ('failed' in result) setError(errorMessage(result.failed, t('readAllFailed')));
    },
  };
}
