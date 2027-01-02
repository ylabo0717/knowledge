'use client';

import { EditorView } from 'codemirror';
import { type RefObject, useEffect, useEffectEvent, useState } from 'react';
import type { AutosaveState } from '../../lib/autosave';
import { AT_END, readEditPosition, saveEditPosition } from '../../lib/edit-position';
import { visibleArea } from '../../lib/selection-place';

/** localStorage。使えない設定のブラウザーでは読むだけで例外になるので、そのときは null（位置を残さない） */
export function localStore(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** リンクからの移動を、自動保存で版が進んだあとの読み込み直しなどで繰り返さない */
function forgetLink() {
  window.history.replaceState(
    window.history.state,
    '',
    window.location.pathname + window.location.search,
  );
}

function moveTo(view: EditorView, position: number) {
  view.dispatch({
    selection: { anchor: position },
    effects: EditorView.scrollIntoView(position, { y: 'center' }),
  });
  view.focus();
}

/**
 * 記事の下の「編集する」から開いたら、本文の末尾から書けるようにする。残した原稿を新しい下書きに合わせる処理は本文を後ろに増やすことがあるので、
 * それより後ろで呼ぶ（副作用は呼んだ順に動く）。前に離れた位置は、合わせる前の本文で照合するので、先に呼ぶ useEditPosition が戻す
 */
export function useWriteAtEnd(noteId: string | null, area: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const view = area.current && EditorView.findFromDOM(area.current);
    if (noteId === null || !view || window.location.hash !== AT_END) return;
    forgetLink();
    moveTo(view, view.state.doc.length);
  }, [noteId, area]);
}

/**
 * 書く画面の編集位置を同じ端末に残し、次に開いたときに本文が同じなら戻す（lib/edit-position.ts）。
 * area の中のエディター（CodeMirror）を探して使うので、エディターの部品には手を入れない。
 * エディターは子の副作用で作られ、親のこの副作用より先にできている。
 * 画面の中を移って離れたときは、隠れたあとにこの副作用が片付く（そのときはもう測れない）
 */
export function useEditPosition(
  userId: string,
  { note, saved }: Pick<AutosaveState, 'note' | 'saved'>,
  area: RefObject<HTMLElement | null>,
) {
  const noteId = note.id;
  const [staleTask, setStaleTask] = useState(false);
  // タスクの一覧を開いたときの版と行番号。同じ文がいくつあってもその行に移る。
  // 保存のたびに移らないよう、開いたときだけ照合する。保存前の入力で行がずれていても移らない。
  const taskPosition = useEffectEvent((view: EditorView) => {
    const match = /^#task-(\d+)-([1-9]\d*)$/.exec(window.location.hash);
    if (!match || note.id === null) return null;
    forgetLink();
    if (Number(match[1]) !== note.version) return 'stale';
    const line = Number(match[2]);
    const { doc } = view.state;
    if (line > doc.lines || doc.toString() !== saved.markdown) return 'stale';
    return doc.line(line).to;
  });
  useEffect(() => {
    const view = area.current && EditorView.findFromDOM(area.current);
    if (noteId === null || !view) return;
    const task = taskPosition(view);
    setStaleTask(task === 'stale');
    if (typeof task === 'number') moveTo(view, task);
    const storage = localStore();
    if (!storage) return;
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
    let restoring =
      typeof task !== 'number' && window.location.hash !== AT_END
        ? readEditPosition(storage, userId, noteId, view.state.doc.toString())
        : null;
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

  useEffect(() => {
    const view = area.current && EditorView.findFromDOM(area.current);
    if (!view) return;
    let frame = 0;
    const resize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!view.hasFocus) return;
        const { head } = view.state.selection.main;
        const rect = view.coordsAtPos(head);
        const { top, bottom } = visibleArea();
        const bar =
          view.dom
            .closest('[data-layout]')
            ?.querySelector('[data-body-bar]')
            ?.getBoundingClientRect().bottom ?? 0;
        const start = Math.max(top, bar);
        if (rect && (rect.bottom > bottom || rect.top < start))
          window.scrollBy(0, rect.top - (start + bottom) / 2);
      });
    };
    window.addEventListener('resize', resize);
    window.visualViewport?.addEventListener('resize', resize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', resize);
      window.visualViewport?.removeEventListener('resize', resize);
    };
  }, [area]);
  return staleTask;
}
