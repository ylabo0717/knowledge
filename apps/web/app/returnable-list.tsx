'use client';

import { type FocusEvent, type MouseEvent, type ReactNode, useEffect, useRef } from 'react';
import { listReturnOf, returnTarget, withListReturn, withoutListReturn } from '../lib/list-return';
import { opensInThisTab } from '../lib/same-tab-click';
import { noteList } from './styles';

/**
 * ノートのカードを並べる一覧（ul）。行のリンクを押してこのタブのまま移ると、押したリンクをいまの履歴の項目に残し（lib/list-return.ts）、
 * 戻る・進むでこの一覧にまた来たら、そのリンクにフォーカスを戻して手掛かりを消す。スクロールの位置はブラウザーと Next.js が戻すので、
 * 戻した位置にリンクが見えていればそのまま、見えていなければ（一覧を取り直した）リンクが見えるところまで送る。
 * 取り直してフォーカスのある行が消えたら（読んで未読の一覧から外れた、ブックマークを外した）、その位置に来た行へ移す
 */
export function ReturnableList({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLUListElement>(null);
  /** フォーカスのある要素と、その行の位置 */
  const held = useRef<{ element: Element; row: number } | null>(null);

  // Next.js が隠して残した前の画面をまた出すときも、エフェクトが動き直す
  useEffect(() => {
    const list = ref.current;
    const mark = listReturnOf(window.history.state);
    // 行の外のリンクの手掛かりは、一覧の先頭（ListStart）が戻す
    if (list === null || mark === null || mark.row === null) return;
    window.history.replaceState(withoutListReturn(window.history.state), '');
    const rows = [...list.children].map((row) => [
      ...row.querySelectorAll<HTMLAnchorElement>('a[href]'),
    ]);
    const target = returnTarget(
      rows.map((links) => links.map((link) => link.getAttribute('href') ?? '')),
      { row: mark.row, href: mark.href },
    );
    if (target !== null) rows[target.row]?.[target.link]?.focus();
  }, []);

  // 描き直すたびに確かめる
  useEffect(() => refocusIfGone(held.current, ref.current));
  // 1 件もなくなると一覧ごと消えるので、一覧の先頭（ListStart）へ移す
  useEffect(() => {
    const start = ref.current?.closest<HTMLElement>('[role="group"]') ?? null;
    return () => refocusIfGone(held.current, start);
  }, []);

  // 移る前（Next.js が新しい履歴の項目を足す前）に、いまの項目に残す
  const remember = (event: MouseEvent<HTMLUListElement>) => {
    if (!opensInThisTab(event)) return;
    const list = event.currentTarget;
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (link === null || !list.contains(link)) return;
    const row = [...list.children].findIndex((item) => item.contains(link));
    const href = link.getAttribute('href');
    if (row === -1 || href === null) return;
    window.history.replaceState(withListReturn(window.history.state, { row, href }), '');
  };

  const hold = ({ currentTarget, target }: FocusEvent<HTMLUListElement>) => {
    const row = [...currentTarget.children].findIndex((item) => item.contains(target));
    held.current = { element: target, row };
  };

  return (
    <ul
      ref={ref}
      className={noteList}
      onClickCapture={remember}
      onFocus={hold}
      onBlur={() => {
        held.current = null;
      }}
    >
      {children}
    </ul>
  );
}

/**
 * フォーカスのあった要素が消えて body に落ちていたら、to が一覧ならその位置の行（なければ最後の行）のリンクへ、そうでなければ to へ移す。
 * ほかの操作（続きへのリンク、戻る・進む）で先頭へ移すのは ListStart なので、その effect が済むのを待つ
 */
function refocusIfGone(held: { element: Element; row: number } | null, to: HTMLElement | null) {
  if (held === null || held.element.isConnected) return;
  queueMicrotask(() => {
    if (document.activeElement !== document.body) return;
    const rows = to instanceof HTMLUListElement ? to.children : undefined;
    const row = rows?.[Math.min(held.row, rows.length - 1)];
    (row?.querySelector<HTMLElement>('a[href]') ?? to)?.focus();
  });
}
