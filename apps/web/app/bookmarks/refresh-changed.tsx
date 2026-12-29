'use client';

import { safe } from '@orpc/client';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { browserApi } from '../../lib/api';
import { bookmarkStates } from '../../lib/bookmark-states';

/**
 * ほかの画面でブックマークを付けるか外してから戻ったとき、一覧を読み直して合わせる。
 * Next.js は戻る・進むのために前の画面を残すので、戻っただけでは変える前の一覧が出る。
 * 先頭のページ（first）で追加を確かめる。更新順では、追加したノートが次のページ以降にあることもある。
 * 別のタブや端末での解除はこのタブの記録にないので、タブやウィンドウに戻ったときにサーバーと照合する。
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
  useEffect(() => {
    if (!listed) return;
    const noteIds = listed.split(' ');
    // フォーカスと再表示が続くと応答が前後する。最後に始めた照合だけを反映する。
    let latest = 0;
    async function check() {
      if (document.hidden) return;
      const request = ++latest;
      const apply = bookmarkStates.reconcile(noteIds);
      const result = await safe(browserApi.me.bookmarked({ noteIds }));
      if (request !== latest || result.error !== null) return;
      // この画面で外したカードはすぐ付け直せるよう、照合で新たに外れた場合だけ一覧を更新する。
      const removed = apply(result.data.noteIds);
      if (removed) router.refresh();
    }
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      latest++;
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [listed, router]);
  return null;
}
