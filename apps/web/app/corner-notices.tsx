'use client';

import { useEffect, useRef } from 'react';
import { CORNER_ALERTS } from './corner-alert';
import { LeftEditors } from './left-editors';
import { SiteAnnouncement } from './site-announcement';
import { WaitingForSaves } from './waiting-for-saves';

/**
 * 画面の右下（狭い画面では下の端いっぱい）に浮かべる知らせの入れ物。同時に出ても重ならないよう、縦に積む。
 * 画面に固定するのはここだけにし、知らせ（cornerNotice）の側では場所を決めない。
 * 次に押すと消える知らせ（CornerAlert）を上に、残るものを下に置き、消えても残る知らせが動かないようにする。
 * 狭い画面で文が何行に折り返しても、すべての知らせの高さだけページの下を空け（layout.tsx）、画面の下に浮かぶボタンを上げる
 */
export function CornerNotices() {
  const notices = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = notices.current;
    if (el === null) return;
    // observe した直後にも 1 度呼ばれる
    const observer = new ResizeObserver(() =>
      document.documentElement.style.setProperty('--corner-height', `${el.offsetHeight}px`),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={notices}
      className="pointer-events-none fixed right-4 bottom-0 left-4 z-20 flex flex-col sm:left-auto sm:max-w-sm print:hidden"
    >
      <div id={CORNER_ALERTS} className="contents" />
      <SiteAnnouncement />
      <WaitingForSaves />
      <LeftEditors />
    </div>
  );
}
