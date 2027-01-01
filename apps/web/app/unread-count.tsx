'use client';

import type { AiGeneratedFilter } from '@knowledge/contract';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { browserApi } from '../lib/api';
import { newestRead } from '../lib/newest-read';
import { unseenBadge } from '../lib/notification-display';
import { onUnreadChanged } from '../lib/read-notes';
import { whileVisible } from '../lib/visible-time';
import { RECOUNT_MS } from './notification-bell';

/**
 * 「未読」の切り替えに添える数。initial はサーバーで数えた数で、間に合わなければ null（数えるまで出さない）。
 * 読んで戻ったとき、まとめて既読にしたとき、タブに戻ったときと、見えている間は 1 分ごとに数え直す。
 * 数えられなければ前の数を残す。未読がなければ何も出さない
 */
export function UnreadCount({
  initial,
  aiGenerated,
}: {
  initial: number | null;
  aiGenerated: AiGeneratedFilter | undefined;
}) {
  const t = useTranslations('UnreadNotes');
  const [count, setCount] = useState(initial);
  useEffect(() => {
    const recount = newestRead(
      () => browserApi.me.unreadCount({ aiGenerated }),
      (unread) => setCount(unread.count),
      () => {},
    );
    const stopWatching = whileVisible(document, RECOUNT_MS, recount);
    const stopListening = onUnreadChanged(recount);
    return () => {
      stopWatching();
      stopListening();
    };
  }, [aiGenerated]);
  const badge = unseenBadge(count ?? 0);
  if (badge === null) return null;
  return (
    <>
      <span aria-hidden="true" className="ml-1 font-normal text-meta tabular-nums">
        {badge}
      </span>
      <span className="sr-only">{t('count', { badge })}</span>
    </>
  );
}
