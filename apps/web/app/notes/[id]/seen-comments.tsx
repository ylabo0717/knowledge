'use client';

import { useEffect, useState } from 'react';
import type { CommentThread, NoteComment } from '../../../lib/api';
import { writtenComments } from '../../../lib/comment-pages';
import { commentAnchor } from '../../../lib/note-sections';
import { readNotifications } from '../../../lib/notification-reads';
import { createSeenComments } from '../../../lib/seen-comments';
import { afterVisibleFor } from '../../../lib/visible-time';

/** 見えてから、見たことにするまでの時間。スクロールで通り過ぎたものを数えない長さ */
export const SEEN_MS = 1000;

/** 書いてから、通知ができるまでの時間の目安。通知はあとからジョブ処理が作るので、先に既読にすると、そのあとにできた通知が未読で残る */
export const DELIVERED_MS = 5000;

/** 端末の時計が、サーバーの時計より進んでいてもよい長さ。これより新しいコメントは、書かれたばかりかもしれないとみなす */
export const CLOCK_AHEAD_MS = 5 * 60_000;

/** 書かれたばかりかもしれないコメントがあれば、通知ができるまで待つ。書かれた時刻はサーバーの時計なので、端末の時計との差では待つ長さを決めない */
async function delivered(comments: NoteComment[]): Promise<void> {
  const writtenAt = Math.max(...comments.map((c) => Date.parse(c.editedAt ?? c.createdAt)));
  if (Date.now() - writtenAt < CLOCK_AHEAD_MS) {
    await new Promise((resolve) => setTimeout(resolve, DELIVERED_MS));
  }
}

/**
 * 画面に出たほかの人のコメントの通知を、まとめて既読にする（何も描かない）。
 * 長いコメントは全部が一度には入らないので、名前と日時の行が見えたかで決める
 */
export function SeenComments({ threads, userId }: { threads: CommentThread[]; userId: string }) {
  const [{ shown, seen }] = useState(() => {
    /** 見張ったコメント。直したコメントには新しい通知が付くことがあるので、版ごとに分ける */
    const shown = new Map<string, NoteComment>();
    const read = async (keys: string[]) => {
      const comments = keys.flatMap((key) => shown.get(key) ?? []);
      await delivered(comments);
      const commentIds = [...new Set(comments.map(({ id }) => id))];
      // 別のタブでほかの人がログインし直していたら、その人の通知は既読にしない
      return !('failed' in (await readNotifications({ commentIds }, { writer: userId })));
    };
    return {
      shown,
      seen: createSeenComments(read, (onReached) => afterVisibleFor(document, SEEN_MS, onReached)),
    };
  });
  useEffect(() => {
    const keys = new Map<Element, string>();
    for (const comment of writtenComments(threads)) {
      const time = document.getElementById(commentAnchor(comment.id))?.querySelector('time');
      if (!time || comment.author.id === userId) continue;
      const key = `${comment.id} ${comment.version}`;
      keys.set(time, key);
      shown.set(key, comment);
    }
    if (keys.size === 0) return;
    const observer = new IntersectionObserver((entries) => {
      const appeared = new Set<string>();
      // 画面が忙しいと、見えたことと隠れたことが、起きた順に 1 度で届く
      for (const { target, isIntersecting } of entries) {
        const key = keys.get(target);
        if (key === undefined) continue;
        if (isIntersecting) appeared.add(key);
        else {
          appeared.delete(key);
          seen.hide(key);
        }
      }
      seen.show([...appeared]);
    });
    for (const time of keys.keys()) observer.observe(time);
    return () => {
      observer.disconnect();
      for (const key of keys.values()) seen.hide(key);
    };
  }, [threads, userId, shown, seen]);
  return null;
}
