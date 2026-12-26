'use client';

import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { type PanePosition, paneScrollTop } from '../../../../lib/own-notes';

/** 列ごとの、最後に見ていた送り位置。ノートを開くたびに列は作り直されるので、ここに残して引き継ぐ */
const positions = new Map<string, PanePosition>();

/**
 * 書く画面の左の列（絞り込みと一覧）。書く画面を送っても残し、列の中だけで送る。
 * 別のノートを開いても送り位置を引き継ぎ、view（並べている一覧）が替わったら先頭から見せる（lib/own-notes.ts の paneScrollTop）
 */
export function ListPane({
  name,
  view = '',
  children,
}: {
  name: string;
  view?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const pane = ref.current;
    if (pane === null) return;
    const current = pane.querySelector('[aria-current="page"]')?.getBoundingClientRect();
    const offset = pane.scrollTop - pane.getBoundingClientRect().top;
    pane.scrollTop = paneScrollTop({
      saved: positions.get(name),
      view,
      height: pane.clientHeight,
      row: current ? { top: current.top + offset, bottom: current.bottom + offset } : null,
    });
    positions.set(name, { view, top: pane.scrollTop });
  }, [name, view]);
  return (
    <div
      ref={ref}
      onScroll={(event) => positions.set(name, { view, top: event.currentTarget.scrollTop })}
      className="sticky top-18 hidden max-h-[calc(100vh-5.5rem)] overflow-y-auto lg:block"
    >
      {children}
    </div>
  );
}
