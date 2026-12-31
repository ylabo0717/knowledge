'use client';

import { safe } from '@orpc/client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from '../../components/ui/button';
import { type BookmarkItem, browserApi } from '../../lib/api';
import { bookmarkStates } from '../../lib/bookmark-states';
import { bookNotePath } from '../../lib/books';
import { revisionPagePath } from '../../lib/revision-display';
import { newBadge, textLink } from '../styles';

export function BookmarkReview({
  id,
  bookmarkedAt,
  resumeBook,
  savedRevision,
  reviewedRevision,
  currentRevision,
  compareFrom,
}: Omit<BookmarkItem, 'note' | 'excerpt'> & { id: string }) {
  const t = useTranslations('Bookmark');
  const router = useRouter();
  const [message, setMessage] = useState('');
  const base = reviewedRevision ?? savedRevision;
  const changed = base !== null && currentRevision > base;
  const needsReview = changed || base === null;
  const toggle = useSyncExternalStore(
    bookmarkStates.subscribe,
    () => bookmarkStates.get(id),
    () => undefined,
  );
  // 付け直すと以前の見直し記録はなくなり、保存順では先頭に移る。古い保存日時で確認を送らないよう一覧を再取得する。
  const removed = useRef(false);
  useEffect(() => {
    if (removed.current && toggle?.on) router.refresh();
    removed.current = toggle?.on === false;
  }, [router, toggle]);
  if (toggle?.on === false) return null;

  async function review() {
    const result = await safe(
      browserApi.notes.reviewBookmark({ id, bookmarkedAt, revision: currentRevision }),
    );
    setMessage(result.error ? t('reviewFailed') : result.data.reviewed ? '' : t('changedAgain'));
    router.refresh();
  }

  return (
    <div className="mt-2 flex flex-wrap empty:hidden items-center gap-x-3 gap-y-1 text-meta">
      {resumeBook && (
        <Link className={`${textLink} wrap-anywhere`} href={bookNotePath(resumeBook.id, id)}>
          {t('resume', { title: resumeBook.title })}
        </Link>
      )}
      {/* 前に読んだバージョンは、いまのものと比べるときにだけ要る */}
      {needsReview && (
        <span className="text-muted">
          {reviewedRevision !== null
            ? t('reviewed', { revision: reviewedRevision })
            : savedRevision === null
              ? t('unknown')
              : t('savedVersion', { revision: savedRevision })}
        </span>
      )}
      {changed && <span className={newBadge}>{t('changed', { revision: currentRevision })}</span>}
      {compareFrom !== null && (
        <Link
          href={revisionPagePath(id, currentRevision, 'diff', String(compareFrom))}
          className={textLink}
        >
          {t('diff', { from: compareFrom, to: currentRevision })}
        </Link>
      )}
      {needsReview && (
        <Button size="small" disabled={toggle?.sending} onClick={review}>
          {t('review', { revision: currentRevision })}
        </Button>
      )}
      {message && (
        <span role="alert" className="basis-full text-danger">
          {message}
        </span>
      )}
    </div>
  );
}
