'use client';

import { type ReactNode, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { alert } from './styles';

/** 画面の右下に浮かべる知らせ。場所は入れ物（CornerNotices）が決める */
export const cornerNotice = 'pointer-events-auto mt-0 mb-4 whitespace-normal text-meta';

/** CornerAlert を描く所（CornerNotices の中）の id */
export const CORNER_ALERTS = 'corner-alerts';

/**
 * 押した操作ができなかったわけを、画面の右下（CornerNotices）に出す。次に何かを押すか打つ（「再試行」やほかの画面へのリンクなど）か、
 * ブラウザーで戻る・進むと onDismiss を呼ぶので、呼ぶ側が消す。
 * ヘッダーは画面を移っても残るため。ヘッダーで usePathname を読むと、ルートの layout の事前描画が止まるので読まない
 */
export function CornerAlert({
  onDismiss,
  children,
}: {
  onDismiss: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    // 押し始めに消すと、ページ下の余白も縮み、指を離す前にボタンがずれる。
    // クリック先が決まってから、押した側が伝播を止める前に消す
    document.addEventListener('click', onDismiss, true);
    document.addEventListener('auxclick', onDismiss, true);
    document.addEventListener('keydown', onDismiss);
    window.addEventListener('popstate', onDismiss);
    return () => {
      document.removeEventListener('click', onDismiss, true);
      document.removeEventListener('auxclick', onDismiss, true);
      document.removeEventListener('keydown', onDismiss);
      window.removeEventListener('popstate', onDismiss);
    };
  }, [onDismiss]);
  const host = document.getElementById(CORNER_ALERTS);
  return (
    host &&
    createPortal(
      <p role="alert" className={`${cornerNotice} ${alert} text-danger`}>
        {children}
      </p>,
      host,
    )
  );
}
