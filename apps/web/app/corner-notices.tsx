'use client';

import { useEffect, useRef } from 'react';
import { CORNER_ALERTS } from './corner-alert';
import { LeftEditors } from './left-editors';
import { SiteAnnouncement } from './site-announcement';
import { WaitingForSaves } from './waiting-for-saves';

/**
 * 画面の右下（狭い画面では下の端いっぱい）に浮かべる知らせの入れ物。同時に出ても重ならないよう、縦に積む。
 * 画面に固定するのはここだけにし、知らせ（cornerNotice）の側では場所を決めない。
 * 次に押すと消える知らせ（CornerAlert）を上に、残るものを下に置き、消えたときに、押そうとした残る知らせが動かないようにする。
 * 残る知らせの高さは --corner-height に入れ、その分だけページの下を空け（layout.tsx）、画面の下に浮かぶボタンを上げる。
 * CornerAlert の高さは入れない。押すと消えるので、空けた余白も消えて、押そうとしたボタンがずれるため
 */
export function CornerNotices() {
  const lasting = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = lasting.current;
    if (el === null) return;
    // observe した直後にも 1 度呼ばれる
    const observer = new ResizeObserver(() =>
      document.documentElement.style.setProperty('--corner-height', `${el.offsetHeight}px`),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="pointer-events-none fixed right-4 bottom-0 left-4 z-20 flex flex-col sm:left-auto sm:max-w-sm print:hidden">
      <div id={CORNER_ALERTS} className="contents" />
      <div ref={lasting} className="flex flex-col">
        <SiteAnnouncement />
        <WaitingForSaves />
        <LeftEditors />
      </div>
    </div>
  );
}
