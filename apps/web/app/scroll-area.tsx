'use client';

import { type ReactNode, useEffect, useRef, useState } from 'react';
import { hiddenSides, type Side } from '../lib/scroll-area';

/**
 * 狭い画面で中身だけを横に送る枠（広い表、草）。収まらない間だけ Tab で止まる名前付きの領域にし、矢印キーで送れるようにする。
 * 続きのある側（data-overflow）の端は薄くする。右端から始める枠（direction: rtl）にも使える
 */
export function ScrollArea({
  label,
  className = '',
  children,
}: {
  /** 領域の名前（読み上げに使う） */
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  /** 続きのある側。収まっていれば空 */
  const [overflow, setOverflow] = useState('');

  useEffect(() => {
    const area = ref.current;
    if (area === null) return;
    const update = () => setOverflow(sidesOf(area).join(' '));
    // 中身だけの幅が変わったとき（字の読み込みなど）も測り直す。observe した直後にも 1 度呼ばれる
    const observer = new ResizeObserver(update);
    observer.observe(area);
    for (const child of area.children) observer.observe(child);
    area.addEventListener('scroll', update, { passive: true });
    return () => {
      observer.disconnect();
      area.removeEventListener('scroll', update);
    };
  }, []);

  return (
    <div
      ref={ref}
      className={`overflow-x-auto ${className}`}
      {...(overflow !== '' && {
        role: 'region',
        'aria-label': label,
        tabIndex: 0,
        'data-overflow': overflow,
      })}
    >
      {children}
    </div>
  );
}

/** 枠の左右のどちらに続きがあるか。direction: rtl の枠の scrollLeft は、右端が 0 で左へ送るほど負になる */
function sidesOf(area: HTMLElement): Side[] {
  const { scrollWidth, clientWidth } = area;
  const fromRight = getComputedStyle(area).direction === 'rtl';
  const scrollLeft = fromRight ? scrollWidth - clientWidth + area.scrollLeft : area.scrollLeft;
  return hiddenSides({ scrollLeft, scrollWidth, clientWidth });
}
