'use client';

import { usePathname, useRouter } from 'next/navigation';
import { Suspense, useEffect } from 'react';
import { takeWrites, watchLateWrites } from '../lib/own-writes';
import { arrival } from './new-note-link';

/**
 * 書く画面（/notes/new と /notes/<id>/edit）か。打っている最中に読み直すと、エディターが作り直されてカーソルと取り消しの履歴が消える
 * ことがあるので、ここでは読み直さない。書く画面は自分で下書きに合わせる（note-editor.tsx）。一覧の隣で書く
 * /me/notes/<id> は、保存のたびに読み直してもエディターが残る作りなので、隣の一覧のために読み直す
 */
const isEditor = (pathname: string) => /^\/notes\/(?:new|[^/]+\/edit)$/.test(pathname);

/** 書く画面で保存か公開をしたあとに「戻る」で来た画面を、書く前のまま出さないよう 1 回読み直す（lib/own-writes.ts） */
export function RereadAfterWriting() {
  // パスはリクエストごとに決まるので、事前描画を止めないよう Suspense の中で読む
  return (
    <Suspense fallback={null}>
      <Reread />
    </Suspense>
  );
}

function Reread() {
  const router = useRouter();
  const pathname = usePathname();
  // リンクで移った画面は、いま読んだ中身で出る。そこから戻れば前の画面が出るので、まだ忘れない。
  // popstate は画面が移ったあとに届くことがあるので、来た操作は Navigation API で見る。それがないブラウザーでは、リンクで移っても読み直す
  useEffect(() => {
    if (arrival.current() !== 'push' && !isEditor(pathname) && takeWrites()) router.refresh();
  }, [pathname, router]);
  // 離れるときに送った保存は、移った先の画面を読んだあとに確定することがある
  useEffect(
    () =>
      watchLateWrites(() => {
        if (!isEditor(window.location.pathname) && takeWrites()) router.refresh();
      }),
    [router],
  );
  return null;
}
