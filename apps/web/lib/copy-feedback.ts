/** 結果を出す先に、結果の文言（result）を出すか、null なら元に戻す */
export type ShowResult<T> = (target: T, result: string | null) => void;

/** コピーの結果を出し、時間がたつと戻すもの */
export interface CopyFeedback<T> {
  /** target に結果の文言 result を出し、読み上げる。stop のあとは何もしない */
  show(target: T, result: string): void;
  /** タイマーを止め、出している結果をすぐ元に戻す。画面を外すときに呼ぶ */
  stop(): void;
}

/**
 * コピーの結果を出す先（ボタンやリンク）に結果を出し、ms たったら元に戻す。出し方は show が決める。
 * 続けて押したら、前に押したときのタイマーは止め、最後に押してから数える。出す先ごとに別に数える。
 * announce には読み上げる文字を渡す（押すたびに結果を、最後に押してから ms たったら空文字を）。同じ結果が続いても毎回渡すので、
 * 受け手は毎回読み上げ直す。読み上げは出す先の外の live 領域で行い、元に戻すときは読み上げない。
 * タイマーを残すと、画面を外したあとに読み上げの状態を書き換えるので、画面を外すときは stop を呼ぶ。
 * 出す先は画面を外しても残り、また見せることがある（戻る操作で戻ったページなど）ので、止めるだけでなく元に戻す
 */
export function copyFeedback<T extends object>(
  ms: number,
  announce: (text: string) => void,
  show: ShowResult<T>,
): CopyFeedback<T> {
  /** 結果を出している先と、元に戻すタイマー */
  const timers = new Map<T, ReturnType<typeof setTimeout>>();
  /** 読み上げの領域は 1 つなので、空にするタイマーも出す先によらず 1 つ */
  let announceTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const restore = (target: T) => {
    clearTimeout(timers.get(target));
    timers.delete(target);
    show(target, null);
  };
  return {
    show(target, result) {
      // 写し終える前に画面を外すと、ここへは止めたあとに来る
      if (stopped) return;
      show(target, result);
      clearTimeout(announceTimer);
      announce(result);
      announceTimer = setTimeout(() => announce(''), ms);
      clearTimeout(timers.get(target));
      timers.set(
        target,
        setTimeout(() => restore(target), ms),
      );
    },
    stop() {
      stopped = true;
      clearTimeout(announceTimer);
      if (timers.size > 0) announce('');
      for (const target of timers.keys()) restore(target);
    },
  };
}

/** コピーのボタンの元の文字（初めて結果を出す前の文字）。ボタンごとに覚えて、結果を出し終えたら戻す */
const labels = new WeakMap<object, string | null>();

/**
 * 本文のコピーのボタン（コードの「コピー」、図の「画像をコピー」「ソースをコピー」）。
 * 文字を結果に替え、data-copied を付ける（付いている間は見せる）。元に戻すときは、そのボタンの元の文字に戻す
 */
export const showOnCopyButton: ShowResult<{ textContent: string | null; dataset: DOMStringMap }> = (
  button,
  result,
) => {
  if (!labels.has(button)) labels.set(button, button.textContent);
  button.textContent = result ?? labels.get(button) ?? null;
  if (result === null) delete button.dataset.copied;
  else button.dataset.copied = '';
};

/** 見出しのリンクのアイコン。中身（アイコン）はそのままにし、結果を data-copied に入れる（CSS がアイコンの右に出す） */
export const showOnHeadingLink: ShowResult<{ dataset: DOMStringMap }> = (link, result) => {
  if (result === null) delete link.dataset.copied;
  else link.dataset.copied = result;
};

/** 修飾キーなしで主のボタンを押したか。修飾キー付き（新しいタブで開くなど）や右・中のボタンはブラウザーに任せる */
export function isPlainClick(event: {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}
