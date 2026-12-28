'use client';

import { useTranslations } from 'next-intl';
import { type ReactNode, useLayoutEffect, useSyncExternalStore } from 'react';
import { Button } from '../../components/ui/button';
import { RefreshIcon } from '../../components/ui/icons';
import { refreshSignedIn } from '../../lib/refresh-signed-in';
import { hiddenDraftReason, whenSignedInKnown } from '../../lib/signed-in';
import { alert } from '../styles';

function useHiddenDraftReason(userId: string) {
  return useSyncExternalStore(
    whenSignedInKnown,
    () => hiddenDraftReason(userId),
    () => null,
  );
}

/** 編集欄と一緒に、同じ画面にある下書きへのリンクや自分のノートの一覧も隠す */
export function WriterOnly({ userId, children }: { userId: string; children: ReactNode }) {
  return useHiddenDraftReason(userId) === null ? children : null;
}

/** 原稿を隠している間は、タブの題も隠し、本人に戻る手順を案内する */
export function useWriterNotice(userId: string) {
  const t = useTranslations('Editor');
  const hidden = useHiddenDraftReason(userId);
  const hideTitle = hidden !== null;
  useLayoutEffect(() => {
    if (!hideTitle) return;
    const previous = document.title;
    const path = window.location.pathname;
    document.title = 'knowledge';
    return () => {
      if (
        document.title === 'knowledge' &&
        window.location.pathname === path &&
        !hiddenDraftReason(userId)
      ) {
        document.title = previous;
      }
    };
  }, [hideTitle, userId]);
  if (hidden) {
    return (
      <div role="alert" className={alert}>
        <p>{t(hidden)}</p>
        <Button tone="primary" onClick={() => void refreshSignedIn()}>
          <RefreshIcon />
          {t('retry')}
        </Button>
      </div>
    );
  }
  return null;
}
