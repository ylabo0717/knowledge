'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { bookmarkStates } from '../../lib/bookmark-states';

/**
 * ほかの画面でブックマークを付けるか外してから戻ったとき、一覧を読み直して合わせる。
 * Next.js は戻る・進むのために前の画面を残すので、戻っただけでは変える前の一覧が出る。
 * 先頭のページ（first）で追加を確かめる。更新順では、追加したノートが次のページ以降にあることもある
 */
export function RefreshChanged({ ids, first }: { ids: readonly string[]; first: boolean }) {
  const router = useRouter();
  // 並びが変わったときだけ動かす。ほかの端末で付け直していて、読み直しても同じ並びなら、もう読み直さない
  const listed = ids.join(' ');
  // Next.js が隠して残した画面をまた出すときも、エフェクトが動き直す
  useEffect(() => {
    const shown = new Set(listed.split(' '));
    const removed = [...shown].some((id) => bookmarkStates.get(id)?.on === false);
    const added = first && bookmarkStates.turnedOn().some((id) => !shown.has(id));
    if (removed || added) router.refresh();
  }, [listed, first, router]);
  return null;
}
