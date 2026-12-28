'use client';

import Form from 'next/form';
import Link from 'next/link';
import { type ComponentProps, type ReactNode, useEffect, useRef } from 'react';
import { takeListFocus, wantListFocus } from '../lib/list-focus';
import { listReturnOf, withListReturn, withoutListReturn } from '../lib/list-return';
import { opensInThisTab } from '../lib/same-tab-click';

/**
 * 同じページの一覧を替えるリンク（続き・先頭・条件を外す）。替わると、押したリンクは一覧の下に残るか消えるので、
 * 新しい一覧の先頭（ListStart）へフォーカスを移す。戻ると、押したリンクに戻す
 */
export function ListLink({ href, ...props }: ComponentProps<typeof Link> & { href: string }) {
  return (
    <Link
      {...props}
      href={href}
      data-list-link
      onClick={(event) => {
        if (!opensInThisTab(event)) return;
        // 移る前（Next.js が新しい履歴の項目を足す前）に、いまの項目に残す
        window.history.replaceState(withListReturn(window.history.state, { row: null, href }), '');
        wantListFocus(event.currentTarget.pathname);
      }}
    />
  );
}

/**
 * 一覧を探す検索欄。結果が出ると欄は作り直されるので、結果の先頭（ListStart）へフォーカスを移す。
 * action はクエリーのないパスで渡す。form の action を読むと、中に name="action" の欄があるとき、送り先ではなくその欄が返る
 */
export function ListForm({
  action,
  ...props
}: Omit<ComponentProps<typeof Form>, 'action'> & { action: string }) {
  return <Form {...props} action={action} onSubmit={() => wantListFocus(action)} />;
}

/**
 * 一覧の先頭。中に、並べるもの・空の案内・続きへのリンクを入れる。at（一覧の条件と位置）が替わったとき、ListLink か ListForm で
 * 替えたのなら、ここへフォーカスを移す（Tab で最初の行へ、読み上げは label から）。戻る・進むで替わったら、押していた ListLink に戻す。
 * 押していなければ（続きから戻ってまた進んだとき）、一覧の下に残ったフォーカスを、ここへ移す。
 * 行のリンクに戻すのは ReturnableList
 */
export function ListStart({
  at,
  label,
  children,
}: {
  at: string;
  label: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onTraverse = () => {
      if (ref.current?.contains(document.activeElement)) wantListFocus(window.location.pathname);
    };
    window.addEventListener('popstate', onTraverse);
    return () => window.removeEventListener('popstate', onTraverse);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 一覧が替わるたびに動かす
  useEffect(() => {
    const start = ref.current;
    if (start === null) return;
    const wanted = takeListFocus();
    const mark = listReturnOf(window.history.state);
    if (mark?.row === null) {
      window.history.replaceState(withoutListReturn(window.history.state), '');
      // 同じ行き先でも、画面の切り替えなど ListLink でないものは押したリンクではない
      const links = (start.closest('main') ?? start).querySelectorAll<HTMLElement>(
        'a[data-list-link]',
      );
      [...links].find((link) => link.getAttribute('href') === mark.href)?.focus();
    } else if (wanted) {
      // 長い一覧の途中へ送らないよう、画面はブラウザーに動かさせず、先頭が下に隠れているときだけ送る
      start.focus({ preventScroll: true });
      if (start.getBoundingClientRect().top >= window.innerHeight) start.scrollIntoView();
    }
  }, [at]);

  return (
    // biome-ignore lint/a11y/useSemanticElements: fieldset は入力欄の組のためのもの
    <div
      ref={ref}
      role="group"
      aria-label={label}
      tabIndex={-1}
      className="rounded-card focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
    >
      {children}
    </div>
  );
}
