import { useEffect } from 'react';

/**
 * 保存していない変更（changed）があるままタブを閉じる・読み込み直すときに、ブラウザーに確かめさせる。
 * 確かめさせるのは画面に出ている間だけ。ほかのページへ移ったあとも確かめさせるなら UnsavedMark を置く
 */
export function useConfirmUnload(changed: boolean): void {
  useEffect(() => {
    if (!changed) return;
    const beforeunload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', beforeunload);
    return () => window.removeEventListener('beforeunload', beforeunload);
  }, [changed]);
}
