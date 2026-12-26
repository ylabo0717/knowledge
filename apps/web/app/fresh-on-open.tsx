'use client';

import { useRouter } from 'next/navigation';
import { Fragment, type ReactNode } from 'react';

/**
 * 画面を開き直す（リンクで移ってくる。push・replace）たびに、中身を作り直す。
 * cacheComponents では、離れたページが状態ごと隠れて残り（Activity）、開き直すと、いま届いた値ではなく前に開いたときの状態
 * （届いた値で始めた useState、送っている途中の印、済んだことの知らせ）が出る。
 * 戻る・進むと、同じ画面のままの読み直し（router.refresh）では作り直さず、残した状態を使う
 */
export function FreshOnOpen({ children }: { children: ReactNode }) {
  const { bfcacheId } = useRouter();
  return <Fragment key={bfcacheId}>{children}</Fragment>;
}
