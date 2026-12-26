'use client';

import { EditorView } from 'codemirror';
import { type RefObject, useEffect } from 'react';
import { readEditPosition, saveEditPosition } from '../../lib/edit-position';

/** localStorage。使えない設定のブラウザーでは読むだけで例外になるので、そのときは null（位置を残さない） */
export function localStore(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * 書く画面の編集位置を同じ端末に残し、次に開いたときに本文が同じなら戻す（lib/edit-position.ts）。
 * area の中のエディター（CodeMirror）を探して使うので、エディターの部品には手を入れない。
 * エディターは子の副作用で作られ、親のこの副作用より先にできている。
 * 画面の中を移って離れたときは、隠れたあとにこの副作用が片付く（そのときはもう測れない）
 */
export function useEditPosition(
  userId: string,
  noteId: string | null,
  area: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    const view = area.current && EditorView.findFromDOM(area.current);
    const storage = localStore();
    if (noteId === null || !view || !storage) return;
    // カーソルの行の上端が画面のどこにあるか。エディターの文書の上端（documentTop）は見えている間しか測れないので、
    // 見えている間に覚えておき、行の高さはエディターの見積もり（隠れても残る）から足す。
    // 見えているかはエディターそのもので確かめる（area は display: contents で箱を持たず、いつも見えない扱いになる）
    let documentTop = view.documentTop;
    const measure = () => {
      if (view.dom.checkVisibility()) documentTop = view.documentTop;
    };
    const lineTop = (head: number) => documentTop + view.lineBlockAt(head).top;

    // 開いたとき。離れたときと同じ本文なら、カーソルを戻し、カーソルの行を画面の同じ高さに見せて続きから書けるようにする。
    // 違えば先頭のまま。開いた直後は見ていない行の高さが見積もりなので、まずエディターに送らせて行を測らせ、
    // 測ったあと（エディターの次の描画のあと）に行の上端で合わせ直す
    let restoring = readEditPosition(storage, userId, noteId, view.state.doc.toString());
    let frame = 0;
    if (restoring !== null) {
      const { anchor, head, top } = restoring;
      view.dispatch({
        selection: { anchor, head },
        effects: EditorView.scrollIntoView(head, { y: 'start', yMargin: top }),
      });
      view.focus();
      frame = requestAnimationFrame(() => {
        measure();
        window.scrollBy(0, lineTop(head) - top);
        measure();
        restoring = null;
      });
    }

    // 離れるとき（タブを閉じる・ほかのページへ移る）。戻している途中なら、戻すはずだった高さをそのまま残す
    const save = () => {
      measure();
      const { anchor, head } = view.state.selection.main;
      saveEditPosition(storage, userId, noteId, view.state.doc.toString(), {
        anchor,
        head,
        top: restoring?.top ?? lineTop(head),
      });
    };
    window.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('pagehide', save);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', measure);
      window.removeEventListener('pagehide', save);
      save();
    };
  }, [userId, noteId, area]);
}
