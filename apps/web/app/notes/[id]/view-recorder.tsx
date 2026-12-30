'use client';

import { useEffect } from 'react';
import { recordRead } from '../../../lib/read-notes';
import { afterVisibleFor } from '../../../lib/visible-time';

/** 読んだと数えるまでに、ページが見えている時間 */
export const READ_AFTER_MS = 5_000;

/**
 * 読む画面を開いてから、タブが前面にある時間が合わせて 5 秒になったら、閲覧を 1 回だけ送る。ほかのページから「戻る」で開き直したら、
 * 読み返しとしてもう 1 回数える（書いた人に見せる閲覧回数に入る）。記録が済めば既読になるので、
 * 戻った未読の一覧から消せるように覚える。何も描かない。
 * 持ち主の閲覧は API が数えないので、読む画面は持ち主には置かない
 */
export function ViewRecorder({ id }: { id: string }) {
  useEffect(
    () =>
      afterVisibleFor(document, READ_AFTER_MS, () => {
        // 数えられなくても読むのには困らないので、失敗は知らせない
        recordRead(id).catch(() => {});
      }),
    [id],
  );
  return null;
}
