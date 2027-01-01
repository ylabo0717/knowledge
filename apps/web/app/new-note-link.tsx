'use client';

import { type ReactNode, useSyncExternalStore } from 'react';
import { type Arrival, watchArrival } from '../lib/new-note-focus';
import { newNotePath } from '../lib/note-display';
import { SettledLink } from './settled-link';

// 「書く」で新しい原稿を開いた回数。新しいノートの書く画面は、これが変わると原稿を作り直す（note-editor.tsx の NoteEditor）
let opens = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/**
 * いまのページに来た操作（リンク・読み込み直し・戻る / 進む）。新しいノートの書く画面が本文にカーソルを置くか（lib/new-note-focus.ts）、書いたあとの読み直し、URL の節への移動を決めるのに使う。
 * 画面の中の移動を、このモジュールを読み込んだときから見る。Navigation API のないブラウザー（とサーバー）では分からない
 */
export const arrival: Arrival =
  typeof navigation === 'undefined'
    ? { current: () => null, opened: () => {} }
    : watchArrival(navigation);

/** 「書く」で新しい原稿を開いた回数（新しいノートの書く画面の鍵に使う） */
export const useNewNoteOpens = (): number =>
  useSyncExternalStore(
    subscribe,
    () => opens,
    () => 0,
  );

/**
 * 新しいノートを書き始めるときの移り方（ヘッダーの「書く」）。先に開いている書く画面の保存を待つ（useSettledMove）。
 * 作ったノートの書く画面は、描画し直さずに URL だけを /notes/<id>/edit に置き換えるので、Next.js はそこを新しいノートの画面だと覚えている。
 * そこから /notes/new へ移っても（いまの URL が /notes/new のままでも）、Next.js は同じ画面として前の原稿を残す。
 * そのため押したときに原稿を作り直させる
 */
export const newNoteMove = {
  refusal: 'newNote' as const,
  onLeave: () => {
    arrival.opened();
    opens += 1;
    for (const listener of listeners) listener();
  },
};

/** 新しいノートを書き始めるリンク（ヘッダーの「書く」）。title を渡すと題に入れて開く */
export function NewNoteLink({
  title,
  className,
  children,
}: {
  title?: string;
  className: string;
  children: ReactNode;
}) {
  return (
    <SettledLink href={newNotePath({ title })} className={className} {...newNoteMove}>
      {children}
    </SettledLink>
  );
}
