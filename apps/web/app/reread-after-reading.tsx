'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { noteReads } from '../lib/read-notes';

/**
 * 未読の一覧と本の目次に置き、まだ読んでいないと並べたノート（ids）を読んでから戻ったら、画面を読み直す（lib/read-notes.ts）。何も描かない。
 * 記録に失敗したノートは覚えないので、読んでいないまま残る
 */
export function RereadAfterReading({ ids }: { ids: readonly string[] }) {
  const router = useRouter();
  // 並びが変わったときだけ動かす。読み直しに失敗して同じ並びのままなら、もう読み直さない
  const listed = ids.join(' ');
  // Next.js が隠して残した一覧をまた出すときも、エフェクトが動き直す。隠れている間は知らせを受け取らない
  useEffect(() => {
    const reread = () => {
      if (listed.split(' ').some((id) => noteReads.get(id)?.on)) router.refresh();
    };
    reread();
    return noteReads.subscribe(reread);
  }, [listed, router]);
  return null;
}
