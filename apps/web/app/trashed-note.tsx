'use client';

import { useRouter } from 'next/navigation';
import { type ReactNode, useLayoutEffect, useState } from 'react';
import { showsTrashedNote, wasTrashed } from '../lib/trashed-notes';
import { StumbleUsage } from './usage-recorders';

/**
 * 見つからないページの中身を包む。このタブでゴミ箱へ移し、まだ戻しても完全に削除してもいないノートの画面に「戻る」で来たときは、見つからないと出さずに、ゴミ箱の画面へ移る。
 * ゴミ箱のノートは戻すまで本人にも読めず、API は 404 を返すため
 */
export function UnlessTrashed({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [trashed, setTrashed] = useState<boolean | null>(null);
  useLayoutEffect(() => {
    const found = showsTrashedNote(window.location.pathname);
    setTrashed(found);
    if (found) router.replace('/trash');
  }, [router]);
  if (trashed) return null;
  return (
    <>
      {/* ゴミ箱の画面へ移るときは、見つからないと見せていないので数えない */}
      {trashed === false && <StumbleUsage code="PAGE_NOT_FOUND" />}
      {children}
    </>
  );
}

/**
 * ノートの読む画面・書く画面・履歴に置く。離れた画面は隠れて残り、「戻る」で前の中身のまま出るので、このタブでゴミ箱へ移したノートなら読み直す。
 * まだゴミ箱にあれば見つからないページになってゴミ箱の画面へ移り（UnlessTrashed）、元に戻していれば、いまのノートが出る
 */
export function RereadIfTrashed({ id }: { id: string }) {
  const router = useRouter();
  useLayoutEffect(() => {
    if (wasTrashed(id)) router.refresh();
  }, [id, router]);
  return null;
}
