'use client';

import { useEffect, useState } from 'react';
import type { CommentThread } from '../../../lib/api';
import { commentAnchor } from '../../../lib/note-sections';
import { readNotifications } from '../../../lib/notification-reads';
import { createSeenComments } from '../../../lib/seen-comments';
import { afterVisibleFor } from '../../../lib/visible-time';

/** 見えてから、見たことにするまでの時間。スクロールで通り過ぎたものを数えない長さ */
export const SEEN_MS = 1000;

/**
 * 画面に出たほかの人のコメントの通知を、まとめて既読にする（何も描かない）。
 * 長いコメントは全部が一度には入らないので、名前と日時の行が見えたかで決める
 */
export function SeenComments({ threads, userId }: { threads: CommentThread[]; userId: string }) {
  const [seen] = useState(() =>
    createSeenComments(
      async (commentIds) => !('failed' in (await readNotifications({ commentIds }))),
      (onReached) => afterVisibleFor(document, SEEN_MS, onReached),
    ),
  );
  useEffect(() => {
    const ids = new Map<Element, string>();
    for (const thread of threads) {
      for (const comment of thread.deleted ? thread.replies : [thread, ...thread.replies]) {
        const time = document.getElementById(commentAnchor(comment.id))?.querySelector('time');
        if (time && comment.author.id !== userId) ids.set(time, comment.id);
      }
    }
    if (ids.size === 0) return;
    const observer = new IntersectionObserver((entries) => {
      const shown: string[] = [];
      for (const { target, isIntersecting } of entries) {
        const id = ids.get(target);
        if (id === undefined) continue;
        if (isIntersecting) shown.push(id);
        else seen.hide(id);
      }
      seen.show(shown);
    });
    for (const time of ids.keys()) observer.observe(time);
    return () => {
      observer.disconnect();
      for (const id of ids.values()) seen.hide(id);
    };
  }, [threads, userId, seen]);
  return null;
}
