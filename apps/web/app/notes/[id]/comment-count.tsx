'use client';

import { useTranslations } from 'next-intl';
import { createContext, type ReactNode, use, useEffect, useState } from 'react';
import { buttonClass } from '../../../components/ui/button';
import { CommentIcon } from '../../../components/ui/icons';
import type { CommentThread } from '../../../lib/api';
import { COMMENTS_ID } from '../../../lib/note-sections';

const Count = createContext<number | null>(null);
const PublishCount = createContext<(count: number | null) => void>(() => {});

/** 本文は一覧の読み込みを待たずに出す。コメント欄から本文の横に、いま読める数だけを渡す */
export function CommentCountScope({ children }: { children: ReactNode }) {
  const [count, setCount] = useState<number | null>(null);
  return (
    <PublishCount value={setCount}>
      <Count value={count}>{children}</Count>
    </PublishCount>
  );
}

/** 返信も数える。削除の印と、書きかけを残すためだけの表示は数えない */
export function useCommentCount(threads: CommentThread[] | null) {
  const publish = use(PublishCount);
  useEffect(() => {
    publish(
      threads?.reduce((n, thread) => n + (thread.deleted ? 0 : 1) + thread.replies.length, 0) ??
        null,
    );
    return () => publish(null);
  }, [publish, threads]);
}

export function CommentJump({ onJump }: { onJump?: () => void }) {
  const count = use(Count);
  const t = useTranslations('Like');
  const item = useTranslations('NoteItem');
  return (
    <a
      href={`#${COMMENTS_ID}`}
      title={t('comments')}
      onClick={onJump}
      className="flex flex-col items-center gap-1 text-center wrap-anywhere text-fg no-underline max-sm:max-w-[64px]"
    >
      <span className={`${buttonClass('default', 'icon-large')} max-sm:size-[44px]`}>
        <CommentIcon />
      </span>
      <span className="sr-only">
        {count === null ? t('comments') : item('comments', { commentCount: count })}
      </span>
      {count !== null && (
        <span aria-hidden="true" className="text-meta text-muted tabular-nums">
          {count}
        </span>
      )}
    </a>
  );
}
