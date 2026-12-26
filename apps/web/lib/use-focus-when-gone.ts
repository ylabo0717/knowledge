import { useLayoutEffect, useRef } from 'react';

/**
 * 押して済むと自分ごと消えるボタン（失効・削除・承認・すべて既読など）が、消えるときにフォーカスを headingId の見出し（tabIndex={-1}）へ移す。
 * 消えたボタンのフォーカスは body に落ち、キーボードの位置がページの先頭に戻るため。消える前にほかの所へ移ったフォーカスは奪わない。
 * 返す関数は、済んで消えると分かったときに呼ぶ
 */
export function useFocusWhenGone(headingId: string): () => void {
  const done = useRef(false);
  useLayoutEffect(
    () => () => {
      if (!done.current) return;
      // この時点ではまだ消えていないので、消え終わってから、フォーカスが落ちたかを見る
      queueMicrotask(() => {
        if (document.activeElement === document.body) document.getElementById(headingId)?.focus();
      });
    },
    [headingId],
  );
  return () => {
    done.current = true;
  };
}
